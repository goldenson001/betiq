/**
 * Confidence Engine
 * ──────────────────
 * Takes the engine's per-match predictions and builds EIGHT daily parlay tiers
 * calibrated for different risk appetites:
 *
 *   1. safest      — 2-3 legs, each leg probability >= SAFEST_MIN_LEG_PROB
 *                    (default 0.80) AND consensusSources >= SAFEST_MIN_LEG_SOURCES
 *                    (default 2). Target: ~50-65% combined win probability.
 *                    For investors who want high win-rate, low-variance returns.
 *   2. medium_risk — 3-4 legs, each leg probability >= 0.55. Target: ~25-50%
 *                    combined win probability. Balanced growth.
 *   3. high_risk   — 4-5 legs, each leg probability >= 0.40. Target: ~5-20%
 *                    combined win probability. Higher upside, higher variance.
 *   4. mega_odds   — 5-6 legs targeting combined odds >= 20/1. Each leg
 *                    probability >= 0.15. Longshot parlay for lottery-style
 *                    payouts.
 *   5. odds_3_a    — Target combined odds ~3.0 (±25%). Leg count is whatever
 *   6. odds_3_b      it takes — each leg probability >= 0.70 (close-to-no-loss
 *                    picks). Two independent parlays (A and B) so you have a
 *                    choice; B excludes matches already used in A.
 *   7. odds_5_a    — Target combined odds ~5.0 (±25%). Each leg probability
 *   8. odds_5_b      >= 0.60. Same A/B independence rule.
 *
 * Each parlay also gets a Kelly criterion stake (1/8 fraction, capped at 2%
 * of bankroll — parlays are much higher variance than single bets).
 *
 * B4 upgrade: Correlation-aware Kelly. Parlay legs are NOT actually
 * independent — same-league same-day legs share referee/weather/pitch
 * conditions, and 3+ legs within a 2-hour window share pitch-weather
 * correlation. We apply a haircut to combinedProbability before computing
 * Kelly, so effective stake shrinks for correlated parlays.
 *
 * B5 upgrade: No-overlap rule. Each match appears in AT MOST ONE parlay tier
 * per day. Build order: safest → medium → high → mega → odds_3_a → odds_3_b
 * → odds_5_a → odds_5_b. Each tier claims its matchIds and removes them from
 * the pool seen by subsequent tiers. A tier may end up empty if all its
 * eligible matches were claimed by an earlier tier — that's intentional
 * (an empty tier is better than a duplicated leg).
 *
 * Persists all eight parlays to DB. Idempotent: clears existing parlays for
 * the date before re-creating.
 */

import { db } from "@/lib/db";
import { kellyParlay as kellyParlayStake, type KellyResult } from "@/lib/learning/kelly";
import { correlationHaircut } from "@/lib/learning/risk";
import { ENGINE_CONFIG } from "@/lib/config";
import {
  computeLegMLScore,
  bayesianCombinedProb,
  loadAllParlayTierStats,
  loadSourceMLInfo,
  getMLWeights,
  computeTierHaircut,
  type LegInput,
  type LegMLScore,
  type ParlayTierStatsRow,
  type SourceMLInfo,
} from "@/lib/learning/parlay-ml";
import { loadIsotonicFits, loadRecentRoi, loadSourceMarketCalibrations, loadSourceMarketIsotonicFits } from "@/lib/learning/calibration-store";
import { loadMarketLeagueClvMap } from "@/lib/learning/feedback";
import { writePickAudit } from "@/lib/audit/pick-audit";
import { recordStakeRecommendations, type StakeRecommendation } from "@/lib/audit/stake-ledger";
import { getBankrollState } from "@/lib/audit/bankroll";
import { getCombinedRiskState, type CombinedRiskState } from "@/lib/audit/risk-context";
import { computeDrawdownState, type DrawdownDecision } from "@/lib/learning/risk";

interface ParlayLeg {
  predictionId: string;
  matchId: string;
  matchLabel: string;
  market: string;
  selection: string;
  odds: number;
  probability: number;
  confidence: number;
  // ── B4: Correlation inputs ──────────────────────────────────────────────
  leagueId?: string | null;
  kickoffUtc?: Date | string | null;
}

interface ParlayCandidate {
  legs: ParlayLeg[];
  combinedProbability: number;
  combinedOdds: number;
  confidence: number; // 0-100
  expectedValue: number;
  // ── B4: Correlation diagnostics ──────────────────────────────────────────
  correlationHaircutMultiplier?: number; // 1.0 = no haircut, 0.5 = halved
  rawCombinedProbability?: number; // before haircut
  // ── ML: per-leg ML scores + Bayesian-adjusted combined probability ────────
  legMLScores?: LegMLScore[];
  mlAdjustedProbability?: number;
  mlScore?: number; // parlay-level reliability (avg of leg reliabilities)
  mlSampleCount?: number;
}

/** Returns an empty ParlayCandidate — used by the pool-quality gate (gap A5)
 *  to short-circuit all tier builds on thin/weak slates without running the
 *  builders. Same shape as `evaluateParlay([])` but more readable at call
 *  sites: `poolSkipped ? emptyCandidate() : buildGreedyParlayML(...)`. */
function emptyCandidate(): ParlayCandidate {
  return evaluateParlay([]);
}

function evaluateParlay(legs: ParlayLeg[]): ParlayCandidate {
  const rawCombinedProbability = legs.reduce((p, l) => p * l.probability, 1);
  const combinedOdds = legs.reduce((o, l) => o * l.odds, 1);
  // ── B4: Apply correlation haircut ──────────────────────────────────────
  // The independence assumption (Π p_i) over-estimates win probability when
  // legs are correlated. Apply a haircut based on same-league pairs and
  // time-clustered legs. Haircut is multiplied INTO the combined probability.
  const haircutMult = correlationHaircut(legs);
  const combinedProbability = rawCombinedProbability * haircutMult;
  const expectedValue = combinedOdds * combinedProbability - 1;
  // Confidence for parlays is a blend: combined probability * sqrt(num legs)
  // (so a 4-leg parlay with 0.7 each leg doesn't get a tiny confidence score)
  const numLegsFactor = Math.sqrt(legs.length);
  const rawConfidence = combinedProbability * numLegsFactor * 0.6 + Math.min(0.4, expectedValue + 0.5);
  const confidence = Math.max(5, Math.min(95, Math.round(rawConfidence * 100)));
  return {
    legs,
    combinedProbability,
    combinedOdds,
    confidence,
    expectedValue,
    correlationHaircutMultiplier: legs.length >= 2 ? haircutMult : undefined,
    rawCombinedProbability: legs.length >= 2 ? rawCombinedProbability : undefined,
  };
}

/**
 * Evaluate a parlay using ML-adjusted probabilities for each leg.
 *
 * Same shape as `evaluateParlay`, but uses each leg's `adjustedProb` (from
 * `computeLegMLScore`) instead of the raw engine `probability`. This means
 * the combined probability reflects BOTH the stated probability AND how much
 * the ML model trusts that probability.
 *
 * Also carries the per-leg ML scores + parlay-level ML score so it can be
 * persisted on the Parlay row for UI display + audit.
 */
function evaluateParlayWithML(
  legs: ParlayLeg[],
  legMLScores: LegMLScore[],
  /** A4: Per-tier adaptive haircut. When provided AND mature (sampleCount ≥ 10
   *  with non-zero avgTheoreticalProb), the haircut is derived from
   *  observedWinRate / avgTheoreticalProb instead of the flat 0.92. Falls
   *  back to LEGACY_PARLAY_HAIRCUT on cold start or when null. */
  tierStats?: ParlayTierStatsRow | null
): ParlayCandidate {
  if (legs.length === 0) return evaluateParlay([]);

  // ── v3 PROBABILITY HAIRCUT (user request: "parlay record isn't looking ok") ──
  // Stated leg probabilities are systematically overconfident — a "0.80 prob"
  // leg realizes at ~0.70. When you multiply 2-3 overconfident probabilities
  // together for a parlay, the overconfidence compounds: 0.80 × 0.80 = 0.64
  // theoretical, but realized is closer to 0.49 (0.70 × 0.70).
  //
  // A4 (this change): the haircut is now PER-TIER ADAPTIVE. Instead of a flat
  // 0.92 discount, we compute the ratio of realized vs theoretical win rate
  // for this tier and use that as the multiplier (clamped to [0.70, 0.98]).
  // - A tier that realizes at 60% with 70% theoretical → multiplier 0.857
  // - A tier that realizes at 70% with 70% theoretical → multiplier 0.98 (cap)
  // - A tier that realizes at 50% with 70% theoretical → multiplier 0.70 (floor)
  // Cold start (sampleCount < 10 or no avgTheoreticalProb) → 0.92 legacy.
  //
  // Combined with the existing 0.7/0.3 blend in computeLegMLScore (calibrated
  // prob × 0.7 + reliability × 0.3), the effective discount on a 0.80 stated
  // prob with the legacy 0.92 haircut is:
  //   adjustedProb (no haircut) = 0.80 × 0.7 + reliability × 0.3 ≈ 0.794
  //   adjustedProb (with 0.92 haircut) = 0.794 × 0.92 = 0.730
  // So a 0.80 stated prob leg contributes 0.730 to the parlay product — close
  // to the ~0.70 realized rate. With A4, this discount now tracks each tier's
  // actual overconfidence, so well-calibrated tiers pay less of a penalty and
  // chronically overconfident tiers pay more.
  const PARLAY_PROB_HAIRCUT = computeTierHaircut(tierStats);
  const rawCombinedProbability = legs.reduce(
    (p, _, i) => p * (legMLScores[i].adjustedProb * PARLAY_PROB_HAIRCUT),
    1
  );
  const combinedOdds = legs.reduce((o, l) => o * l.odds, 1);
  const haircutMult = correlationHaircut(legs);
  const combinedProbability = rawCombinedProbability * haircutMult;
  const expectedValue = combinedOdds * combinedProbability - 1;
  const numLegsFactor = Math.sqrt(legs.length);
  const rawConfidence = combinedProbability * numLegsFactor * 0.6 + Math.min(0.4, expectedValue + 0.5);
  const confidence = Math.max(5, Math.min(95, Math.round(rawConfidence * 100)));

  // Parlay-level ML score = average of leg reliabilities (so a parlay with
  // one weak leg gets penalized even if the other legs are strong).
  const mlScore = legs.length > 0
    ? legMLScores.reduce((s, l) => s + l.reliability, 0) / legs.length
    : 0;

  return {
    legs,
    combinedProbability,
    combinedOdds,
    confidence,
    expectedValue,
    correlationHaircutMultiplier: legs.length >= 2 ? haircutMult : undefined,
    rawCombinedProbability: legs.length >= 2 ? rawCombinedProbability : undefined,
    legMLScores,
    mlScore,
  };
}

/**
 * Generic greedy parlay builder. Starts with the highest-quality leg and
 * adds legs that maximize expected value while keeping each leg's probability
 * above `minLegProb` AND keeping combined probability above `minCombinedProb`.
 *
 * Excludes combo / synthetic markets (bet_builder, win_btts, correct_score)
 * since these overlap with base markets and would double-count signal.
 *
 * B3 upgrade: optional `minConsensus` requires each leg to have at least N
 * independent sources agreeing. Used by the safest tier to enforce multi-
 * source consensus (no single-source "safe" legs).
 */
function buildGreedyParlay(
  allLegs: ParlayLeg[],
  opts: {
    maxLegs: number;
    minLegProb: number;
    minCombinedProb: number;
    minConsensus?: number;
  }
): ParlayCandidate {
  const EXCLUDED = new Set(["bet_builder", "win_btts", "correct_score", "htft"]);
  const eligible = allLegs
    .filter((l) => !EXCLUDED.has(l.market))
    .filter((l) => l.probability >= opts.minLegProb)
    .filter((l) => (opts.minConsensus ?? 0) <= 0 || (l as { consensusSources?: number }).consensusSources !== undefined && (l as { consensusSources?: number }).consensusSources! >= (opts.minConsensus ?? 0))
    .sort((a, b) => b.probability * b.confidence - a.probability * a.confidence);
  if (eligible.length === 0) {
    return evaluateParlay([]);
  }
  const legs: ParlayLeg[] = [eligible[0]];
  const used = new Set<string>([eligible[0].matchId]);
  while (legs.length < opts.maxLegs) {
    let bestGain = -Infinity;
    let bestLeg: ParlayLeg | null = null;
    for (const leg of eligible) {
      if (used.has(leg.matchId)) continue;
      const trial = [...legs, leg];
      const cand = evaluateParlay(trial);
      if (cand.combinedProbability < opts.minCombinedProb) continue;
      // Greedy on expected value — but penalize tiny probability legs
      const gain = cand.expectedValue;
      if (gain > bestGain) {
        bestGain = gain;
        bestLeg = leg;
      }
    }
    if (!bestLeg) break;
    legs.push(bestLeg);
    used.add(bestLeg.matchId);
  }
  return evaluateParlay(legs);
}

/**
 * ML-aware greedy parlay builder. Same structural shape as `buildGreedyParlay`
 * but uses ML reliability scores to:
 *   1. Rank eligible legs (sort by ML reliability desc, not prob × confidence)
 *   2. Compute combined probability using ML-adjusted per-leg probabilities
 *   3. Filter out legs whose ML reliability falls below `minReliability`
 *
 * This is the SAFETY-FIRST version: a 0.80 prob leg from a single low-quality
 * source will rank LOWER than a 0.78 prob leg from 4 high-quality sources in
 * agreement, because the ML score reflects our actual confidence in the
 * probability, not just the probability itself.
 *
 * `legMLMap` is a pre-computed map from predictionId → LegMLScore (computed
 * once per pipeline run for all candidate legs, then reused across tiers).
 */
function buildGreedyParlayML(
  allLegs: ParlayLeg[],
  legMLMap: Map<string, LegMLScore>,
  opts: {
    maxLegs: number;
    minLegProb: number;
    minCombinedProb: number;
    minConsensus?: number;
    minReliability?: number; // ML reliability threshold (default 0 = no threshold)
    /**
     * HARD H2H safety gate. If set AND H2H data is available for a leg, the
     * leg's H2H agreement score must be >= this value to be eligible.
     * Legs WITHOUT H2H data are NOT penalized (they pass through) — we don't
     * want to starve the safest tier when ESPN doesn't provide H2H for a
     * fixture, only to FILTER OUT legs where H2H actively contradicts the pick.
     */
    minH2HAgreement?: number;
  },
  /** A4: Per-tier adaptive haircut — passed through to evaluateParlayWithML. */
  tierStats?: ParlayTierStatsRow | null
): ParlayCandidate {
  const EXCLUDED = new Set(["bet_builder", "win_btts", "correct_score", "htft"]);
  const minRel = opts.minReliability ?? 0;
  const minH2H = opts.minH2HAgreement;

  const eligible = allLegs
    .filter((l) => !EXCLUDED.has(l.market))
    .filter((l) => l.probability >= opts.minLegProb)
    .filter((l) => (opts.minConsensus ?? 0) <= 0 || ((l as { consensusSources?: number }).consensusSources ?? 0) >= (opts.minConsensus ?? 0))
    .filter((l) => {
      const ml = legMLMap.get(l.predictionId);
      return ml ? ml.reliability >= minRel : true;
    })
    // ── HARD H2H gate (B9): if H2H data is available and contradicts the
    // pick (score < minH2HAgreement), EXCLUDE the leg entirely. Legs without
    // H2H data pass through — we only filter when we have evidence the H2H
    // disagrees with the prediction.
    .filter((l) => {
      if (minH2H === undefined) return true;
      const ml = legMLMap.get(l.predictionId);
      if (!ml || !ml.h2hBreakdown) return true; // no H2H data → don't penalize
      return ml.h2hBreakdown.score >= minH2H;
    })
    // ── ML sort: reliability desc, tiebreak by prob*confidence desc ──────────
    .sort((a, b) => {
      const mlA = legMLMap.get(a.predictionId)?.reliability ?? 0;
      const mlB = legMLMap.get(b.predictionId)?.reliability ?? 0;
      if (Math.abs(mlB - mlA) > 0.001) return mlB - mlA;
      return b.probability * b.confidence - a.probability * a.confidence;
    });

  if (eligible.length === 0) {
    return evaluateParlay([]);
  }

  const legs: ParlayLeg[] = [eligible[0]];
  const used = new Set<string>([eligible[0].matchId]);
  while (legs.length < opts.maxLegs) {
    let bestGain = -Infinity;
    let bestLeg: ParlayLeg | null = null;
    for (const leg of eligible) {
      if (used.has(leg.matchId)) continue;
      const trial = [...legs, leg];
      const trialML = trial.map((l) => legMLMap.get(l.predictionId)!).filter(Boolean);
      if (trialML.length !== trial.length) continue; // missing ML score — skip
      const cand = evaluateParlayWithML(trial, trialML, tierStats);
      if (cand.combinedProbability < opts.minCombinedProb) continue;
      // Greedy on expected value — but the EV is now computed with ML-adjusted
      // probabilities, so safer legs (higher reliability) naturally score
      // higher when their probabilities are similar.
      const gain = cand.expectedValue;
      if (gain > bestGain) {
        bestGain = gain;
        bestLeg = leg;
      }
    }
    if (!bestLeg) break;
    legs.push(bestLeg);
    used.add(bestLeg.matchId);
  }

  const finalML = legs.map((l) => legMLMap.get(l.predictionId)!).filter(Boolean);
  if (finalML.length !== legs.length) {
    // Fallback: if any leg is missing an ML score, evaluate without ML
    return evaluateParlay(legs);
  }
  return evaluateParlayWithML(legs, finalML, tierStats);
}

/**
 * ML-aware target-odds builder. Same shape as `buildTargetOddsParlay` but
 * uses ML reliability to rank eligible legs and ML-adjusted probabilities
 * for the combined-odds math. Picks the highest-ML legs first, then stops
 * once combined odds reaches the target range.
 */
function buildTargetOddsParlayML(
  allLegs: ParlayLeg[],
  legMLMap: Map<string, LegMLScore>,
  opts: {
    targetOdds: number;
    tolerance?: number;
    minLegProb: number;
    maxLegs?: number;
    minLegs?: number;
    minReliability?: number;
    /**
     * HARD H2H safety gate. See buildGreedyParlayML for semantics.
     */
    minH2HAgreement?: number;
  },
  usedMatchIds: Set<string>,
  /** A4: Per-tier adaptive haircut — passed through to evaluateParlayWithML. */
  tierStats?: ParlayTierStatsRow | null
): ParlayCandidate {
  const EXCLUDED = new Set(["bet_builder", "win_btts", "correct_score", "htft"]);
  const tolerance = opts.tolerance ?? 0.25;
  const maxLegs = opts.maxLegs ?? 8;
  const minLegs = opts.minLegs ?? 2;
  const minRel = opts.minReliability ?? 0;
  const minH2H = opts.minH2HAgreement;
  const target = opts.targetOdds;
  const lowerBound = target * (1 - tolerance);
  const upperBound = target * (1 + tolerance);

  // Eligible legs: not excluded, not already used, prob >= minLegProb,
  // ML reliability >= minReliability, H2H agreement >= minH2HAgreement (when data exists).
  // Sort by ML reliability desc (so we pick the safest legs first), with
  // tiebreak by odds desc (higher-odds legs get us to target faster).
  const eligible = allLegs
    .filter((l) => !EXCLUDED.has(l.market))
    .filter((l) => !usedMatchIds.has(l.matchId))
    .filter((l) => l.probability >= opts.minLegProb)
    .filter((l) => {
      const ml = legMLMap.get(l.predictionId);
      return ml ? ml.reliability >= minRel : true;
    })
    // ── HARD H2H gate (B9): same semantics as in buildGreedyParlayML ──────
    .filter((l) => {
      if (minH2H === undefined) return true;
      const ml = legMLMap.get(l.predictionId);
      if (!ml || !ml.h2hBreakdown) return true;
      return ml.h2hBreakdown.score >= minH2H;
    })
    .sort((a, b) => {
      const mlA = legMLMap.get(a.predictionId)?.reliability ?? 0;
      const mlB = legMLMap.get(b.predictionId)?.reliability ?? 0;
      if (Math.abs(mlB - mlA) > 0.001) return mlB - mlA;
      if (Math.abs(b.odds - a.odds) > 0.01) return b.odds - a.odds;
      return b.probability * b.confidence - a.probability * a.confidence;
    });

  if (eligible.length === 0) {
    return evaluateParlay([]);
  }

  const legs: ParlayLeg[] = [];
  const localUsed = new Set<string>(usedMatchIds);
  let currentOdds = 1.0;

  for (const leg of eligible) {
    if (legs.length >= maxLegs) break;
    if (localUsed.has(leg.matchId)) continue;

    const projectedOdds = currentOdds * leg.odds;
    if (legs.length >= minLegs && projectedOdds > upperBound) {
      continue;
    }

    legs.push(leg);
    localUsed.add(leg.matchId);
    currentOdds = projectedOdds;

    if (legs.length >= minLegs && currentOdds >= lowerBound) break;
  }

  if (legs.length === 0) return evaluateParlay([]);

  const finalML = legs.map((l) => legMLMap.get(l.predictionId)!).filter(Boolean);
  if (finalML.length !== legs.length) {
    return evaluateParlay(legs);
  }
  return evaluateParlayWithML(legs, finalML, tierStats);
}

// ──────────────────────────────────────────────────────────────────────────────
// v3.1 BTTS+Win value parlay (user request: "valueable btts+win to the parlays
// too with a high chance of winning")
// ──────────────────────────────────────────────────────────────────────────────
//
// BTTS+Win ("Team to win AND both teams to score") is one of the highest-value
// derivative markets in soccer betting:
//
//   • Typical odds per leg: 3.0–6.0 (vs 1.50–2.50 for the equivalent 1X2 pick)
//   • Typical probability per leg: 0.22–0.35 (vs 0.55–0.70 for 1X2)
//   • It pays roughly 2-3× the 1X2 odds for ~1/3 the win probability — POSITIVE
//     expected value when the model has genuine edge on the BTTS leg.
//
// The engine already produces a `win_btts` market prediction per match (see
// genWinBtts in src/lib/prediction/engine.ts) — selection is "Home Team win +
// BTTS" or "Away Team win + BTTS", probability is P(team win × BTTS × 0.90
// correlation factor), bookOdds are real bookmaker odds when available.
//
// The challenge with pure BTTS+Win DOUBLES (2 BTTS+Win legs) is variance:
//   0.28 × 0.28 = 0.078 theoretical win rate. Even at average odds 4.5 × 4.5
//   = 20.25, EV = 20.25 × 0.078 = 1.58 — looks great, but a 92% loss rate is
//   brutal on capital and the Bayesian learning loop takes ~50 settled samples
//   to calibrate (i.e. 2+ months of daily data before stakes can be trusted).
//
// STRATEGY: MIXED 2-leg parlay — 1 BTTS+Win leg (the value) + 1 SAFE 1X2 /
// double_chance / DNB leg (the lock). The safe leg acts as a probability
// anchor that boosts realized win rate from ~8% to ~20-25%, while the BTTS+Win
// leg delivers the high combined odds (target ~4-9). This gives the user
// "valuable BTTS+Win" with "high chance of winning" — exactly what they asked
// for.
//
// Selection criteria (tightened to ensure positive EV after the 0.92 prob
// haircut applied in evaluateParlayWithML):
//
//   BTTS+Win leg:
//     • market = "win_btts"
//     • probability ≥ 0.25               (model has real signal, not a longshot)
//     • ML reliability ≥ 0.60            (legit sources + consensus + market CLV)
//     • H2H agreement ≥ 0.45             (history doesn't contradict the pick)
//     • bookOdds ≥ 3.0                   (decent value — not a 2.5 chalk)
//
//   Safe anchor leg:
//     • market ∈ {1x2, double_chance, dnb}   (low-variance markets)
//     • probability ≥ 0.70               (real favorite, not a coin-flip)
//     • ML reliability ≥ 0.75            (A-grade reliability)
//     • H2H agreement ≥ 0.55             (history mildly endorses)
//     • bookOdds ≥ 1.30                  (avoids 1.05 chalk that adds no value)
//
//   Combined parlay:
//     • minCombinedProb ≥ 0.18           (theoretical ≥ 0.25 × 0.70 = 0.175)
//     • target combined odds ∈ [4.0, 9.0] (high-value band)
//     • EV > 0 after ML + haircut adjustments
//
// IMPORTANT: This tier is MUTUALLY EXCLUSIVE with the other v3 tiers at the
// MATCH level — same no-overlap / appearance-cap rules apply. The BTTS+Win
// leg's match and the safe leg's match both count toward their respective
// appearance caps.
function buildBttsWinValueParlay(
  allLegs: ParlayLeg[],
  legMLMap: Map<string, LegMLScore>,
  usedMatchIds: Set<string>,
  /** A4: Per-tier adaptive haircut — passed through to evaluateParlayWithML. */
  tierStats?: ParlayTierStatsRow | null
): ParlayCandidate {
  const SAFE_MARKETS = new Set(["1x2", "double_chance", "dnb"]);

  // ── Step 1: filter BTTS+Win legs meeting value criteria ──────────────────
  const bttsWinLegs = allLegs
    .filter((l) => l.market === "win_btts")
    .filter((l) => !usedMatchIds.has(l.matchId))
    .filter((l) => l.probability >= 0.25)
    .filter((l) => l.odds >= 3.0)
    .filter((l) => {
      const ml = legMLMap.get(l.predictionId);
      if (!ml) return false; // require ML score — no cold-start BTTS+Win legs
      if (ml.reliability < 0.60) return false;
      if (ml.h2hBreakdown && ml.h2hBreakdown.score < 0.45) return false;
      return true;
    })
    .sort((a, b) => {
      // Rank by ML reliability desc — pick the most-trusted BTTS+Win leg first.
      // Tiebreak: bookOdds desc (more value), then prob × confidence desc.
      const mlA = legMLMap.get(a.predictionId)?.reliability ?? 0;
      const mlB = legMLMap.get(b.predictionId)?.reliability ?? 0;
      if (Math.abs(mlB - mlA) > 0.001) return mlB - mlA;
      if (Math.abs(b.odds - a.odds) > 0.05) return b.odds - a.odds;
      return b.probability * b.confidence - a.probability * a.confidence;
    });

  if (bttsWinLegs.length === 0) return evaluateParlay([]);

  // ── Step 2: filter safe anchor legs meeting lock criteria ────────────────
  const safeLegs = allLegs
    .filter((l) => SAFE_MARKETS.has(l.market))
    .filter((l) => !usedMatchIds.has(l.matchId))
    .filter((l) => l.probability >= 0.70)
    .filter((l) => l.odds >= 1.30)
    .filter((l) => {
      const ml = legMLMap.get(l.predictionId);
      if (!ml) return false;
      if (ml.reliability < 0.75) return false;
      if (ml.h2hBreakdown && ml.h2hBreakdown.score < 0.55) return false;
      return true;
    })
    .sort((a, b) => {
      // Rank safe legs by ML reliability desc — we want the SAFEST anchor.
      // Tiebreak: probability desc (higher prob = better lock).
      const mlA = legMLMap.get(a.predictionId)?.reliability ?? 0;
      const mlB = legMLMap.get(b.predictionId)?.reliability ?? 0;
      if (Math.abs(mlB - mlA) > 0.001) return mlB - mlA;
      return b.probability - a.probability;
    });

  if (safeLegs.length === 0) return evaluateParlay([]);

  // ── Step 3: find the best (BTTS+Win, Safe) pairing by EV within target band
  // We test the top-N BTTS+Win legs × top-N safe legs and pick the pairing
  // with the highest expected value that lands in the target combined-odds
  // band. Capping at top-N keeps this O(N²) bounded (N ≤ 5 → ≤ 25 trials).
  const TOP_N_BTTS = Math.min(5, bttsWinLegs.length);
  const TOP_N_SAFE = Math.min(5, safeLegs.length);
  const TARGET_ODDS_MIN = 4.0;
  const TARGET_ODDS_MAX = 9.0;
  const MIN_COMBINED_PROB = 0.18;

  let best: ParlayCandidate | null = null;

  for (let i = 0; i < TOP_N_BTTS; i++) {
    const bttsLeg = bttsWinLegs[i];
    const bttsML = legMLMap.get(bttsLeg.predictionId);
    if (!bttsML) continue;

    for (let j = 0; j < TOP_N_SAFE; j++) {
      const safeLeg = safeLegs[j];
      if (safeLeg.matchId === bttsLeg.matchId) continue; // no same-match pairing
      const safeML = legMLMap.get(safeLeg.predictionId);
      if (!safeML) continue;

      const trialLegs = [bttsLeg, safeLeg];
      const trial = evaluateParlayWithML(trialLegs, [bttsML, safeML], tierStats);

      // Hard filter: combined odds must land in target band
      if (trial.combinedOdds < TARGET_ODDS_MIN) continue;
      if (trial.combinedOdds > TARGET_ODDS_MAX) continue;
      // Hard filter: combined probability must clear minimum
      if (trial.combinedProbability < MIN_COMBINED_PROB) continue;
      // Hard filter: must be positive EV (after ML + 0.92 haircut)
      if (trial.expectedValue <= 0) continue;

      if (!best || trial.expectedValue > best.expectedValue) {
        best = trial;
      }
    }
  }

  return best ?? evaluateParlay([]);
}

/**
 * Mega-odds builder — targets combined odds >= 20/1 by stacking lower-probability
 * legs. Uses a 3-tier fallback so we ALWAYS produce a Mega Odds card when any
 * predictions exist (previously a strict 0.15-0.50 band could leave this tier empty
 * and the old card would be wiped on pipeline re-run).
 *
 * Tier 1 — pure longshots: probability in [0.10, 0.50], sorted by odds desc
 * Tier 2 — mid-probability boost: probability in [0.30, 0.60] to push combined odds
 * Tier 3 — best-available fallback: any non-excluded leg, sorted by odds desc,
 *          at least 3 legs (to keep the "mega" feel) even if combined odds < 20
 */
function buildMegaOddsParlay(allLegs: ParlayLeg[]): ParlayCandidate {
  const EXCLUDED = new Set(["bet_builder", "win_btts", "correct_score", "htft"]);
  const TARGET_ODDS = 20.0;
  const MAX_LEGS = 6;
  const MIN_LEGS = 3;

  const legs: ParlayLeg[] = [];
  const used = new Set<string>();

  // Tier 1 — pure longshots (prob 0.10-0.50, highest odds first)
  const longshots = allLegs
    .filter((l) => !EXCLUDED.has(l.market))
    .filter((l) => l.probability >= 0.10 && l.probability <= 0.50)
    .sort((a, b) => b.odds - a.odds);
  for (const leg of longshots) {
    if (legs.length >= MAX_LEGS) break;
    if (used.has(leg.matchId)) continue;
    legs.push(leg);
    used.add(leg.matchId);
    if (evaluateParlay(legs).combinedOdds >= TARGET_ODDS) break;
  }

  // Tier 2 — mid-probability boost (prob 0.30-0.60) if we haven't hit target
  if (legs.length < MAX_LEGS && evaluateParlay(legs).combinedOdds < TARGET_ODDS) {
    const mid = allLegs
      .filter((l) => !EXCLUDED.has(l.market))
      .filter((l) => l.probability >= 0.30 && l.probability <= 0.60)
      .filter((l) => !used.has(l.matchId))
      .sort((a, b) => b.odds - a.odds);
    for (const leg of mid) {
      if (legs.length >= MAX_LEGS) break;
      legs.push(leg);
      used.add(leg.matchId);
      if (evaluateParlay(legs).combinedOdds >= TARGET_ODDS) break;
    }
  }

  // Tier 3 — best-available fallback: ANY non-excluded leg, regardless of prob,
  // so we always produce a Mega Odds card when there are any predictions today.
  // This prevents the mega_odds row from disappearing on pipeline re-runs.
  if (legs.length < MIN_LEGS) {
    legs.length = 0;
    used.clear();
    const anyLeg = allLegs
      .filter((l) => !EXCLUDED.has(l.market))
      .sort((a, b) => b.odds - a.odds);
    for (const leg of anyLeg) {
      if (legs.length >= Math.max(MIN_LEGS, Math.min(MAX_LEGS, 4))) break;
      if (used.has(leg.matchId)) continue;
      legs.push(leg);
      used.add(leg.matchId);
      if (legs.length >= MIN_LEGS && evaluateParlay(legs).combinedOdds >= TARGET_ODDS) break;
    }
  }

  // If still nothing (no eligible legs at all), return empty
  if (legs.length === 0) return evaluateParlay([]);
  return evaluateParlay(legs);
}

// ──────────────────────────────────────────────────────────────────────────────
// B6: Target-odds parlays (odds_3_a/b, odds_5_a/b)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Build a parlay that targets a specific combined odds (e.g. 3.0 or 5.0) by
 * stacking the highest-quality legs available. Unlike the risk-tier parlays
 * above, this builder does NOT care about leg count — it cares about getting
 * the combined odds as close as possible to `targetOdds` while using only
 * high-probability legs (so "close to no chance of losing" per user brief).
 *
 * Algorithm:
 *   1. Filter legs to those with probability >= minLegProb.
 *   2. Sort by (probability * confidence) desc — best picks first.
 *   3. Greedily add legs while:
 *        - combined odds < targetOdds * (1 + tolerance)  [stop once we hit target]
 *        - the next leg's matchId isn't already in the parlay
 *        - we haven't exceeded maxLegs (safety cap)
 *   4. If after adding all eligible legs we still haven't reached the lower
 *      bound, accept the best we got (rare — only on thin days).
 *
 * Key insight: high-probability legs have LOW odds (e.g. 0.92 prob → 1.03
 * odds). So to reach combined odds of 3.0, we typically need 2-4 legs, not
 * 6+ as the first attempt produced. The greedy loop naturally stops once
 * the cumulative product crosses the lower bound.
 *
 * `usedMatchIds` is mutated — the caller passes the running set so this
 * parlay doesn't reuse matches already claimed by earlier parlays (B5
 * no-overlap rule).
 */
function buildTargetOddsParlay(
  allLegs: ParlayLeg[],
  opts: {
    targetOdds: number;
    /** Acceptable range around target. Default 0.25 = ±25% (e.g. 3.0 → 2.25–3.75). */
    tolerance?: number;
    minLegProb: number;
    /** Hard cap on leg count. Default 8. */
    maxLegs?: number;
    /** Minimum legs to keep even if we can't hit target. Default 2. */
    minLegs?: number;
  },
  usedMatchIds: Set<string>
): ParlayCandidate {
  const EXCLUDED = new Set(["bet_builder", "win_btts", "correct_score", "htft"]);
  const tolerance = opts.tolerance ?? 0.25;
  const maxLegs = opts.maxLegs ?? 8;
  const minLegs = opts.minLegs ?? 2;
  const target = opts.targetOdds;
  const lowerBound = target * (1 - tolerance);
  const upperBound = target * (1 + tolerance);

  // Eligible legs: not excluded, not already used, prob >= minLegProb.
  // Sort by ODDS DESCENDING so we pick higher-odds (but still high-prob) legs
  // first — this gets the combined product to the target faster. Among legs
  // with similar odds, the higher-probability one comes first via tiebreak.
  // (Previously sorted by quality desc, which picked all 1.03 legs first and
  // never reached the target — produced 6 legs at combined odds 1.22.)
  const eligible = allLegs
    .filter((l) => !EXCLUDED.has(l.market))
    .filter((l) => !usedMatchIds.has(l.matchId))
    .filter((l) => l.probability >= opts.minLegProb)
    .sort((a, b) => {
      // Primary: odds descending (higher odds first → reach target faster)
      if (Math.abs(b.odds - a.odds) > 0.01) return b.odds - a.odds;
      // Secondary: quality descending (when odds are similar, prefer stronger pick)
      return b.probability * b.confidence - a.probability * a.confidence;
    });

  if (eligible.length === 0) {
    return evaluateParlay([]);
  }

  const legs: ParlayLeg[] = [];
  const localUsed = new Set<string>(usedMatchIds);
  let currentOdds = 1.0;

  // Greedy: keep adding the best-quality leg until we cross lowerBound.
  // We do NOT skip low-odds legs (a 1.05 leg is fine if it's a strong pick)
  // — the loop naturally stops once cumulative odds hits the target.
  for (const leg of eligible) {
    if (legs.length >= maxLegs) break;
    if (localUsed.has(leg.matchId)) continue;

    // If adding this leg would overshoot upperBound by too much AND we
    // already have minLegs, skip it (try to land closer to target).
    // But if we haven't hit minLegs yet, add it anyway — we need at least 2.
    const projectedOdds = currentOdds * leg.odds;
    if (legs.length >= minLegs && projectedOdds > upperBound) {
      // Skip this leg — it'd push us past the target range.
      // Look for a leg with lower odds that keeps us in range.
      continue;
    }

    legs.push(leg);
    localUsed.add(leg.matchId);
    currentOdds = projectedOdds;

    // Stop once we've crossed the lower bound and have at least minLegs.
    if (legs.length >= minLegs && currentOdds >= lowerBound) break;
  }

  // If we never hit the lower bound (rare — thin day with few eligible legs),
  // accept whatever we have. The UI will show the actual combined odds.
  if (legs.length === 0) return evaluateParlay([]);

  return evaluateParlay(legs);
}

/**
 * Main entry — builds and persists all parlay tiers for a date.
 */
export async function buildAndPersistParlays(
  dateStr: string,
  options?: { force?: boolean }
): Promise<{
  safest: ParlayCandidate | null;
  mediumRisk: ParlayCandidate | null;
  highRisk: ParlayCandidate | null;
  megaOdds: ParlayCandidate | null;
  odds3A: ParlayCandidate | null;
  odds3B: ParlayCandidate | null;
  odds5A: ParlayCandidate | null;
  odds5B: ParlayCandidate | null;
  /** v3.1 BTTS+Win value parlay — 1 BTTS+Win leg + 1 safe anchor leg.
   *  Null when no qualifying BTTS+Win leg exists for the day. */
  bttsWinValue: ParlayCandidate | null;
  skipped?: boolean;
}> {
  const force = options?.force === true;

  // ── Immutability guard ─────────────────────────────────────────────────────
  // Parlays are a derived product of predictions. Since predictions are now
  // immutable once written, parlays that reference them should also be frozen
  // — otherwise the displayed parlay composition silently shifts on the next
  // pipeline run, even though the underlying picks haven't changed. The
  // PickAudit table already captures an immutable snapshot for post-mortem
  // analysis; this guard ensures the live `Parlay` rows match what the user
  // saw at first-display time.
  //
  // Default (force=false): if any parlays already exist for this date, skip
  // the rebuild entirely. Force=true: delete-then-recreate (legacy behavior).
  if (!force) {
    const existingCount = await db.parlay.count({ where: { matchDate: dateStr } });
    if (existingCount > 0) {
      // Reload existing parlays from DB so the caller can confirm what's
      // persisted. We return null candidates because we can't fully rehydrate
      // ParlayCandidate (legsJson is the source of truth on the live row, and
      // the dashboard reads from /api/parlays anyway). The `skipped: true`
      // flag tells the caller nothing was rebuilt.
      return {
        safest: null,
        mediumRisk: null,
        highRisk: null,
        megaOdds: null,
        odds3A: null,
        odds3B: null,
        odds5A: null,
        odds5B: null,
        bttsWinValue: null,
        skipped: true,
      };
    }
  }

  // Load all predictions for date
  const matches = await db.match.findMany({
    where: { matchDate: dateStr },
    include: {
      predictions: true,
    },
  });

  const allLegs: ParlayLeg[] = [];
  // Track per-prediction source info for ML scoring (sourcesJson → source names
  // → SourceMLInfo lookup). We need this to compute weighted Platt-calibrated
  // probabilities per leg.
  const legSourceInfoMap = new Map<string, { sources: LegInput["sources"]; leagueId: string | null; market: string; disagreement: number | null; consensusSources: number; h2hJson: string | null }>();

  for (const m of matches) {
    for (const p of m.predictions) {
      // Skip bet_builder markets — they're already composites
      if (p.market === "bet_builder") continue;
      allLegs.push({
        predictionId: p.id,
        matchId: m.id,
        matchLabel: `${m.homeTeam} v ${m.awayTeam}`,
        market: p.market,
        selection: p.selection,
        odds: p.bookOdds ?? p.fairOdds,
        probability: p.probability,
        confidence: p.confidence,
        // ── B4: Correlation inputs ─────────────────────────────────────────
        leagueId: m.leagueId ?? null,
        kickoffUtc: m.kickoffUtc,
        // ── B3: For consensus requirement (stored on the prediction row) ────
        // We attach consensusSources via a side channel so the greedy builder
        // can filter on it. The ParlayLeg type doesn't include it, but
        // buildGreedyParlay accesses it via cast.
        ...({ consensusSources: p.consensusSources ?? 0 } as object),
      });

      // Parse sourcesJson to extract per-source probabilities for ML scoring.
      // sourcesJson format (from engine.ts): [{ sourceId: "cuid", source: "espn", pick: "1x2:1", weight: 0.42 }, ...]
      // The engine emits sourceId (cuid) when available; for engine-generated
      // composites (e.g. correct_score from goal model) it emits source: "engine"
      // with no sourceId — those legs get unscored source ML.
      const sources: LegInput["sources"] = [];
      try {
        const srcArr = JSON.parse(p.sourcesJson ?? "[]") as Array<{
          sourceId?: string;
          source?: string;
          pick?: string;
          weight?: number;
        }>;
        for (const s of srcArr) {
          // Resolve sourceId: prefer the explicit cuid, fall back to name lookup.
          const sourceId = s.sourceId ?? s.source;
          if (!sourceId) continue;
          sources.push({
            sourceId, // will be reconciled against SourceMLInfo map below
            weight: typeof s.weight === "number" ? s.weight : 0.5,
            brier30d: 0.25,
            clv30d: 0,
            calibrationA: 1,
            calibrationB: 0,
            // Engine's sources array doesn't carry per-source probabilities for
            // non-1X2 markets. Use the leg's overall probability as a fallback
            // so the ML calibrator still has a signal to work with.
            rawProb: p.probability,
          });
        }
      } catch { /* sourcesJson parse failure — leg will be unscored */ }

      legSourceInfoMap.set(p.id, {
        sources,
        leagueId: m.leagueId ?? null,
        market: p.market,
        disagreement: p.disagreement,
        consensusSources: p.consensusSources ?? 0,
        // ── B8: Past H2H JSON for ML reliability scoring ──────────────────
        // The Match row stores ESPN's headToHead summary as JSON. We pass it
        // through to the ML layer so computeH2HAgreement can compute a
        // market-aware agreement score for this leg's selection.
        h2hJson: (m as { h2hJson?: string | null }).h2hJson ?? null,
      });
    }
  }

  if (allLegs.length === 0) {
    return {
      safest: null, mediumRisk: null, highRisk: null, megaOdds: null,
      odds3A: null, odds3B: null, odds5A: null, odds5B: null,
      bttsWinValue: null,
    };
  }

  // ── ML scoring pass ─────────────────────────────────────────────────────
  // 1. Load all sources from DB (one query) so we can look up weight, brier,
  //    clv, and Platt params per source name.
  // 2. Load all parlay-tier stats (one query) so each tier's Bayesian prior
  //    is available.
  // 3. Load all market-league CLV rows (one query).
  // 4. For each leg, compute its ML score using its tier's historical win
  //    rate. (Since a leg could appear in any tier, we compute the score
  //    against a "neutral" tier — the safest tier's stats — and let the
  //    per-tier builders re-rank as needed.)
  const sourceMLMap = await loadSourceMLInfo();
  const tierStatsMap = await loadAllParlayTierStats();
  const marketClvMap = await loadMarketLeagueClvMap();

  // ── NEW (gap B1): Load per-source isotonic regression fits ────────────────
  // Passed into computeLegMLScore so per-source probabilities are calibrated
  // with isotonic when available (n ≥ 30), falling back to Platt.
  const isotonicFitsMap = await loadIsotonicFits();
  // ── A6: Load per-(source, market) Platt + isotonic calibration ─────────────
  // When a (sourceId, market) row exists with sampleCount ≥ 10, the parlay-ML
  // per-leg scoring uses the market-specific Platt curve instead of the
  // 1X2-trained fallback. Cold start (no rows) → falls back to per-source 1X2
  // (legacy behavior) — no regression.
  const marketCalibrationMap = await loadSourceMarketCalibrations();
  const marketIsotonicFitsMap = await loadSourceMarketIsotonicFits();
  // ── NEW (gap B8): Warm up the auto-tuned ML weight cache ──────────────────
  // Triggers a DB read of ModelState.ml_weights_v1 the first time. Subsequent
  // calls return the cached vector. The backtest harness invalidates the
  // cache after each tuning pass via persistMLWeights().
  await getMLWeights();
  // ── NEW (gap B6 ext): Load 7-day rolling ROI for Kelly throttle ───────────
  // When recent ROI is negative, parlay Kelly stakes are multiplied down to
  // protect capital while the model recalibrates. Independent of per-tier
  // Bayesian shrinkage (which tracks lifetime stats).
  const recentRoi = await loadRecentRoi(7);
  let roiThrottleMultiplier = 1.0;
  if (recentRoi.samples >= 3) {
    if (recentRoi.avgRoi <= ENGINE_CONFIG.ROI_7D_HALT_PCT) {
      roiThrottleMultiplier = ENGINE_CONFIG.ROI_7D_HALTED_FACTOR;
    } else if (recentRoi.avgRoi <= ENGINE_CONFIG.ROI_7D_DEGRADE_PCT) {
      roiThrottleMultiplier = ENGINE_CONFIG.ROI_7D_DEGRADED_FACTOR;
    }
  }

  // Enrich the leg source info with real source weights/Brier/CLV/Platt.
  for (const [, info] of legSourceInfoMap.entries()) {
    for (const s of info.sources) {
      const srcInfo = sourceMLMap.get(s.sourceId);
      if (srcInfo) {
        s.sourceId = srcInfo.sourceId;
        s.weight = srcInfo.weight;
        s.brier30d = srcInfo.brier30d;
        s.clv30d = srcInfo.clv30d;
        s.calibrationA = srcInfo.calibrationA;
        s.calibrationB = srcInfo.calibrationB;
      }
    }
  }

  // Compute ML scores for every leg, using the "safest" tier's stats as the
  // reference (it has the most samples in practice). Per-tier re-ranking is
  // done inside the builders via the legMLMap.
  const safestStats = tierStatsMap.get("safest") ?? {
    tier: "safest", totalParlays: 0, wonParlays: 0, totalLegs: 0, wonLegs: 0,
    rollingWinRate: 0, lifetimeWinRate: 0, sampleCount: 0,
  };
  const tierWinRate = safestStats.sampleCount > 0
    ? (safestStats.rollingWinRate > 0 ? safestStats.rollingWinRate : safestStats.lifetimeWinRate)
    : 0.5;
  const tierSampleCount = safestStats.sampleCount;

  const legMLMap = new Map<string, LegMLScore>();
  for (const leg of allLegs) {
    const info = legSourceInfoMap.get(leg.predictionId);
    if (!info) continue;
    const marketClv = info.leagueId
      ? (marketClvMap.get(`${info.market}|${info.leagueId}`) ?? null)
      : null;
    const legInput: LegInput = {
      predictionId: leg.predictionId,
      matchId: leg.matchId,
      matchLabel: leg.matchLabel,
      market: leg.market,
      selection: leg.selection,
      odds: leg.odds,
      probability: leg.probability,
      confidence: leg.confidence,
      consensusSources: info.consensusSources,
      disagreement: info.disagreement,
      sources: info.sources,
      leagueId: info.leagueId,
      marketLeagueClv: marketClv,
      // ── B8: Past H2H JSON for ML reliability scoring ──────────────────
      h2hJson: info.h2hJson,
      // ── A6: Per-(source, market) calibration maps ───────────────────────
      marketCalibrationMap,
      marketIsotonicFits: marketIsotonicFitsMap,
    };
    const mlScore = computeLegMLScore(legInput, tierWinRate, tierSampleCount, isotonicFitsMap);
    legMLMap.set(leg.predictionId, mlScore);
  }

  // ── No-overlap rule: each match appears in at most ONE parlay tier ─────────
  // Build order matters: safest goes first (strictest requirements, needs the
  // best high-prob legs), then medium, then high, then mega. Each tier claims
  // its matchIds and the next tier only sees the remaining pool.
  // If a tier would starve (empty) because all its eligible matches are already
  // claimed, that's fine — we'd rather have an empty tier than a duplicate leg.
  //
  // ── ML-driven leg selection (B7) ─────────────────────────────────────────
  // Each tier now uses `buildGreedyParlayML` / `buildTargetOddsParlayML` which
  // rank legs by their ML reliability score (calibrated prob + consensus +
  // low disagreement + market CLV + source Brier/CLV + tier history) instead
  // of the naive `prob × confidence` ranking. Min-reliability thresholds are
  // set per tier so the safest tier only uses A-grade legs (≥0.78), value
  // doubles use B+-grade (≥0.68), and the safe treble uses A-grade (≥0.72).
  //
  // ── v3 STRATEGY OVERHAUL (user request: "parlay record isn't looking ok") ──
  // The old 8-tier system (safest, medium_risk, high_risk, mega_odds, odds_3_a,
  // odds_3_b, odds_5_a, odds_5_b) had three structural problems:
  //
  //   1. NO-OVERLAP STARVATION: 8 parlays fighting over the same matches meant
  //      later tiers (odds_5_b especially) had to use leftover legs that
  //      already failed selection for safer tiers. Quality collapsed down the
  //      build order.
  //
  //   2. PROBABILITY OVERCONFIDENCE: even "0.82 prob" legs realize at ~70%.
  //      Two-leg parlays at 0.82×0.82 = 0.67 theoretical actually won ~50%.
  //      Three-leg parlays at 0.70³ = 0.34 theoretical actually won ~15%.
  //      Four+ leg parlays were essentially lottery tickets.
  //
  //   3. LOTTERY TIERS: mega_odds targeted 20/1+ combined odds by stacking
  //      longshots — mathematically NEGATIVE EV after overconfidence. The user
  //      explicitly said "we still safe with our capital", which means lottery
  //      tiers must go.
  //
  // The new v3 system builds AT MOST 3 quality parlays:
  //   • safe_double   — 2 legs, ≥78% prob, ML ≥0.78, H2H ≥0.60, odds ≈ 2.0-2.8
  //   • value_double  — 2 legs, ≥65% prob, ML ≥0.68, H2H ≥0.50, odds ≈ 2.8-4.0
  //   • safe_treble   — 3 legs, ≥72% prob, ML ≥0.72, H2H ≥0.55, odds ≈ 3.5-5.5
  //
  // CONTROLLED OVERLAP: A+ grade matches (ML reliability ≥0.85) can appear in
  // up to 2 parlays. This lets us build multiple quality parlays on good days
  // without forcing low-quality legs. Matches with ML <0.85 still follow the
  // strict no-overlap rule (appear in at most 1 parlay).
  //
  // PROBABILITY HAIRCUT: every leg's adjustedProb is multiplied by 0.92 before
  // going into the parlay combined-probability product. This bakes in an 8%
  // overconfidence discount — so a leg stated at 0.80 prob contributes 0.736
  // to the parlay math. Combined with the ML reliability blend (which already
  // discounts by 30% via the 0.7/0.3 weighted average), the effective discount
  // on overconfident probabilities is ~15-20% — closer to realized win rates.
  //
  // When the daily pool doesn't support a quality parlay at a given tier, we
  // build NOTHING for that tier. Better to show "no safe double today" than to
  // force a bad parlay that erodes capital.
  const usedMatchIds = new Set<string>();
  /** Tracks how many parlays each match has appeared in. A+ grade matches
   *  (ML ≥0.85) are allowed up to 2 appearances; all others cap at 1. */
  const matchAppearanceCount = new Map<string, number>();
  const MAX_APPEARANCES_ELITE = 2;
  const MAX_APPEARANCES_NORMAL = 1;
  const ELITE_ML_THRESHOLD = 0.85;
  /** Get the max allowed appearances for a match based on its top-leg ML. */
  const maxAppearancesFor = (matchId: string): number => {
    // Look up any leg from this match and check its ML reliability
    for (const leg of allLegs) {
      if (leg.matchId !== matchId) continue;
      const ml = legMLMap.get(leg.predictionId);
      if (ml && ml.reliability >= ELITE_ML_THRESHOLD) return MAX_APPEARANCES_ELITE;
      // Even one non-elite leg disqualifies the match from elite status —
      // we want BOTH legs of a double to be elite-grade for overlap.
    }
    return MAX_APPEARANCES_NORMAL;
  };
  /** Returns true if a match can still be added to another parlay. */
  const canUseMatch = (matchId: string): boolean => {
    const used = matchAppearanceCount.get(matchId) ?? 0;
    return used < maxAppearancesFor(matchId);
  };
  /** Mark a match as used in a parlay (increments appearance counter). */
  const markMatchUsed = (matchId: string): void => {
    matchAppearanceCount.set(matchId, (matchAppearanceCount.get(matchId) ?? 0) + 1);
    usedMatchIds.add(matchId);
  };

  // ── B9: Per-tier H2H safety gates ──────────────────────────────────────
  // Each tier has a HARD minimum H2H agreement score. Legs whose H2H data
  // actively contradicts the pick (score below threshold) are EXCLUDED from
  // that tier — they can still appear in looser tiers, but never in the
  // strictest tier for that risk band.
  //
  // H2H agreement score interpretation (see computeH2HAgreement in
  // src/lib/prediction/h2h.ts):
  //   ~0.85+  H2H strongly endorses the pick
  //   ~0.65   H2H mildly endorses
  //   ~0.50   H2H is neutral / mixed
  //   ~0.40   H2H slightly contradicts
  //   <0.35   H2H actively contradicts the pick
  //
  // v3 thresholds (tighter than v2):
  //   safe_double  ≥ 0.60 (H2H must clearly endorse — never pick against history)
  //   value_double ≥ 0.50 (H2H must not contradict)
  //   safe_treble  ≥ 0.55 (H2H must mildly endorse — treble variance demands it)

  // ── Pool-quality gate (gap A5) ──────────────────────────────────────────
  // Before building ANY parlay, assess the daily pool's overall quality. On
  // thin/weak slates (e.g. 4 matches where the best legs are 0.72-prob /
  // 0.70-reliability), the tier builders would otherwise force a 2-leg parlay
  // using leftover legs that already failed selection for safer tiers —
  // negative EV after the 0.92 haircut + correlation haircut.
  //
  // Pool-quality metrics:
  //   - poolDepth = count of legs with reliability ≥ 0.70 AND prob ≥ 0.65
  //     (the "investible" legs that pass safe_double's relaxed bar)
  //   - poolQuality = mean reliability across investible legs
  //
  // Skip ALL tier builds when poolQuality < 0.65 OR poolDepth < 4. Persist
  // an empty parlay set with a `skippedReason` so the UI can surface
  // "No quality parlays today — slate too thin" instead of an empty grid.
  const investibleLegs = allLegs.filter((l) => {
    const ml = legMLMap.get(l.predictionId);
    return ml && l.probability >= 0.65 && ml.reliability >= 0.70;
  });
  const poolDepth = investibleLegs.length;
  const poolQuality = poolDepth > 0
    ? investibleLegs.reduce((s, l) => s + (legMLMap.get(l.predictionId)?.reliability ?? 0), 0) / poolDepth
    : 0;
  const POOL_QUALITY_MIN = 0.65;
  const POOL_DEPTH_MIN = 4;
  const poolSkipped = poolQuality < POOL_QUALITY_MIN || poolDepth < POOL_DEPTH_MIN;
  if (poolSkipped) {
    console.warn(
      `[parlays] pool-quality gate: skipping all tiers (depth=${poolDepth}, quality=${poolQuality.toFixed(3)}) — slate too thin`
    );
  }

  // ── TIER 1: safe_double ────────────────────────────────────────────────
  // The capital-preservation tier. 2 legs, each ≥78% prob with ML ≥0.78 and
  // H2H ≥0.60. Combined theoretical prob ≥0.60; with the 0.92 haircut applied
  // in evaluateParlayWithML_v3, realized target is ~50% (still positive EV at
  // 2.0-2.8 combined odds).
  let safest = poolSkipped ? emptyCandidate() : buildGreedyParlayML(
    allLegs.filter((l) => canUseMatch(l.matchId)),
    legMLMap,
    {
      maxLegs: 2,
      minLegProb: 0.78,
      minCombinedProb: 0.50,
      minConsensus: ENGINE_CONFIG.SAFEST_MIN_LEG_SOURCES,
      minReliability: 0.78,
      minH2HAgreement: 0.60,
    },
    // A4: per-tier adaptive haircut — look up under new + legacy tier name
    // so historical samples carry over from the v2 system.
    tierStatsMap.get("safe_double") ?? tierStatsMap.get("safest") ?? null
  );
  for (const leg of safest.legs) markMatchUsed(leg.matchId);

  // ── TIER 2: value_double ───────────────────────────────────────────────
  // Higher-odds tier — same 2-leg structure but with looser criteria. Targets
  // combined odds ~2.8-4.0 (the "high odds" the user wants). Each leg ≥65%
  // prob with ML ≥0.68 and H2H ≥0.50. Theoretical combined prob ≥0.42;
  // after the 0.92 haircut, realized target is ~35% — still positive EV at
  // 3.0+ odds (3.0 × 0.35 = 1.05 — breakeven; we rely on the ML selection
  // to push realized prob above 35%).
  let mediumRisk = poolSkipped ? emptyCandidate() : buildTargetOddsParlayML(
    allLegs.filter((l) => canUseMatch(l.matchId)),
    legMLMap,
    { targetOdds: 3.2, tolerance: 0.30, minLegProb: 0.65, maxLegs: 2, minLegs: 2, minReliability: 0.68, minH2HAgreement: 0.50 },
    new Set<string>(), // allow overlap with safe_double's matches if elite
    tierStatsMap.get("value_double") ?? tierStatsMap.get("odds_3_a") ?? null
  );
  for (const leg of mediumRisk.legs) markMatchUsed(leg.matchId);

  // ── TIER 3: safe_treble ────────────────────────────────────────────────
  // 3-leg parlay for higher payout. Each leg ≥72% prob with ML ≥0.72 and H2H
  // ≥0.55. Theoretical combined prob ≥0.37; after haircut, realized target
  // ~30%. At combined odds ~4.5, EV = 4.5 × 0.30 = 1.35 — positive EV.
  // This is the highest-variance tier we build; trebles are the practical
  // upper bound for "high odds + capital safe" — anything bigger has too
  // much variance for the bankroll.
  let highRisk = poolSkipped ? emptyCandidate() : buildGreedyParlayML(
    allLegs.filter((l) => canUseMatch(l.matchId)),
    legMLMap,
    {
      maxLegs: 3,
      minLegProb: 0.72,
      minCombinedProb: 0.30,
      minConsensus: 2,
      minReliability: 0.72,
      minH2HAgreement: 0.55,
    },
    tierStatsMap.get("safe_treble") ?? tierStatsMap.get("medium_risk") ?? null
  );
  for (const leg of highRisk.legs) markMatchUsed(leg.matchId);

  // ── TIER 4 (v3.1): btts_win_value ───────────────────────────────────────
  // User request: "valueable btts+win to the parlays too with a high chance
  // of winning". This is a MIXED 2-leg parlay: 1 BTTS+Win leg (high-odds
  // value, prob ≥0.25, odds ≥3.0) + 1 safe anchor leg (1X2/DC/DNB, prob ≥0.70,
  // ML ≥0.75). Target combined odds ~4-9, target combined prob ~0.20+.
  //
  // The BTTS+Win leg delivers the high odds the user wants; the safe anchor
  // leg boosts win probability from ~8% (pure BTTS+Win double) to ~20-25%
  // (mixed). This is the only v3.1 tier that uses win_btts market legs —
  // every other tier EXCLUDES win_btts (see EXCLUDED set in builders above).
  //
  // Build order: AFTER safe_treble so the safe anchor legs have already been
  // claimed by safer tiers if they were A-grade. We can still find a safe
  // anchor in the remaining pool because we only need 1 (and the daily slate
  // typically has 8-15 matches). If no qualifying BTTS+Win leg exists, this
  // tier is empty by design — better no BTTS+Win parlay than a forced one.
  let bttsWinValue = poolSkipped ? emptyCandidate() : buildBttsWinValueParlay(
    allLegs.filter((l) => canUseMatch(l.matchId)),
    legMLMap,
    usedMatchIds,
    tierStatsMap.get("btts_win_value") ?? null
  );
  for (const leg of bttsWinValue.legs) markMatchUsed(leg.matchId);

  // ── RETIRED TIERS (kept as empty placeholders for return-value compat) ──
  // mega_odds, odds_3_a/b, odds_5_a/b are no longer built. They were
  // negative-EV lottery tiers per the user's review of historical performance.
  // We return empty ParlayCandidates so the downstream persistence + audit
  // code (which iterates the 8-tier array) doesn't need restructuring.
  const RETIRED = evaluateParlay([]);
  let megaOdds = RETIRED;
  let odds3A = RETIRED;
  let odds3B = RETIRED;
  let odds5A = RETIRED;
  let odds5B = RETIRED;

  // ── v3 RULE #1 (USER MANDATE): NEVER repeat the same match across parlays
  // UNLESS the match is A+ grade (ML ≥0.85). The build order above
  // (safe_double → value_double → safe_treble → btts_win_value) already
  // pre-filters `allLegs` to exclude matches that have hit their appearance
  // cap. But we add a HARD defensive verification here that scans all 4 final
  // parlays and removes any OVER-CAP duplicate matchIds from LOWER-priority
  // parlays.
  //
  // Priority = build order: safe_double > value_double > safe_treble > btts_win_value.
  // If safe_double used match X (count=1) and value_double also wants match X
  // and X is elite-grade (max 2), value_double can have it. If X is not
  // elite, value_double's leg on X is dropped and the parlay is re-evaluated.
  const parlayPriority = [
    { key: "safe_double", candidate: safest },
    { key: "value_double", candidate: mediumRisk },
    { key: "safe_treble", candidate: highRisk },
    { key: "btts_win_value", candidate: bttsWinValue },
    // Retired tiers are not in the dedup pass — they're empty by construction.
  ] as const;

  const claimedMatchIds = new Map<string, number>(); // matchId → appearances so far
  // We mutate via reassignment using a mutable copy of the results object.
  const results: Record<string, ParlayCandidate | null> = {
    safest,
    mediumRisk,
    highRisk,
    megaOdds,
    odds3A,
    odds3B,
    odds5A,
    odds5B,
    bttsWinValue,
  };

  for (const { key, candidate } of parlayPriority) {
    if (!candidate || candidate.legs.length === 0) continue;

    // Walk the legs in order; keep only legs whose matchId hasn't hit its
    // appearance cap. Elite matches (ML ≥0.85) cap at 2; others cap at 1.
    const survivingLegs: ParlayLeg[] = [];
    const survivingML: LegMLScore[] = [];
    let dropped = 0;
    for (let i = 0; i < candidate.legs.length; i++) {
      const leg = candidate.legs[i];
      const used = claimedMatchIds.get(leg.matchId) ?? 0;
      const cap = maxAppearancesFor(leg.matchId);
      if (used >= cap) {
        dropped++;
        continue;
      }
      survivingLegs.push(leg);
      if (candidate.legMLScores && candidate.legMLScores[i]) {
        survivingML.push(candidate.legMLScores[i]);
      }
      claimedMatchIds.set(leg.matchId, used + 1);
    }

    if (dropped > 0) {
      // Some legs were dropped — re-evaluate the parlay with the surviving legs
      let reeval: ParlayCandidate;
      if (survivingLegs.length === 0) {
        reeval = evaluateParlay([]);
      } else if (survivingML.length === survivingLegs.length) {
        // A4: pass the tier's stats so the dedup re-eval uses the same
        // adaptive haircut as the original build. `key` is the v3 tier name
        // (e.g. "safe_double"). Look up legacy name as a fallback so tiers
        // with only historical samples under the legacy name still get the
        // adaptive haircut once they mature.
        const tierKey = key as string;
        const legacyKey = tierKey === "safe_double" ? "safest"
          : tierKey === "value_double" ? "odds_3_a"
          : tierKey === "safe_treble" ? "medium_risk"
          : undefined;
        const tierStatsForReeval = tierStatsMap.get(tierKey) ?? (legacyKey ? tierStatsMap.get(legacyKey) : undefined) ?? null;
        reeval = evaluateParlayWithML(survivingLegs, survivingML, tierStatsForReeval);
      } else {
        reeval = evaluateParlay(survivingLegs);
      }
      // Preserve the dropped-count for audit (log only — don't persist)
      console.warn(
        `[parlays] v3 dedup: tier=${key} dropped ${dropped} over-cap leg(s); ` +
        `legs ${candidate.legs.length}→${survivingLegs.length}`
      );
      results[key] = reeval;
    }
  }

  // Re-bind the (possibly modified) candidates so the persistence code below
  // uses the deduped versions. We reassign the original `let` bindings so all
  // downstream code (Kelly stake computation, DB persistence, return value)
  // automatically picks up the deduped state. The non-null assertions are safe
  // because the dedup loop above never replaces a non-null candidate with null
  // — it only replaces with a re-evaluated ParlayCandidate (possibly empty, but
  // never null).
  safest = results.safest ?? safest;
  mediumRisk = results.mediumRisk ?? mediumRisk;
  highRisk = results.highRisk ?? highRisk;
  bttsWinValue = results.bttsWinValue ?? bttsWinValue;
  // Retired tiers stay as empty RETIRED placeholders — no reassignment needed.
  megaOdds = RETIRED;
  odds3A = RETIRED;
  odds3B = RETIRED;
  odds5A = RETIRED;
  odds5B = RETIRED;

  // Clear existing parlays for this date (covers old "daily_best"/"safe"/"value" types too)
  await db.parlay.deleteMany({ where: { matchDate: dateStr } });

  // ── Helper: compute Kelly stake for a parlay using Bayesian-adjusted prob ──
  // For each tier, blend the ML-combined probability with the tier's historical
  // observed win rate. Cold start (0 samples) → use the math unchanged. Mature
  // tier (30+ samples) → ~75% weight on observed reality. The Kelly stake is
  // then computed against this Bayesian posterior instead of the raw combined
  // probability, so stakes shrink for tiers that systematically underperform
  // their theoretical probability and grow for tiers that outperform.
  //
  // v3 note: we look up tier stats under BOTH the new tier name (e.g.
  // "safe_double") AND the legacy name (e.g. "safest") so historical samples
  // from the v2 system carry over to the v3 system. This preserves the
  // Bayesian self-learning loop across the strategy overhaul.
  const computeBayesianKelly = (
    cand: ParlayCandidate,
    tier: string,
    legacyTier?: string
  ): { kelly: KellyResult; adjustedProb: number; sampleCount: number } => {
    if (cand.legs.length === 0) {
      return {
        kelly: { fullKelly: 0, fractionalKelly: 0, recommendedStake: 0, edge: 0, isPositive: false },
        adjustedProb: 0,
        sampleCount: 0,
      };
    }
    // Try the new tier name first, then fall back to legacy name for samples.
    const stats = tierStatsMap.get(tier) ?? (legacyTier ? tierStatsMap.get(legacyTier) : undefined);
    const observedWinRate = stats && stats.sampleCount > 0
      ? (stats.rollingWinRate > 0 ? stats.rollingWinRate : stats.lifetimeWinRate)
      : 0;
    const observedCount = stats?.sampleCount ?? 0;
    const adjustedProb = bayesianCombinedProb(
      cand.combinedProbability,
      observedWinRate,
      observedCount
    );
    const kelly = kellyParlayStake(adjustedProb, cand.combinedOdds, cand.legs.length);
    return { kelly, adjustedProb, sampleCount: observedCount };
  };

  // v3: persist under the NEW tier names. Legacy tier name is passed as a
  // fallback so historical Bayesian samples carry over.
  const safeBK = computeBayesianKelly(safest, "safe_double", "safest");
  const mediumBK = computeBayesianKelly(mediumRisk, "value_double", "odds_3_a");
  const highBK = computeBayesianKelly(highRisk, "safe_treble", "medium_risk");
  // v3.1 BTTS+Win value parlay. No legacy tier name — this is a new market
  // combination. Cold-start (0 samples) → uses the math probability unchanged.
  // After ~10-20 settled samples the Bayesian prior will start shaping stakes
  // based on the actual realized win rate of this mixed-tier strategy.
  const bttsWinBK = computeBayesianKelly(bttsWinValue, "btts_win_value");
  // Retired tiers — not persisted, but kept for return-value shape compatibility.
  const megaBK = computeBayesianKelly(megaOdds, "mega_odds");
  const odds3ABK = computeBayesianKelly(odds3A, "odds_3_a");
  const odds3BBK = computeBayesianKelly(odds3B, "odds_3_b");
  const odds5ABK = computeBayesianKelly(odds5A, "odds_5_a");
  const odds5BBK = computeBayesianKelly(odds5B, "odds_5_b");

  const tiers: Array<{
    type: string;
    cand: ParlayCandidate;
    k: KellyResult;
    adjustedProb: number;
    sampleCount: number;
  }> = [
    // v3 active tiers
    { type: "safe_double", cand: safest, k: safeBK.kelly, adjustedProb: safeBK.adjustedProb, sampleCount: safeBK.sampleCount },
    { type: "value_double", cand: mediumRisk, k: mediumBK.kelly, adjustedProb: mediumBK.adjustedProb, sampleCount: mediumBK.sampleCount },
    { type: "safe_treble", cand: highRisk, k: highBK.kelly, adjustedProb: highBK.adjustedProb, sampleCount: highBK.sampleCount },
    // v3.1 BTTS+Win value parlay (mixed: 1 BTTS+Win + 1 safe anchor)
    { type: "btts_win_value", cand: bttsWinValue, k: bttsWinBK.kelly, adjustedProb: bttsWinBK.adjustedProb, sampleCount: bttsWinBK.sampleCount },
    // Retired tiers — empty by construction; the persistence loop skips
    // tiers with 0 legs, so these never write a row to the DB. Kept in the
    // array for return-value shape compatibility with the function signature.
    { type: "mega_odds", cand: megaOdds, k: megaBK.kelly, adjustedProb: megaBK.adjustedProb, sampleCount: megaBK.sampleCount },
    { type: "odds_3_a", cand: odds3A, k: odds3ABK.kelly, adjustedProb: odds3ABK.adjustedProb, sampleCount: odds3ABK.sampleCount },
    { type: "odds_3_b", cand: odds3B, k: odds3BBK.kelly, adjustedProb: odds3BBK.adjustedProb, sampleCount: odds3BBK.sampleCount },
    { type: "odds_5_a", cand: odds5A, k: odds5ABK.kelly, adjustedProb: odds5ABK.adjustedProb, sampleCount: odds5ABK.sampleCount },
    { type: "odds_5_b", cand: odds5B, k: odds5BBK.kelly, adjustedProb: odds5BBK.adjustedProb, sampleCount: odds5BBK.sampleCount },
  ];

  // ── Load current bankroll state — needed to compute monetary stake amounts
  // for the stake ledger. The bankroll state also drives the drawdown
  // multiplier that's applied to every Kelly stake before persistence.
  const bankrollState = await getBankrollState();
  const bankrollAtTime = bankrollState.bankroll;
  const drawdownStateStr = bankrollState.drawdownState;

  // ── B5 + B6: Compute combined risk state (drawdown + daily-loss + data-quality) ──
  // The bankroll state's drawdown decision is the B2 layer. We layer on:
  //   - B5: daily-loss circuit breaker (halts if today's losses exceed threshold)
  //   - B6: data-quality gate (zeroes stakes if scrapers failed or data is stale)
  // The combined multiplier is the PRODUCT of all three — most conservative wins.
  //
  // Parlays are STILL BUILT AND PERSISTED even when the data-quality gate fails
  // — the user can see what the model would have picked, but stakes are zeroed
  // so no real money is recommended on incomplete data.
  const drawdownDecision: DrawdownDecision = {
    state: bankrollState.drawdownState,
    stakeMultiplier: bankrollState.stakeMultiplier,
    reason: bankrollState.reason,
  };
  const combinedRisk: CombinedRiskState = await getCombinedRiskState(
    dateStr,
    drawdownDecision,
    bankrollAtTime
  );
  const effectiveStakeMultiplier = combinedRisk.stakeMultiplier;

  if (combinedRisk.state !== "normal") {
    console.warn(
      `[parlays] Risk gate active for ${dateStr}: state=${combinedRisk.state} ` +
      `multiplier=${effectiveStakeMultiplier.toFixed(2)} — ${combinedRisk.reason}`
    );
  }
  if (roiThrottleMultiplier < 1.0) {
    console.warn(
      `[parlays] 7d ROI throttle active for ${dateStr}: multiplier=${roiThrottleMultiplier.toFixed(2)} ` +
      `(avgRoi=${(recentRoi.avgRoi * 100).toFixed(1)}%, samples=${recentRoi.samples})`
    );
  }

  // Build the list of stake recommendations as we persist each parlay — we
  // batch-write them to the StakeLedger after the parlay loop completes.
  const stakeRecommendations: StakeRecommendation[] = [];

  for (const tier of tiers) {
    if (tier.cand.legs.length === 0) continue;
    // Build the ML components JSON for UI display + audit. Each leg's
    // reliability + component breakdown is included so the UI can show
    // exactly why this leg was selected.
    const mlComponentsJson = tier.cand.legMLScores
      ? JSON.stringify({
          parlayMLScore: tier.cand.mlScore ?? null,
          bayesianAdjustedProb: tier.adjustedProb,
          sampleCount: tier.sampleCount,
          legs: tier.cand.legs.map((leg, i) => ({
            predictionId: leg.predictionId,
            matchLabel: leg.matchLabel,
            market: leg.market,
            selection: leg.selection,
            reliability: tier.cand.legMLScores![i]?.reliability ?? null,
            calibratedProb: tier.cand.legMLScores![i]?.calibratedProb ?? null,
            adjustedProb: tier.cand.legMLScores![i]?.adjustedProb ?? null,
            components: tier.cand.legMLScores![i]?.components ?? null,
            // ── H2H visibility (user request): surface the H2H breakdown label
            // and sample size so the parlay card can render a visible H2H badge
            // per leg without re-parsing the Match row. Null when no H2H data.
            h2hLabel: tier.cand.legMLScores![i]?.h2hBreakdown?.label ?? null,
            h2hSampleSize: tier.cand.legMLScores![i]?.h2hBreakdown?.sampleSize ?? null,
          })),
        })
      : null;

    // ── Apply combined risk multiplier to the Kelly stake before persistence ──
    // The effective multiplier is the product of FOUR risk gates:
    //   - B2 drawdown breaker (rolling 7-day performance)
    //   - B5 daily-loss breaker (today's realized losses)
    //   - B6 data-quality gate (scraper success + match coverage + freshness)
    //   - NEW: 7-day rolling ROI throttle (short-term regime protection)
    // Most conservative wins — if any gate is halted, stake = 0.
    const rawStake = tier.k.recommendedStake;
    const adjustedStake = rawStake * effectiveStakeMultiplier * roiThrottleMultiplier;

    const created = await db.parlay.create({
      data: {
        matchDate: dateStr,
        type: tier.type,
        legsJson: JSON.stringify(tier.cand.legs),
        legsCount: tier.cand.legs.length,
        combinedProbability: tier.cand.combinedProbability,
        combinedOdds: tier.cand.combinedOdds,
        confidence: tier.cand.confidence,
        expectedValue: tier.cand.expectedValue,
        kellyFraction: tier.k.fullKelly,
        recommendedStake: adjustedStake,
        // ── ML fields ──────────────────────────────────────────────────────
        mlScore: tier.cand.mlScore ?? null,
        mlComponentsJson,
        mlAdjustedProbability: tier.adjustedProb,
        mlSampleCount: tier.sampleCount,
      },
    });

    // ── Write immutable audit record ────────────────────────────────────────
    // Captures the FULL decision context (legs, ML components, H2H, Kelly,
    // risk state) at the moment of recommendation. Survives parlay wipes.
    try {
      await writePickAudit({
        parlayId: created.id,
        matchDate: dateStr,
        tier: tier.type,
        cand: tier.cand,
        adjustedProb: tier.adjustedProb,
        sampleCount: tier.sampleCount,
        kellyFraction: tier.k.fullKelly,
        recommendedStake: adjustedStake,
        drawdownState: combinedRisk.state, // combined state, not just drawdown
        portfolioScale: null, // portfolio cap is applied per-pick, not per-parlay
      });
    } catch (err) {
      // Audit write failure is non-fatal — log and continue. The parlay row
      // is already persisted; the audit row is a post-hoc record only.
      console.error(`[audit] writePickAudit failed for tier=${tier.type}`, err);
    }

    // ── Queue stake recommendation for the ledger ───────────────────────────
    // Only record if the adjusted stake is positive (halted state → 0 stake
    // → no ledger row). The ledger row links back to the parlay + audit row
    // so the feedback loop can settle it after matches finish.
    if (adjustedStake > 0) {
      stakeRecommendations.push({
        parlayId: created.id,
        matchDate: dateStr,
        tier: tier.type,
        recommendedStake: adjustedStake,
        combinedOdds: tier.cand.combinedOdds,
        drawdownState: combinedRisk.state,
        portfolioScale: null,
      });
    }
  }

  // ── Batch-write stake recommendations to the StakeLedger ──────────────────
  // This creates one ledger row per parlay with positive Kelly stake. The
  // feedback loop will settle these rows after matches finish, computing
  // realized ROI and updating the bankroll snapshot.
  try {
    await recordStakeRecommendations(stakeRecommendations, bankrollAtTime);
  } catch (err) {
    console.error(`[audit] recordStakeRecommendations failed for ${dateStr}`, err);
  }

  return { safest, mediumRisk, highRisk, megaOdds, odds3A, odds3B, odds5A, odds5B, bttsWinValue };
}
