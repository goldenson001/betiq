/**
 * GET /api/ai/daily — Gemini analyses today's matches on its own (cron, twice a day)
 * so it can build its daily parlays (lib/ai/gemini-parlays) like the engine.
 * Order: matches in the engine's own parlays first, then other matches with
 * real 1X2 prices (the only ones a parlay can use), then the rest; earliest
 * kick-off first. Stops before the time limit and skips matches already
 * analysed, so the second run picks up where the first stopped.
 */

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { analyzeMatch, AI_KEY_PREFIX } from "@/lib/ai/match-analysis";
import { geminiConfigured } from "@/lib/ai/gemini";
import { dedupeForDisplay } from "@/lib/dedupe-view";
import { buildDailyParlays, type DPMatch } from "@/lib/daily-parlays/builder";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BUDGET_MS = 240_000;
const MAX_MATCHES = 30;

export async function GET() {
  if (!geminiConfigured()) return NextResponse.json({ ok: false, message: "GEMINI_API_KEY is not set" });
  const started = Date.now();
  const date = brusselsDateString();
  const all = await db.match.findMany({
    where: { matchDate: date, status: "scheduled", kickoffUtc: { gt: new Date() } },
    select: {
      id: true, matchDate: true, kickoffUtc: true, kickoffBrussels: true, homeTeam: true, awayTeam: true,
      status: true, homeScore: true, awayScore: true, bestBookOddsJson: true, oddsJson: true, h2hJson: true,
      createdAt: true, leagueId: true, league: { select: { name: true } },
      predictions: {
        where: { market: { in: ["1x2", "double_chance", "ou25"] } },
        select: { market: true, selection: true, probability: true, coverage: true },
      },
    },
    orderBy: { kickoffUtc: "asc" },
  });
  const kept = dedupeForDisplay(all).kept;
  const inEngineParlays = new Set(
    buildDailyParlays(date, kept as unknown as DPMatch[]).parlays.flatMap(p => p.legs.map(l => l.matchId)),
  );
  const rank = (m: (typeof kept)[number]) => (inEngineParlays.has(m.id) ? 0 : m.oddsJson || m.bestBookOddsJson ? 1 : 2);
  const matches = [...kept].sort((a, b) => rank(a) - rank(b) || +a.kickoffUtc - +b.kickoffUtc);
  const done = new Set((await db.modelState.findMany({
    where: { key: { in: matches.map(m => AI_KEY_PREFIX + m.id) } }, select: { key: true },
  })).map(r => r.key.slice(AI_KEY_PREFIX.length)));

  const results: { match: string; status: string }[] = [];
  for (const m of matches) {
    if (results.length >= MAX_MATCHES || Date.now() - started > BUDGET_MS) break;
    if (done.has(m.id)) continue;
    try {
      const r = await analyzeMatch(m.id, { generate: true });
      results.push({ match: `${m.homeTeam} v ${m.awayTeam}`, status: r.status });
    } catch (err) {
      results.push({ match: `${m.homeTeam} v ${m.awayTeam}`, status: `error: ${err instanceof Error ? err.message.slice(0, 120) : "?"}` });
      if (/429|quota|RESOURCE_EXHAUSTED|rejected the API key/i.test(String(err))) break;
    }
  }
  return NextResponse.json({ ok: true, date, analysed: results.filter(r => r.status === "generated").length, alreadyDone: done.size, results });
}
