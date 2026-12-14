/**
 * GET /api/ai/record — Gemini's track record, graded against real results.
 * Every analysis is frozen at kick-off, so this is an honest out-of-sample
 * record. For comparison it also shows how the site's own engine did on the
 * same matches and markets.
 */

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { AI_KEY_PREFIX, type MatchAnalysis } from "@/lib/ai/match-analysis";
import { evaluatePrediction } from "@/lib/learning/feedback";
import { geminiConfigured } from "@/lib/ai/gemini";
import { getGeminiModel } from "@/lib/ai/gemini-learning";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Tally = { picks: number; won: number; brier: number };
const empty = (): Tally => ({ picks: 0, won: 0, brier: 0 });

export async function GET() {
  const rows = await db.modelState.findMany({
    where: { key: { startsWith: AI_KEY_PREFIX } },
    select: { notes: true },
  });
  const analyses: MatchAnalysis[] = [];
  for (const r of rows) {
    try { if (r.notes) analyses.push(JSON.parse(r.notes)); } catch { /* skip */ }
  }
  const ids = analyses.map(a => a.matchId);
  const matches = await db.match.findMany({
    where: { id: { in: ids }, status: "finished", homeScore: { not: null }, awayScore: { not: null } },
    select: {
      id: true, homeTeam: true, awayTeam: true, homeScore: true, awayScore: true, htHomeScore: true, htAwayScore: true,
      predictions: { where: { evaluated: true, correct: { not: null } }, select: { market: true, correct: true, probability: true } },
    },
  });
  const byId = new Map(matches.map(m => [m.id, m]));

  const gemini = empty(), engine = empty();
  const byMarket: Record<string, { gemini: Tally; engine: Tally }> = {};
  const best = { bets: 0, won: 0, staked: 0, profit: 0 };
  const recent: { match: string; pick: string; probability: number; won: boolean }[] = [];

  for (const a of analyses) {
    const m = byId.get(a.matchId);
    if (!m) continue;
    const result = { homeScore: m.homeScore!, awayScore: m.awayScore!, htHomeScore: m.htHomeScore ?? undefined, htAwayScore: m.htAwayScore ?? undefined };
    for (const p of a.picks) {
      const won = evaluatePrediction({ market: p.market, selection: p.selection }, result, m.homeTeam, m.awayTeam);
      if (won === null) continue;
      const y = won ? 1 : 0;
      const t = (byMarket[p.market] ??= { gemini: empty(), engine: empty() });
      for (const x of [gemini, t.gemini]) { x.picks++; x.won += y; x.brier += (p.probability - y) ** 2; }
      const e = m.predictions.find(q => q.market === p.market);
      if (e) {
        const ey = e.correct ? 1 : 0;
        for (const x of [engine, t.engine]) { x.picks++; x.won += ey; x.brier += (e.probability - ey) ** 2; }
      }
      if (a.bestBet && a.bestBet.market === p.market && a.bestBet.selection === p.selection) {
        best.bets++; best.won += y;
        if (p.odds && p.odds > 1) { best.staked++; best.profit += y ? p.odds - 1 : -1; }
      }
      recent.push({ match: a.match, pick: `${p.market} ${p.selection}`, probability: p.probability, won: !!won });
    }
  }
  const view = (t: Tally) => ({ picks: t.picks, won: t.won, hitRate: t.picks ? t.won / t.picks : 0, brier: t.picks ? t.brier / t.picks : null });
  return NextResponse.json({
    ok: true,
    configured: geminiConfigured(),
    analysesTotal: analyses.length,
    matchesGraded: [...new Set(analyses.filter(a => byId.has(a.matchId)).map(a => a.matchId))].length,
    gemini: view(gemini),
    engine: view(engine),
    bestBets: { ...best, roi: best.staked ? best.profit / best.staked : null },
    byMarket: Object.fromEntries(Object.entries(byMarket).map(([k, v]) => [k, { gemini: view(v.gemini), engine: view(v.engine) }])),
    recent: recent.slice(-15).reverse(),
    learning: await (async () => {
      const gm = await getGeminiModel();
      return gm ? {
        trainedAt: gm.trainedAt,
        samples: gm.samples,
        activeCorrections: Object.values(gm.markets).filter(m => m.active).map(m => m.market),
        lessons: gm.lessons,
        mistakes: gm.mistakes.slice(0, 5),
        siteStats: gm.siteStats ?? [],
      } : null;
    })(),
  });
}
