/**
 * Gemini daily parlays — built independently from Gemini's own picks.
 *
 * Independence from the engine:
 *   - Gemini never sees the engine's picks (lib/ai/match-analysis), and its
 *     daily run chooses matches on its own (lib/app/api/ai/daily).
 *   - Gemini is given the bookmaker's probabilities and compares them with its
 *     own view before deciding; a pick only enters a parlay if Gemini's final
 *     chance is not below the bookmaker's (MAX_BELOW_BOOKMAKER).
 *   - Win chance = Gemini's OWN probability, corrected by its own past
 *     results once that correction has proven itself (lib/ai/gemini-learning).
 *     It is NOT blended with the engine, nor with the bookmaker.
 * Same safety frame as the engine's parlays (lib/daily-parlays/builder.ts):
 * 1X2 / double chance / goals O/U 2.5 at real bookmaker prices, leg odds
 * 1.20–2.60, win chance ≥ 50%, Double + Treble + Odds-5 Accumulator, each
 * match in one parlay only.
 * `agree` is only a comparison shown afterwards (the engine picked the same
 * outcome) — it plays no part in choosing the legs.
 *
 * Analyses are frozen at kick-off, so past days are rebuilt for an honest
 * record (without the learned correction, which has seen those results).
 */

import { buildDailyParlays, type DPMatch, type DPParlay } from "@/lib/daily-parlays/builder";
import type { MatchAnalysis } from "./match-analysis";
import { calibrateGemini, type GeminiModel } from "./gemini-learning";
import { impliedProb } from "@/lib/odds/real-odds";

/** A Gemini pick may go into a parlay only if Gemini is at least this close to the bookmaker's probability (or above it). */
const MAX_BELOW_BOOKMAKER = 0.02;

const PARLAY_MARKETS = ["1x2", "double_chance", "ou25"];

export type GeminiParlay = DPParlay & { legs: (DPParlay["legs"][number] & { agree: boolean })[] };

export function buildGeminiParlays(
  date: string,
  matches: DPMatch[],
  analyses: Map<string, MatchAnalysis>,
  model?: GeminiModel | null,
): { parlays: GeminiParlay[]; poolSize: number; note: string | null; analysed: number; eligible: number; learned: number; belowMarket: number } {
  const eligible = matches.filter(m => !!(m.oddsJson || m.bestBookOddsJson));
  let learned = 0;
  let belowMarket = 0;
  const withAi = matches
    .filter(m => analyses.has(m.id))
    .map(m => {
      const a = analyses.get(m.id)!;
      return {
        ...m,
        predictions: a.picks
          .filter(p => PARLAY_MARKETS.includes(p.market))
          .map(p => {
            const c = calibrateGemini(model, p, m);
            if (c !== null) learned++;
            return { market: p.market, selection: p.selection, probability: c ?? p.probability, coverage: "real" };
          })
          // Compare with the bookmaker: only picks where Gemini's final chance is
          // at or above the bookmaker's margin-free probability (Gemini agrees
          // with the market or sees value) — never picks it rates below the market.
          .filter(p => {
            const bq = impliedProb(p.market, p.selection, m);
            if (bq === null) return true; // no price → the builder drops it anyway
            if (p.probability < bq - MAX_BELOW_BOOKMAKER) { belowMarket++; return false; }
            return true;
          }),
        enginePicks: m.predictions,
      };
    });

  // modelWeight 1 → win chance is Gemini's own (corrected) probability only.
  // Cross-check news signal = Gemini's own analysis (it searched the latest news).
  const built = buildDailyParlays(date, withAi, null, { modelWeight: 1, news: analyses, bestPriceOnly: false });
  const engineOf = new Map(withAi.map(m => [m.id, m.enginePicks]));
  const parlays: GeminiParlay[] = built.parlays.map(p => ({
    ...p,
    id: p.id.replace(/^dp-/, "gm-"),
    name: `Gemini ${p.name}`,
    description: p.description.replace("picks", "Gemini picks"),
    legs: p.legs.map(l => ({
      ...l,
      agree: (engineOf.get(l.matchId) ?? []).some(e => e.market === l.market && e.selection === l.selection),
    })),
  }));

  let note = built.note;
  if (withAi.length === 0) note = "No stored Gemini analyses for these matches. An optional AI model must be configured before this section can populate.";
  else if (withAi.length < eligible.length) note = `${note ? note + " " : ""}Built from the ${withAi.length} of ${eligible.length} priced matches Gemini has analysed so far.`;

  return { parlays, poolSize: built.poolSize, note, analysed: withAi.length, eligible: eligible.length, learned, belowMarket };
}
