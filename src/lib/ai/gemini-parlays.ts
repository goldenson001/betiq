/**
 * Gemini daily parlays — the same parlays as the engine, built from Gemini's picks.
 *
 * To stay fully aligned with the engine, this uses the SAME builder
 * (lib/daily-parlays/builder.ts) with the SAME rules:
 *   - markets: 1X2 (home/away win), double chance, goals over/under 2.5
 *   - real bookmaker prices only (double chance priced from the real 1X2 odds)
 *   - leg odds 1.20–2.60 (relaxed step by step on quiet days), win chance ≥ 50%
 *   - win chance = half Gemini's probability + half the bookmaker's margin-free probability
 *   - Banker Double (top 2), Safe Treble (next 3), Odds-5 Accumulator (from the rest),
 *     each match used in one parlay only
 * The only difference is whose probabilities pick the legs: Gemini's instead of
 * the engine's. Legs where Gemini and the engine pick the same outcome are
 * flagged `agree`.
 *
 * Gemini analyses are frozen at kick-off, so past days can be rebuilt for an
 * honest track record, exactly like the engine's.
 */

import { buildDailyParlays, type DPMatch, type DPParlay } from "@/lib/daily-parlays/builder";
import type { MatchAnalysis } from "./match-analysis";

const PARLAY_MARKETS = ["1x2", "double_chance", "ou25"];

export type GeminiParlay = DPParlay & { legs: (DPParlay["legs"][number] & { agree: boolean })[] };

export function buildGeminiParlays(
  date: string,
  matches: DPMatch[],
  analyses: Map<string, MatchAnalysis>,
): { parlays: GeminiParlay[]; poolSize: number; note: string | null; analysed: number; eligible: number } {
  const eligible = matches.filter(m => !!(m.oddsJson || m.bestBookOddsJson));
  const withAi = matches
    .filter(m => analyses.has(m.id))
    .map(m => {
      const a = analyses.get(m.id)!;
      return {
        ...m,
        // Gemini's picks in the parlay markets, in the engine's format.
        predictions: a.picks
          .filter(p => PARLAY_MARKETS.includes(p.market))
          .map(p => ({ market: p.market, selection: p.selection, probability: p.probability, coverage: "real" })),
        // The engine's own picks, kept to flag agreement.
        enginePicks: m.predictions,
      };
    });

  const built = buildDailyParlays(date, withAi);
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
  if (withAi.length === 0) note = "Gemini hasn't analysed today's matches yet — it runs automatically each morning (and you can analyse a match from its details).";
  else if (withAi.length < eligible.length) note = `${note ? note + " " : ""}Built from the ${withAi.length} of ${eligible.length} priced matches Gemini has analysed so far.`;

  return { parlays, poolSize: built.poolSize, note, analysed: withAi.length, eligible: eligible.length };
}
