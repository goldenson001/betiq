/** Legacy diagnostic replay: uses current model weights and stored match context.
 * It is NOT a point-in-time historical test. Read-only; no ROI or CLV without verified historical prices.
 * See archive-benchmark.ts for strict date-ordered evaluation. */
import { db } from "@/lib/db";
import {
  buildPredictionsForMatch,
  parseMarketOdds,
  reconstituteRaw,
  reliabilityAdjustedWeight,
  type MatchContext,
} from "@/lib/prediction/engine";
import { gradeVote } from "../ai/ensemble-performance";
import { brierScore } from "./calibration";
import { kelly, kellyParlay } from "./kelly";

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
  flatRoi: number | null;
  /** Kelly-sized ROI on value bets */
  kellyRoi: number | null;
  /** Average CLV on top picks (null if no closing odds) */
  avgClv: number | null;
  /** Per-market breakdown */
  marketBreakdown: Record<string, { total: number; correct: number }>;
  /** Per-source contribution (1X2 only) */
  sourceBreakdown: Record<string, { total: number; correct: number }>;
}

export interface BacktestSummary {
  methodology: "diagnostic-replay-not-point-in-time";
  startDate: string;
  endDate: string;
  daysAnalyzed: number;
  totalMatches: number;
  totalPredictions: number;
  totalEvaluated: number;
  totalCorrect: number;
  aggregateWinRate: number;
  aggregateBrier: number;
  aggregateFlatRoi: number | null;
  aggregateKellyRoi: number | null;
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
  const aggregateFlatRoi = null, aggregateKellyRoi = null, aggregateClv = null;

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
    methodology: "diagnostic-replay-not-point-in-time",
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

  return summary;
}

/**
 * Backtest a single date: rebuild predictions, evaluate against actual results.
 */
async function backtestSingleDate(dateStr: string): Promise<BacktestDayResult> {
  const matches = await db.match.findMany({
    where: {
      matchDate: dateStr,
      resultProcessed: true,
      status: "finished",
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
      flatRoi: null,
      kellyRoi: null,
      avgClv: null,
      marketBreakdown: {},
      sourceBreakdown: {},
    };
  }

  let predictionsGenerated = 0;
  let predictionsEvaluated = 0;
  let correctCount = 0;
  const calibrationSamples: Array<{ pred: number; actual: number }> = [];
  const marketBreakdown: Record<string, { total: number; correct: number }> = {};
  const sourceBreakdown: Record<string, { total: number; correct: number }> = {};

  for (const match of matches) {
    const priorRaw = match.rawPredictions.filter(r => +r.createdAt < +match.kickoffUtc);
    if (!priorRaw.length) continue;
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
      rawPredictions: priorRaw.map((rp) => ({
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
      if (p.coverage === "stub") continue;
      const grade = gradeVote(p, match);
      if (grade === "ungraded" || grade === "void") continue;
      const correct = grade === "won";
      predictionsEvaluated++;
      calibrationSamples.push({ pred: p.probability, actual: correct ? 1 : 0 });

      const mkt = marketBreakdown[p.market] ?? { total: 0, correct: 0 };
      mkt.total++;
      if (correct) {
        correctCount++;
        mkt.correct++;
      }
      marketBreakdown[p.market] = mkt;

    }

    // Per-source breakdown on 1X2 (most universal)
    for (const rp of priorRaw) {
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
    flatRoi: null,
    kellyRoi: null,
    avgClv: null,
    marketBreakdown,
    sourceBreakdown,
  };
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
