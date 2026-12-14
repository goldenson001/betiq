/**
 * Gemini self-learning — Gemini learns from its own daily mistakes.
 *
 * Every graded Gemini pick (analyses are frozen at kick-off, then graded on
 * the real result) feeds two things, retrained every night:
 *
 * 1. A correction model, one per market — the same method as the engine's
 *    learner (lib/learning/outcome-model): ridge logistic regression on
 *    Gemini's probability + the bookmaker's probability + a per-league offset,
 *    recent results weighted more (half-life 30 days). A market's correction
 *    only switches on after it predicted the newest unseen results better than
 *    Gemini's raw numbers. Gemini's parlays use the corrected probability.
 *
 * 2. Lessons in plain words — where Gemini was over- or under-confident (per
 *    market and league) and its latest clear misses. These go into the next
 *    day's prompt, so Gemini adjusts its own reasoning.
 *
 * Uses only Gemini's own record — nothing from the engine's picks.
 * Stored in ModelState (key "gemini_model_v1", JSON in `notes`).
 */

import { db } from "@/lib/db";
import { evaluatePrediction } from "@/lib/learning/feedback";
import { features, predict, trainMarket, type MarketModel, type Sample } from "@/lib/learning/outcome-model";
import { AI_KEY_PREFIX, type MatchAnalysis } from "./match-analysis";

const KEY = "gemini_model_v1";
const HALF_LIFE_DAYS = 30;
const MAX_AGE_HOURS = 20;

const LABEL: Record<string, string> = {
  "1x2": "1X2", double_chance: "double chance", dnb: "draw no bet",
  ou15: "over/under 1.5", ou25: "over/under 2.5", ou35: "over/under 3.5", btts: "both teams to score",
};

export type GeminiModel = {
  trainedAt: string;
  samples: number;
  markets: Record<string, MarketModel>;
  perMarket: { market: string; n: number; claimed: number; hit: number }[];
  lessons: string[];
  mistakes: string[];
  /** Track record of each prediction site (as reported by Gemini), graded on real results. */
  siteStats?: SiteStat[];
};

export type SiteStat = { site: string; winnerN: number; winnerHit: number; bttsN: number; bttsHit: number };

type MatchLike = { homeTeam: string; awayTeam: string; oddsJson?: string | null; bestBookOddsJson?: string | null; leagueId?: string | null };

const pct = (x: number) => `${Math.round(x * 100)}%`;

export async function trainGeminiModel(): Promise<GeminiModel> {
  const rows = await db.modelState.findMany({ where: { key: { startsWith: AI_KEY_PREFIX } }, select: { notes: true } });
  const analyses: MatchAnalysis[] = [];
  for (const r of rows) { try { if (r.notes) analyses.push(JSON.parse(r.notes)); } catch { /* skip */ } }

  const matches = await db.match.findMany({
    where: { id: { in: analyses.map(a => a.matchId) }, status: "finished", homeScore: { not: null }, awayScore: { not: null } },
    select: {
      id: true, matchDate: true, homeTeam: true, awayTeam: true, homeScore: true, awayScore: true,
      htHomeScore: true, htAwayScore: true, oddsJson: true, bestBookOddsJson: true, leagueId: true,
      league: { select: { name: true } },
    },
  });
  const byId = new Map(matches.map(m => [m.id, m]));

  const now = Date.now();
  const byMarket = new Map<string, Sample[]>();
  const byLeague = new Map<string, { n: number; claimed: number; hit: number }>();
  const misses: { date: string; text: string; p: number }[] = [];

  const sites = new Map<string, SiteStat>();
  for (const a of analyses) {
    const m = byId.get(a.matchId);
    if (!m) continue;
    // Grade each prediction site Gemini reported for this match.
    const res = m.homeScore! > m.awayScore! ? "1" : m.homeScore! < m.awayScore! ? "2" : "X";
    const btts = m.homeScore! > 0 && m.awayScore! > 0 ? "yes" : "no";
    for (const sp of a.sites ?? []) {
      const st = sites.get(sp.site) ?? { site: sp.site, winnerN: 0, winnerHit: 0, bttsN: 0, bttsHit: 0 };
      if (sp.winner) { st.winnerN++; if (sp.winner === res) st.winnerHit++; }
      if (sp.btts) { st.bttsN++; if (sp.btts === btts) st.bttsHit++; }
      sites.set(sp.site, st);
    }
    const result = { homeScore: m.homeScore!, awayScore: m.awayScore!, htHomeScore: m.htHomeScore ?? undefined, htAwayScore: m.htAwayScore ?? undefined };
    for (const p of a.picks) {
      const won = evaluatePrediction({ market: p.market, selection: p.selection }, result, m.homeTeam, m.awayTeam);
      if (won === null || !(p.probability > 0 && p.probability < 1)) continue;
      const y = won ? 1 : 0;
      const days = Math.max(0, (now - new Date(`${m.matchDate}T12:00:00Z`).getTime()) / 86400000);
      const s: Sample = {
        y, p: p.probability, date: m.matchDate, league: m.leagueId,
        x: features(p.probability, p.market, p.selection, m),
        wt: Math.pow(0.5, days / HALF_LIFE_DAYS),
      };
      if (!byMarket.has(p.market)) byMarket.set(p.market, []);
      byMarket.get(p.market)!.push(s);

      const lg = m.league?.name ?? "Unknown league";
      const L = byLeague.get(lg) ?? { n: 0, claimed: 0, hit: 0 };
      L.n++; L.claimed += p.probability; L.hit += y;
      byLeague.set(lg, L);

      if (!y && p.probability >= 0.65) {
        misses.push({
          date: m.matchDate, p: p.probability,
          text: `${m.matchDate} ${m.homeTeam} v ${m.awayTeam} (${lg}): you gave ${LABEL[p.market] ?? p.market} "${p.selection}" ${pct(p.probability)}, final score ${m.homeScore}-${m.awayScore}`,
        });
      }
    }
  }

  const markets: Record<string, MarketModel> = {};
  const perMarket: GeminiModel["perMarket"] = [];
  const lessons: string[] = [];
  let samples = 0;
  for (const [market, ss] of byMarket) {
    samples += ss.length;
    markets[market] = trainMarket(market, ss);
    const claimed = ss.reduce((a, s) => a + s.p, 0) / ss.length;
    const hit = ss.reduce((a, s) => a + s.y, 0) / ss.length;
    perMarket.push({ market, n: ss.length, claimed, hit });
    if (ss.length >= 10 && claimed - hit >= 0.07) {
      lessons.push(`${LABEL[market] ?? market}: your picks won ${pct(hit)} but you claimed ${pct(claimed)} on average (${ss.length} picks) — you are over-confident here, lower these probabilities.`);
    } else if (ss.length >= 10 && hit - claimed >= 0.07) {
      lessons.push(`${LABEL[market] ?? market}: your picks won ${pct(hit)} while you claimed ${pct(claimed)} (${ss.length} picks) — you are too cautious here.`);
    }
  }
  for (const [lg, L] of byLeague) {
    if (L.n >= 8 && (L.claimed - L.hit) / L.n >= 0.12) {
      lessons.push(`${lg}: your picks won ${pct(L.hit / L.n)} vs ${pct(L.claimed / L.n)} claimed (${L.n} picks) — this league surprises you; be more careful.`);
    }
  }
  const mistakes = misses.sort((a, b) => b.date.localeCompare(a.date) || b.p - a.p).slice(0, 8).map(m => m.text);

  const siteStats = [...sites.values()].sort((a, b) => b.bttsN + b.winnerN - a.bttsN - a.winnerN);
  return { trainedAt: new Date().toISOString(), samples, markets, perMarket: perMarket.sort((a, b) => b.n - a.n), lessons: lessons.slice(0, 8), mistakes, siteStats };
}

const g = globalThis as unknown as { __geminiModel?: { model: GeminiModel | null; at: number } };

/** Current Gemini learning model (cached; retrained when older than 20 h or on request). Never throws. */
export async function getGeminiModel(opts?: { retrain?: boolean }): Promise<GeminiModel | null> {
  const c = g.__geminiModel;
  if (!opts?.retrain && c && Date.now() - c.at < 10 * 60 * 1000) return c.model;
  try {
    let model: GeminiModel | null = null;
    if (!opts?.retrain) {
      const row = await db.modelState.findUnique({ where: { key: KEY } });
      if (row?.notes) { try { model = JSON.parse(row.notes); } catch { model = null; } }
    }
    if (!model || Date.now() - new Date(model.trainedAt).getTime() > MAX_AGE_HOURS * 3600000) {
      model = await trainGeminiModel();
      await db.modelState.upsert({
        where: { key: KEY },
        create: { key: KEY, value: model.samples, notes: JSON.stringify(model) },
        update: { value: model.samples, notes: JSON.stringify(model) },
      });
    }
    g.__geminiModel = { model, at: Date.now() };
    return model;
  } catch (err) {
    console.warn("[gemini-learning] unavailable:", err);
    return c?.model ?? null;
  }
}

/** Gemini's probability after its own learned correction, or null when that market's correction isn't active yet. */
export function calibrateGemini(
  model: GeminiModel | null | undefined,
  p: { market: string; selection: string; probability: number },
  m: MatchLike | null | undefined,
): number | null {
  const mm = model?.markets?.[p.market];
  if (!mm || !mm.active || !m || !(p.probability > 0 && p.probability < 1)) return null;
  const v = predict(mm.w, mm.league, { x: features(p.probability, p.market, p.selection, m), league: m.leagueId ?? null });
  return Math.min(0.99, Math.max(0.01, v));
}

/** Prompt section with Gemini's own lessons and recent misses. */
/** How far a site can be trusted for a market so far (shrunk towards 50% while the sample is small). */
export function siteReliability(model: GeminiModel | null | undefined, site: string, kind: "btts" | "winner"): number {
  const s = model?.siteStats?.find(x => x.site === site);
  const n = s ? (kind === "btts" ? s.bttsN : s.winnerN) : 0;
  const hit = s ? (kind === "btts" ? s.bttsHit : s.winnerHit) : 0;
  return (hit + 5) / (n + 10); // 10 pseudo-picks at 50%
}

function siteLines(model: GeminiModel | null | undefined): string[] {
  return (model?.siteStats ?? [])
    .filter(s => s.bttsN + s.winnerN >= 6)
    .map(s => `- ${s.site}: winner calls right ${s.winnerN ? pct(s.winnerHit / s.winnerN) : "n/a"} (${s.winnerN}), BTTS calls right ${s.bttsN ? pct(s.bttsHit / s.bttsN) : "n/a"} (${s.bttsN})`);
}

export function lessonsForPrompt(model: GeminiModel | null | undefined): string {
  const sl = siteLines(model);
  const siteBlock = sl.length ? `Track record of the prediction sites on this site's matches so far (trust the better ones more):\n${sl.join("\n")}` : "";
  if (!model || (model.lessons.length === 0 && model.mistakes.length === 0)) return siteBlock;
  const parts = ["Your own track record on this site (learn from it and correct these biases):"];
  for (const p of model.perMarket.slice(0, 7)) {
    if (p.n >= 5) parts.push(`- ${LABEL[p.market] ?? p.market}: claimed ${pct(p.claimed)} on average, actually won ${pct(p.hit)} (${p.n} picks)`);
  }
  for (const l of model.lessons) parts.push(`- Lesson: ${l}`);
  if (model.mistakes.length) {
    parts.push("Recent confident picks that lost (understand why before repeating the pattern):");
    for (const m of model.mistakes) parts.push(`- ${m}`);
  }
  if (siteBlock) parts.push(siteBlock);
  return parts.join("\n");
}
