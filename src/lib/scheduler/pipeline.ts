/**
 * Daily pipeline — orchestrates the full morning run:
 *   1. Run feedback loop for yesterday's (and earlier) unprocessed matches
 *   2. Scrape today's predictions from all sources
 *   3. Generate compound predictions for all today's matches
 *   4. Build parlays (best, safe, value)
 *   5. Log completion
 *
 * Idempotent: safe to call multiple times per day.
 */

import { db } from "@/lib/db";
import { runAllScrapers } from "@/lib/scrapers/orchestrator";
import { generatePredictionsForDate } from "@/lib/prediction/engine";
import { buildAndPersistParlays } from "@/lib/confidence/engine";
import { runFeedbackLoopForUnprocessedDates } from "@/lib/learning/feedback";
import { applyProfitDrivenWeightAdjustment } from "@/lib/learning/profit-ml";
import { autoPlaceTopBetsForDate } from "@/lib/audit/paper-trading";
import { enrichMatchContext } from "@/lib/scheduler/enrich";
import { brusselsDateString } from "@/lib/time/brussels";

export interface PipelineResult {
  date: string;
  feedback: { datesProcessed: string[] };
  profitMl?: { sourcesAdjusted: number; avgWeightDelta: number };
  scrape: { matchesStored: number; predictionsStored: number };
  enrichment: {
    matchesProcessed: number;
    injuriesFetched: number;
    weatherFetched: number;
    bestBookOddsSet: number;
    errors: string[];
  };
  predictions: { matches: number; predictions: number; skipped?: number };
  parlays: {
    safest: unknown | null;
    mediumRisk: unknown | null;
    highRisk: unknown | null;
    megaOdds: unknown | null;
    skipped?: boolean;
  };
  /** Paper-trading auto-placement result (null if skipped — e.g. halted state). */
  paperTrading?: {
    placed: number;
    totalStakedEur: number;
    bankrollState: string;
    reason: string;
  };
  startedAt: Date;
  finishedAt: Date;
  error?: string;
}

/**
 * Run the full daily pipeline: feedback → scrape → predict → parlays.
 *
 * Idempotent by default: if predictions / parlays already exist for the date,
 * they are NOT overwritten (immutability guard). Pass `force: true` to
 * rebuild from scratch — this is admin-only and should never be used on a
 * date whose matches have already been played (it would wipe evaluation
 * results).
 */
export async function runDailyPipeline(
  targetDate?: string,
  options?: { force?: boolean }
): Promise<PipelineResult> {
  const startedAt = new Date();
  const dateStr = targetDate ?? brusselsDateString();
  const force = options?.force === true;

  try {
    // 1. Feedback loop — process any past unprocessed matches
    const feedback = await runFeedbackLoopForUnprocessedDates();

    // 1b. Profit-driven ML weight adjustment — runs AFTER the accuracy-based
    //     feedback loop so the two signals compose. Learns from realized P&L
    //     which sources actually make us money (vs. just being "correct").
    //     Best-effort: errors are swallowed so they never block the pipeline.
    let profitMl: { sourcesAdjusted: number; avgWeightDelta: number } | undefined;
    try {
      const mlResult = await applyProfitDrivenWeightAdjustment();
      profitMl = {
        sourcesAdjusted: mlResult.sourcesAdjusted,
        avgWeightDelta: mlResult.avgWeightDelta,
      };
    } catch (mlErr) {
      console.warn("[pipeline] profit-ML adjustment failed:", mlErr);
    }

    // 2. Scrape (force flag controls whether raw predictions get overwritten)
    const scrape = await runAllScrapers(dateStr, { force });

    // 3. Enrich — fetch injuries (ESPN) + weather (Open-Meteo) + extract
    //    best-book odds from the-odds-api raw payload. Best-effort: errors
    //    are recorded but never block the pipeline.
    const enrichment = await enrichMatchContext(dateStr, { force });

    // 4. Generate predictions (force flag controls whether existing
    //    predictions get wiped & rebuilt)
    const predictions = await generatePredictionsForDate(dateStr, { force });

    // 5. Build parlays (force flag controls whether existing parlays get
    //    wiped & rebuilt)
    const parlays = await buildAndPersistParlays(dateStr, { force });

    // 5b. Paper-trading auto-placement — after parlays are built, the
    //     stake ledger has fresh "recommended" rows. Auto-place the top-N
    //     by expected value, respecting all risk gates. This is the
    //     virtual-money "betting bot" that turns model output into
    //     tracked P&L. Best-effort: errors are swallowed.
    let paperTrading: PipelineResult["paperTrading"];
    try {
      const pt = await autoPlaceTopBetsForDate(dateStr);
      paperTrading = {
        placed: pt.placed.length,
        totalStakedEur: pt.totalStakedEur,
        bankrollState: pt.bankrollState,
        reason: pt.reason,
      };
    } catch (ptErr) {
      console.warn("[pipeline] paper-trading auto-place failed:", ptErr);
    }

    return {
      date: dateStr,
      feedback,
      profitMl,
      scrape,
      enrichment,
      predictions,
      parlays,
      paperTrading,
      startedAt,
      finishedAt: new Date(),
    };
  } catch (err) {
    return {
      date: dateStr,
      feedback: { datesProcessed: [] },
      profitMl: undefined,
      scrape: { matchesStored: 0, predictionsStored: 0 },
      enrichment: {
        matchesProcessed: 0,
        injuriesFetched: 0,
        weatherFetched: 0,
        bestBookOddsSet: 0,
        errors: [],
      },
      predictions: { matches: 0, predictions: 0 },
      parlays: { safest: null, mediumRisk: null, highRisk: null, megaOdds: null },
      startedAt,
      finishedAt: new Date(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
