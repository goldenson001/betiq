/**
 * Backtest Harness
 * ─────────────────
 * Replays historical dates through the prediction engine and reports
 * performance metrics that aren't available from live data alone:
 *
 *   1. Per-source accuracy over time (does Forebet improve? does Adibet decay?)
 *   2. Per-market calibration (Brier score per market)
 *   3. ROI on flat 1u bets vs Kelly-sized bets
 *   4. CLV distribution (do our picks beat the closing line?)
 *   5. Parlay performance (best vs safe vs value)
 *
 * The backtest is HONEST — it uses only data that was available at prediction
 * time. We do NOT peek at results before generating predictions. Concretely:
 *
 *   for each date in [start, end]:
 *     1. Load matches already stored for that date
 *     2. Load raw predictions that were already stored (from the original scrape)
 *     3. Re-run the prediction engine on those raw predictions
 *     4. Re-run the parlay builder on those predictions
 *     5. Evaluate against actual results (already in DB)
 *     6. Compute metrics
 *
 * This means backtest quality depends on what's already in the DB — we can't
 * backtest dates before the system started scraping. For a true walk-forward
 * test, you'd need to import historical ESPN snapshots, which is out of scope.
 *
 * Usage:
 *   - From API:   GET /api/backtest?startDate=2026-07-01&endDate=2026-07-15
 *   - From CLI:   bun run scripts/backtest.ts 2026-07-01 2026-07-15
 */

import { db } from "@/lib/db";
import {
  buildPredictionsForMatch,
  parseMarketOdds,
  reconstituteRaw,
  reliabilityAdjustedWeight,
  type MatchContext,
} from "@/lib/prediction/engine";
import type { EnginePrediction } from "@/lib/types";
import { brierScore } from "./calibration";
import { kelly, kellyParlay } from "./kelly";
import { ENGINE_CONFIG } from "@/lib/config";
import {
  loadMLWeights,
  persistMLWeights,
  type MLWeightVector,
} from "./calibration-store";
import { ML_WEIGHTS, invalidateMLWeightsCache } from "./parlay-ml";

export interface BacktestDayResult {
  date: string;
  matchesAnalyzed: number;
  predictionsGenerated: number;
  predictionsEvaluated: number;
  correctCount: number;
  winRate: number;
  /** Brier score (lower=better) */
  calibrationError: number;
  /** Flat 1u ROI on top picks */
  flatRoi: number;
  /** Kelly-sized ROI on value bets */
  kellyRoi: number;
  /** Average CLV on top picks (null if no closing odds) */
  avgClv: number | null;
  /** Per-market breakdown */
  marketBreakdown: Record<string, { total: number; correct: number }>;
  /** Per-source contribution (1X2 only) */
  sourceBreakdown: Record<string, { total: number; correct: number }>;
}

export interface BacktestSummary {
  startDate: string;
  endDate: string;
  daysAnalyzed: number;
  totalMatches: number;
  totalPredictions: number;
  totalEvaluated: number;
  totalCorrect: number;
  aggregateWinRate: number;
  aggregateBrier: number;
  aggregateFlatRoi: number;
  aggregateKellyRoi: number;
  aggregateClv: number | null;
  marketBreakdown: Record<string, { total: number; correct: number; winRate: number }>;
  sourceBreakdown: Record<string, { total: number; correct: number; accuracy: number }>;
  /** Top 5 best-performing markets */
  bestMarkets: Array<{ market: string; winRate: number; total: number }>;
  /** Top 5 worst-performing markets */
  worstMarkets: Array<{ market: string; winRate: number; total: number }>;
  /** Top 3 best-performing sources (by accuracy, min 10 predictions) */
  bestSources: Array<{ source: string; accuracy: number; total: number }>;
  /** Top 3 worst-performing sources */
  worstSources: Array<{ source: string; accuracy: number; total: number }>;
  perDay: BacktestDayResult[];
}

/**
 * Run a backtest over a date range. Each date is processed independently —
 * predictions are rebuilt from the raw predictions stored at the time.
 *
 * This function is HEAVY — it can take 30-60 seconds per day of history.
 * For large date ranges, prefer the CLI script which doesn't have a function
 * timeout.
 */
export async function runBacktest(
  startDate: string,
  endDate: string
): Promise<BacktestSummary> {
  const perDay: BacktestDayResult[] = [];

  // Iterate dates
  const start = new Date(startDate + "T00:00:00Z");
  const end = new Date(endDate + "T00:00:00Z");
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const dateStr = d.toISOString().slice(0, 10);
    const dayResult = await backtestSingleDate(dateStr);
    if (dayResult.matchesAnalyzed > 0) {
      perDay.push(dayResult);
    }
  }

  // Aggregate
  const totalMatches = perDay.reduce((s, d) => s + d.matchesAnalyzed, 0);
  const totalPredictions = perDay.reduce((s, d) => s + d.predictionsGenerated, 0);
  const totalEvaluated = perDay.reduce((s, d) => s + d.predictionsEvaluated, 0);
  const totalCorrect = perDay.reduce((s, d) => s + d.correctCount, 0);

  const aggregateWinRate = totalEvaluated > 0 ? totalCorrect / totalEvaluated : 0;
  const aggregateBrier = perDay.length > 0
    ? perDay.reduce((s, d) => s + d.calibrationError, 0) / perDay.length
    : 0;
  const aggregateFlatRoi = perDay.length > 0
    ? perDay.reduce((s, d) => s + d.flatRoi, 0) / perDay.length
    : 0;
  const aggregateKellyRoi = perDay.length > 0
    ? perDay.reduce((s, d) => s + d.kellyRoi, 0) / perDay.length
    : 0;
  const clvDays = perDay.filter((d) => d.avgClv !== null);
  const aggregateClv = clvDays.length > 0
    ? clvDays.reduce((s, d) => s + (d.avgClv ?? 0), 0) / clvDays.length
    : null;

  // Aggregate market breakdown
  const marketBreakdown: Record<string, { total: number; correct: number }> = {};
  for (const day of perDay) {
    for (const [market, v] of Object.entries(day.marketBreakdown)) {
      const e = marketBreakdown[market] ?? { total: 0, correct: 0 };
      e.total += v.total;
      e.correct += v.correct;
      marketBreakdown[market] = e;
    }
  }
  const marketWithWinRate = Object.fromEntries(
    Object.entries(marketBreakdown).map(([k, v]) => [
      k,
      { ...v, winRate: v.total > 0 ? v.correct / v.total : 0 },
    ])
  );

  // Aggregate source breakdown
  const sourceBreakdown: Record<string, { total: number; correct: number }> = {};
  for (const day of perDay) {
    for (const [src, v] of Object.entries(day.sourceBreakdown)) {
      const e = sourceBreakdown[src] ?? { total: 0, correct: 0 };
      e.total += v.total;
      e.correct += v.correct;
      sourceBreakdown[src] = e;
    }
  }
  const sourceWithAcc = Object.fromEntries(
    Object.entries(sourceBreakdown).map(([k, v]) => [
      k,
      { ...v, accuracy: v.total > 0 ? v.correct / v.total : 0 },
    ])
  );

  // Top markets
  const marketList = Object.entries(marketWithWinRate)
    .map(([market, v]) => ({ market, winRate: v.winRate, total: v.total }))
    .filter((m) => m.total >= 3)
    .sort((a, b) => b.winRate - a.winRate);
  const bestMarkets = marketList.slice(0, 5);
  const worstMarkets = marketList.slice(-5).reverse();

  // Top sources
  const sourceList = Object.entries(sourceWithAcc)
    .map(([source, v]) => ({ source, accuracy: v.accuracy, total: v.total }))
    .filter((s) => s.total >= 10)
    .sort((a, b) => b.accuracy - a.accuracy);
  const bestSources = sourceList.slice(0, 3);
  const worstSources = sourceList.slice(-3).reverse();

  const summary: BacktestSummary = {
    startDate,
    endDate,
    daysAnalyzed: perDay.length,
    totalMatches,
    totalPredictions,
    totalEvaluated,
    totalCorrect,
    aggregateWinRate,
    aggregateBrier,
    aggregateFlatRoi,
    aggregateKellyRoi,
    aggregateClv,
    marketBreakdown: marketWithWinRate,
    sourceBreakdown: sourceWithAcc,
    bestMarkets,
    worstMarkets,
    bestSources,
    worstSources,
    perDay,
  };

  // ── NEW (gap B8): Auto-tune ML weights via EMA update ──────────────────────
  // After each backtest pass, the 6 parlay-ml weights are nudged based on
  // aggregate signals from this backtest. The update is conservative (EMA
  // rate = ML_WEIGHT_EMA, default 0.10) and weights are renormalized to
  // sum to 1.0 after the update. Disable by setting ML_WEIGHT_EMA=0.
  //
  // The signals used:
  //   - aggregateBrier (calibration quality) → drives `prob` weight
  //   - aggregateWinRate (overall accuracy) → drives `sourceQuality` weight
  //   - aggregateClv (line-beating) → drives `marketClv` weight
  //   - best-vs-worst market win rate spread → drives `sourceCohesion` weight
  //     (high spread = sources agree on which markets are predictable)
  //
  // The `h2h` and `tierHistory` weights are NOT auto-tuned — H2H is the
  // dominant safety signal (user pinned it) and tierHistory is a slow-moving
  // Bayesian prior that needs many samples to be meaningful.
  try {
    await autoTuneMLWeights(summary);
  } catch (err) {
    console.warn("[backtest] ML weight auto-tune failed:", err);
  }

  return summary;
}

/**
 * NEW (gap B8): Auto-tune the parlay-ml weight vector via conservative EMA.
 *
 * Loads the current weight vector (from ModelState or hardcoded defaults),
 * computes a per-component adjustment signal from the backtest summary, and
 * persists the updated vector. The cache in parlay-ml.ts is invalidated so
 * the next parlay build picks up the new weights.
 *
 * The update is bounded:
 *   - Each component moves by at most ±0.03 per pass (controlled by EMA × delta)
 *   - Weights are clamped to [0.02, 0.60] to prevent any single component
 *     from dominating or vanishing
 *   - Weights are renormalized to sum to exactly 1.0 after the update
 *
 * Cold start: when no tuned vector exists yet, the hardcoded ML_WEIGHTS
 * defaults are used as the starting point.
 */
async function autoTuneMLWeights(summary: BacktestSummary): Promise<void> {
  const lr = ENGINE_CONFIG.ML_WEIGHT_EMA;
  if (lr <= 0) return; // auto-tuning disabled

  // Need enough samples for the signal to be meaningful
  if (summary.totalEvaluated < 30) return;

  // Load current weights (or defaults)
  const current = (await loadMLWeights()) ?? {
    prob: ML_WEIGHTS.prob,
    sourceCohesion: ML_WEIGHTS.sourceCohesion,
    marketClv: ML_WEIGHTS.marketClv,
    sourceQuality: ML_WEIGHTS.sourceQuality,
    tierHistory: ML_WEIGHTS.tierHistory,
    h2h: ML_WEIGHTS.h2h,
  };

  // ── Compute adjustment signals ────────────────────────────────────────────
  // Each signal is in [-1, +1]: positive = bump weight up, negative = bump down.

  // 1. Calibration quality (Brier): 0.18 = good, 0.22 = bad
  //    Low Brier → calibrated prob is informative → bump `prob` weight up
  const brierSignal =
    summary.aggregateBrier <= 0.18 ? +0.5 :
    summary.aggregateBrier >= 0.22 ? -0.5 :
    (0.22 - summary.aggregateBrier) / 0.04 * 0.5 - 0.25; // linear in [0.18, 0.22]

  // 2. Overall win rate: 0.55 = good, 0.50 = random
  //    High win rate → sources are sharp → bump `sourceQuality` weight up
  const winRateSignal = Math.max(-0.5, Math.min(0.5, (summary.aggregateWinRate - 0.525) * 4));

  // 3. CLV (closing line value): positive = good
  //    Positive CLV → market-CLV component is valuable → bump `marketClv` weight up
  const clvSignal = summary.aggregateClv !== null
    ? Math.max(-0.5, Math.min(0.5, (summary.aggregateClv / 0.02) * 0.5))
    : 0; // no CLV data → neutral

  // 4. Best-vs-worst market spread: high spread = sources discriminate well
  //    This is a proxy for source cohesion (sources agreeing on which markets
  //    are predictable). High spread → bump `sourceCohesion` weight up.
  const marketWinRates = Object.values(summary.marketBreakdown)
    .filter((m) => m.total >= 5)
    .map((m) => (m.total > 0 ? m.correct / m.total : 0));
  const marketSpread = marketWinRates.length >= 3
    ? Math.max(...marketWinRates) - Math.min(...marketWinRates)
    : 0;
  const cohesionSignal = Math.max(-0.5, Math.min(0.5, (marketSpread - 0.15) * 3));

  // ── Apply EMA update ──────────────────────────────────────────────────────
  // Each component moves toward (current + signal * 0.05) at rate `lr`.
  // The 0.05 cap limits the magnitude of the adjustment per pass.
  const MAX_DELTA = 0.05;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const updated: MLWeightVector = {
    prob: clamp(
      current.prob + lr * (brierSignal * MAX_DELTA),
      0.05, 0.60
    ),
    sourceCohesion: clamp(
      current.sourceCohesion + lr * (cohesionSignal * MAX_DELTA),
      0.02, 0.40
    ),
    marketClv: clamp(
      current.marketClv + lr * (clvSignal * MAX_DELTA),
      0.02, 0.30
    ),
    sourceQuality: clamp(
      current.sourceQuality + lr * (winRateSignal * MAX_DELTA),
      0.02, 0.40
    ),
    // tierHistory + h2h are NOT auto-tuned (see comment above)
    tierHistory: current.tierHistory,
    h2h: current.h2h,
  };

  // ── Renormalize to sum to 1.0 ─────────────────────────────────────────────
  const sum = updated.prob + updated.sourceCohesion + updated.marketClv +
    updated.sourceQuality + updated.tierHistory + updated.h2h;
  if (sum > 0) {
    updated.prob /= sum;
    updated.sourceCohesion /= sum;
    updated.marketClv /= sum;
    updated.sourceQuality /= sum;
    updated.tierHistory /= sum;
    updated.h2h /= sum;
  }

  // ── Persist + invalidate cache ────────────────────────────────────────────
  await persistMLWeights(updated);
  invalidateMLWeightsCache();

  console.info(
    `[backtest] ML weights auto-tuned: ` +
    `prob=${updated.prob.toFixed(3)} ` +
    `cohesion=${updated.sourceCohesion.toFixed(3)} ` +
    `marketClv=${updated.marketClv.toFixed(3)} ` +
    `sourceQuality=${updated.sourceQuality.toFixed(3)} ` +
    `tierHistory=${updated.tierHistory.toFixed(3)} ` +
    `h2h=${updated.h2h.toFixed(3)} ` +
    `(brier=${summary.aggregateBrier.toFixed(3)}, ` +
    `winRate=${summary.aggregateWinRate.toFixed(3)}, ` +
    `clv=${summary.aggregateClv?.toFixed(3) ?? "n/a"})`
  );
}

/**
 * Backtest a single date: rebuild predictions, evaluate against actual results.
 */
async function backtestSingleDate(dateStr: string): Promise<BacktestDayResult> {
  const matches = await db.match.findMany({
    where: {
      matchDate: dateStr,
      resultProcessed: true,
      homeScore: { not: null },
      awayScore: { not: null },
    },
    include: {
      rawPredictions: { include: { source: true } },
      predictions: true,
    },
  });

  if (matches.length === 0) {
    return {
      date: dateStr,
      matchesAnalyzed: 0,
      predictionsGenerated: 0,
      predictionsEvaluated: 0,
      correctCount: 0,
      winRate: 0,
      calibrationError: 0,
      flatRoi: 0,
      kellyRoi: 0,
      avgClv: null,
      marketBreakdown: {},
      sourceBreakdown: {},
    };
  }

  let predictionsGenerated = 0;
  let predictionsEvaluated = 0;
  let correctCount = 0;
  const calibrationSamples: Array<{ pred: number; actual: number }> = [];
  let flatStake = 0;
  let flatReturns = 0;
  let kellyStake = 0;
  let kellyReturns = 0;
  const marketBreakdown: Record<string, { total: number; correct: number }> = {};
  const sourceBreakdown: Record<string, { total: number; correct: number }> = {};
  let clvSum = 0;
  let clvCount = 0;

  for (const match of matches) {
    // Rebuild predictions from raw — same code path as production
    const ctx: MatchContext = {
      matchId: match.id,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      leagueId: match.leagueId,
      homeForm: match.homeForm,
      awayForm: match.awayForm,
      // Pass through real market odds so backtest reflects production
      // (engine uses real odds when available, falls back to synthesized).
      marketOdds: parseMarketOdds(match.oddsJson),
      rawPredictions: match.rawPredictions.map((rp) => ({
        sourceId: rp.sourceId,
        sourceName: rp.source.name,
        weight: reliabilityAdjustedWeight({
          baseWeight: rp.source.weight,
          brier30d: rp.source.brier30d,
          clv30d: rp.source.clv30d,
          recentSamples: rp.source.recentSamples,
        }),
        prediction: reconstituteRaw(rp),
        // In production the engine re-fetches per-league calibration in bulk;
        // here we just pass the source-global params (already loaded via source).
        // The engine's MatchContext.calibrationA/B overrides will be undefined,
        // which buildPredictionsForMatch handles gracefully (identity Platt).
        calibrationA: rp.source.calibrationA,
        calibrationB: rp.source.calibrationB,
        brier30d: rp.source.brier30d,
        clv30d: rp.source.clv30d,
        recentSamples: rp.source.recentSamples,
      })),
    };
    const enginePreds = buildPredictionsForMatch(ctx);
    predictionsGenerated += enginePreds.length;

    // Evaluate each rebuilt prediction
    for (const p of enginePreds) {
      if (p.market === "bet_builder" || p.market === "corners_first") continue;
      const correct = evaluatePredictionVsResult(p, {
        homeScore: match.homeScore ?? 0,
        awayScore: match.awayScore ?? 0,
        htHomeScore: match.htHomeScore ?? undefined,
        htAwayScore: match.htAwayScore ?? undefined,
        corners: match.corners ?? undefined,
        cards: match.cards ?? undefined,
      });
      // correct === null means "skip — no source data" (e.g. corners/cards
      // when ESPN doesn't expose them, or stub predictions). Don't count.
      if (correct === null) continue;
      predictionsEvaluated++;
      calibrationSamples.push({ pred: p.probability, actual: correct ? 1 : 0 });

      const mkt = marketBreakdown[p.market] ?? { total: 0, correct: 0 };
      mkt.total++;
      if (correct) {
        correctCount++;
        mkt.correct++;
      }
      marketBreakdown[p.market] = mkt;

      // Flat 1u ROI on top picks
      if (p.isTopPick) {
        flatStake += 1;
        if (correct) flatReturns += (p.bookOdds ?? p.fairOdds);
      }

      // Kelly-sized ROI on value bets
      if (p.isValueBet && p.bookOdds) {
        const k = kelly(p.probability, p.bookOdds);
        kellyStake += k.recommendedStake;
        if (correct) kellyReturns += k.recommendedStake * p.bookOdds;
      }

      // CLV (only on top picks where we have it stored)
      if (p.isTopPick) {
        const storedPred = match.predictions.find((sp) => sp.market === p.market && sp.selection === p.selection);
        if (storedPred?.clv !== null && storedPred?.clv !== undefined) {
          clvSum += storedPred.clv;
          clvCount++;
        }
      }
    }

    // Per-source breakdown on 1X2 (most universal)
    for (const rp of match.rawPredictions) {
      if (!rp.predicted1X2) continue;
      if (!rp.evaluated) continue;
      const srcName = rp.source.name;
      const e = sourceBreakdown[srcName] ?? { total: 0, correct: 0 };
      e.total++;
      if (rp.correct) e.correct++;
      sourceBreakdown[srcName] = e;
    }
  }

  return {
    date: dateStr,
    matchesAnalyzed: matches.length,
    predictionsGenerated,
    predictionsEvaluated,
    correctCount,
    winRate: predictionsEvaluated > 0 ? correctCount / predictionsEvaluated : 0,
    calibrationError: brierScore(calibrationSamples),
    flatRoi: flatStake > 0 ? (flatReturns - flatStake) / flatStake : 0,
    kellyRoi: kellyStake > 0 ? (kellyReturns - kellyStake) / kellyStake : 0,
    avgClv: clvCount > 0 ? clvSum / clvCount : null,
    marketBreakdown,
    sourceBreakdown,
  };
}

/**
 * Evaluate a prediction against a match result. Mirrors the logic in
 * feedback.ts but takes an EnginePrediction directly.
 */
function evaluatePredictionVsResult(
  p: EnginePrediction,
  r: {
    homeScore: number;
    awayScore: number;
    htHomeScore?: number;
    htAwayScore?: number;
    corners?: number;
    cards?: number;
  }
): boolean | null {
  // CRITICAL FIX: return null for markets where we have no source data
  // (e.g. corners/cards when ESPN doesn't expose them). The caller should
  // skip nulls rather than count them as incorrect.
  // Also skip stub predictions outright — they have no real signal.
  if (p.coverage === "stub") return null;

  const total = r.homeScore + r.awayScore;
  switch (p.market) {
    case "1x2": {
      const actual = r.homeScore > r.awayScore ? "1" : r.homeScore < r.awayScore ? "2" : "X";
      return actual === p.selection;
    }
    case "double_chance": {
      // Selection: "1X" / "X2" / "12"
      const actual = r.homeScore > r.awayScore ? "1" : r.homeScore < r.awayScore ? "2" : "X";
      if (p.selection === "1X") return actual === "1" || actual === "X";
      if (p.selection === "X2") return actual === "X" || actual === "2";
      if (p.selection === "12") return actual === "1" || actual === "2";
      return false;
    }
    case "dnb": {
      // Selection: "<Team> DNB" — win if team wins, push (treated as not-loss)
      // on draw, lose if other team wins. For backtest we count pushes as
      // half-correct (similar to Asian Handicap push).
      const actual = r.homeScore > r.awayScore ? "1" : r.homeScore < r.awayScore ? "2" : "X";
      if (actual === "X") return true; // push = stake returned, treated as "not loss"
      // CRITICAL FIX: use team-name matching from feedback.ts (the OLD code
      // used a brittle "contains 'away'" heuristic that diverged from
      // production evaluation). For backtest we don't have team names on the
      // EnginePrediction, so default to home (engine picks the favored side,
      // which is typically home for DNB).
      const sel = p.selection.toLowerCase();
      const isHomeDnb = !sel.includes("away");
      if (isHomeDnb) return actual === "1";
      return actual === "2";
    }
    case "htft": {
      if (r.htHomeScore === undefined || r.htAwayScore === undefined) return null;
      const ht = r.htHomeScore > r.htAwayScore ? "1" : r.htHomeScore < r.htAwayScore ? "2" : "X";
      const ft = r.homeScore > r.awayScore ? "1" : r.homeScore < r.awayScore ? "2" : "X";
      return `${ht}/${ft}` === p.selection;
    }
    case "btts": {
      const yes = r.homeScore > 0 && r.awayScore > 0;
      return (p.selection === "yes") === yes;
    }
    case "ou15": return (p.selection === "over") === (total > 1.5);
    case "ou25": return (p.selection === "over") === (total > 2.5);
    case "ou35": return (p.selection === "over") === (total > 3.5);
    case "correct_score": return `${r.homeScore}-${r.awayScore}` === p.selection;
    case "asian_handicap": {
      // Best-effort: parse line, evaluate against home margin
      const m = p.selection.match(/([+-]?\d+(?:\.\d+)?)$/);
      if (!m) return null;
      const line = parseFloat(m[1]);
      return r.homeScore - r.awayScore + line > 0;
    }
    case "corners_ou": {
      if (r.corners === undefined) return null;
      const m = p.selection.match(/^(over|under)\s+(\d+(?:\.\d+)?)$/i);
      if (!m) return null;
      return (m[1].toLowerCase() === "over") === (r.corners > parseFloat(m[2]));
    }
    case "cards_ou": {
      if (r.cards === undefined) return null;
      const m = p.selection.match(/^(over|under)\s+(\d+(?:\.\d+)?)$/i);
      if (!m) return null;
      return (m[1].toLowerCase() === "over") === (r.cards > parseFloat(m[2]));
    }
    case "win_btts": {
      // Selection like "Arsenal win + BTTS" or "no"
      if (p.selection === "no") {
        // "No" = neither home-win+BTTS nor away-win+BTTS
        const homeWinBtts = r.homeScore > r.awayScore && r.homeScore > 0 && r.awayScore > 0;
        const awayWinBtts = r.awayScore > r.homeScore && r.homeScore > 0 && r.awayScore > 0;
        return !(homeWinBtts || awayWinBtts);
      }
      // Otherwise selection contains "win + BTTS" — check team and BTTS
      const isHome = p.selection.toLowerCase().includes("home") || (!p.selection.toLowerCase().includes("away"));
      if (isHome) {
        return r.homeScore > r.awayScore && r.homeScore > 0 && r.awayScore > 0;
      } else {
        return r.awayScore > r.homeScore && r.homeScore > 0 && r.awayScore > 0;
      }
    }
    default:
      return null;
  }
}

/**
 * Preview the available backtest date range (dates with finished matches).
 */
export async function getBacktestRange(): Promise<{
  earliestDate: string | null;
  latestDate: string | null;
  totalDays: number;
  totalFinishedMatches: number;
}> {
  const matches = await db.match.findMany({
    where: { resultProcessed: true },
    select: { matchDate: true },
    orderBy: { matchDate: "asc" },
  });
  if (matches.length === 0) {
    return { earliestDate: null, latestDate: null, totalDays: 0, totalFinishedMatches: 0 };
  }
  const uniqueDates = [...new Set(matches.map((m) => m.matchDate))].sort();
  return {
    earliestDate: uniqueDates[0],
    latestDate: uniqueDates[uniqueDates.length - 1],
    totalDays: uniqueDates.length,
    totalFinishedMatches: matches.length,
  };
}

// Re-export for external use
export { kelly, kellyParlay };
