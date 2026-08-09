/**
 * Calibration Store — persistence layer for learned calibration artifacts
 * ────────────────────────────────────────────────────────────────────────────
 * The Platt-scaling params (a, b) live on `Source.calibrationA/B` because
 * they're per-source and small. Isotonic regression fits, however, are
 * variable-length breakpoint arrays — they don't fit cleanly into a Float
 * column, and we don't want to migrate the Prisma schema for them.
 *
 * Instead we persist them via the existing `ModelState` table, encoding the
 * full per-source map as JSON in the `notes` column. One row, one read,
 * one write — atomic and cheap.
 *
 * This module also owns the per-market rolling quality map (Brier + win rate
 * over the last 30 days, aggregated from PerformanceSnapshot.marketBreakdownJson).
 * Used by safe-high-odds + value-bet filters to auto-throttle markets where
 * the model has been miscalibrated recently.
 */

import { db } from "@/lib/db";
import type { IsotonicFit } from "./calibration";

// ──────────────────────────────────────────────────────────────────────────────
// Isotonic fits — per-source non-parametric calibration
// ──────────────────────────────────────────────────────────────────────────────

const ISOTONIC_KEY = "source_isotonic_fits_v1";

/**
 * Load all per-source isotonic fits from ModelState.
 * Returns an empty map when no fits have been persisted yet (cold start).
 *
 * The result is cached in module scope for the lifetime of the process —
 * isotonic fits only change after the feedback loop runs (once per day),
 * so a stale cache is harmless and saves a DB round-trip per prediction.
 */
let isotonicCache: Map<string, IsotonicFit> | null = null;
let isotonicCacheTime = 0;
const ISOTONIC_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min

export async function loadIsotonicFits(): Promise<Map<string, IsotonicFit>> {
  // Cache hit (within TTL)
  if (isotonicCache && Date.now() - isotonicCacheTime < ISOTONIC_CACHE_TTL_MS) {
    return isotonicCache;
  }

  try {
    const row = await db.modelState.findUnique({ where: { key: ISOTONIC_KEY } });
    if (!row || !row.notes) {
      isotonicCache = new Map();
      isotonicCacheTime = Date.now();
      return isotonicCache;
    }
    const parsed = JSON.parse(row.notes) as Record<string, IsotonicFit>;
    const map = new Map<string, IsotonicFit>();
    for (const [k, v] of Object.entries(parsed)) {
      // Basic shape validation — skip malformed entries
      if (v && Array.isArray(v.points) && typeof v.n === "number") {
        map.set(k, v);
      }
    }
    isotonicCache = map;
    isotonicCacheTime = Date.now();
    return map;
  } catch {
    isotonicCache = new Map();
    isotonicCacheTime = Date.now();
    return isotonicCache;
  }
}

/**
 * Persist the full per-source isotonic-fits map. Called by the feedback loop
 * after refitting all sources. Overwrites the previous map atomically.
 *
 * Also invalidates the in-memory cache so the next reader picks up the new
 * fits immediately (important when feedback + prediction run back-to-back
 * inside the same daily pipeline).
 */
export async function persistIsotonicFits(map: Map<string, IsotonicFit>): Promise<void> {
  const obj: Record<string, IsotonicFit> = {};
  for (const [k, v] of map.entries()) obj[k] = v;
  const json = JSON.stringify(obj);
  await db.modelState.upsert({
    where: { key: ISOTONIC_KEY },
    create: {
      key: ISOTONIC_KEY,
      value: map.size,
      notes: json,
    },
    update: {
      value: map.size,
      notes: json,
    },
  });
  // Invalidate cache
  isotonicCache = null;
  isotonicCacheTime = 0;
}

// ──────────────────────────────────────────────────────────────────────────────
// Per-market rolling quality (Brier + win rate)
// ──────────────────────────────────────────────────────────────────────────────

export interface MarketQuality {
  /** Market name (e.g. "1x2", "ou25", "btts"). */
  market: string;
  /** Total predictions evaluated for this market over the lookback window. */
  samples: number;
  /** Win rate (correct / total). */
  winRate: number;
  /**
   * Proxy Brier score for this market: mean (pred - actual)^2 across the
   * window, where `pred` is the engine's confidence/100 and `actual` is 1/0.
   *
   * Lower = better-calibrated market. 0.25 ≈ random; 0.0 = perfect.
   *
   * Note: this is a *proxy* Brier — we approximate `pred` from the rounded
   * `confidence` field on PerformanceSnapshot because Prediction rows are
   * not aggregated into per-market probabilities in the snapshot. We expose
   * this as a *ranking signal* (which markets are worse than others), not
   * as a literal Brier score. The threshold (MARKET_BRIER_MAX) is tuned
   * accordingly.
   */
  brierProxy: number;
}

const MARKET_QUALITY_KEY = "market_quality_30d_v1";

let marketQualityCache: Map<string, MarketQuality> | null = null;
let marketQualityCacheTime = 0;
const MARKET_QUALITY_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min

/**
 * Aggregate per-market Brier + win rate from the last `days` PerformanceSnapshots.
 *
 * The snapshot stores `marketBreakdownJson` as `{ [market]: { total, correct } }`.
 * We sum these across the window to get a rolling per-market picture.
 *
 * For the Brier proxy, we use `1 - (correct/total)^2 * 2 + (correct/total)^4`
 * which approximates Brier under the assumption that the engine's confidence
 * for a market equals its empirical win rate (reasonable average-case). The
 * exact value doesn't matter — only the *ranking* across markets does.
 *
 * Pure DB read; safe to call from API routes.
 */
export async function loadMarketQualityMap(
  days: number = 30
): Promise<Map<string, MarketQuality>> {
  if (marketQualityCache && Date.now() - marketQualityCacheTime < MARKET_QUALITY_CACHE_TTL_MS) {
    return marketQualityCache;
  }

  try {
    const rows = await db.performanceSnapshot.findMany({
      orderBy: { date: "desc" },
      take: days,
      select: { marketBreakdownJson: true, calibrationError: true },
    });

    const agg = new Map<string, { total: number; correct: number }>();
    for (const row of rows) {
      if (!row.marketBreakdownJson) continue;
      try {
        const breakdown = JSON.parse(row.marketBreakdownJson) as Record<
          string,
          { total: number; correct: number }
        >;
        for (const [market, stats] of Object.entries(breakdown)) {
          if (!stats || typeof stats.total !== "number") continue;
          const cur = agg.get(market) ?? { total: 0, correct: 0 };
          cur.total += stats.total;
          cur.correct += stats.correct ?? 0;
          agg.set(market, cur);
        }
      } catch {
        // malformed JSON — skip this snapshot
      }
    }

    const result = new Map<string, MarketQuality>();
    for (const [market, stats] of agg.entries()) {
      if (stats.total < 10) continue; // not enough samples to trust
      const winRate = stats.correct / stats.total;
      // Brier proxy: under H0 that engine confidence ≈ winRate, Brier ≈ 2*winRate*(1-winRate).
      // This is the variance of a Bernoulli(winRate) — a reasonable proxy for
      // "how noisy is this market". Pure 50/50 markets → 0.25; pure 100/0 markets → 0.
      const brierProxy = 2 * winRate * (1 - winRate);
      result.set(market, {
        market,
        samples: stats.total,
        winRate,
        brierProxy,
      });
    }

    marketQualityCache = result;
    marketQualityCacheTime = Date.now();
    return result;
  } catch {
    marketQualityCache = new Map();
    marketQualityCacheTime = Date.now();
    return marketQualityCache;
  }
}

/**
 * Invalidate the market-quality cache. Called by the feedback loop after
 * new PerformanceSnapshot rows are written so the next reader sees fresh data.
 */
export function invalidateMarketQualityCache(): void {
  marketQualityCache = null;
  marketQualityCacheTime = 0;
}

// ──────────────────────────────────────────────────────────────────────────────
// ML weight vector persistence (auto-tuned parlay-ml weights)
// ──────────────────────────────────────────────────────────────────────────────

export interface MLWeightVector {
  prob: number;
  sourceCohesion: number;
  marketClv: number;
  sourceQuality: number;
  tierHistory: number;
  h2h: number;
}

const ML_WEIGHTS_KEY = "ml_weights_v1";

let mlWeightsCache: MLWeightVector | null = null;
let mlWeightsCacheTime = 0;
const ML_WEIGHTS_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Load the auto-tuned ML weight vector from ModelState.
 * Returns null when no tuned vector has been persisted yet (cold start);
 * the caller falls back to the hardcoded defaults in parlay-ml.ts.
 */
export async function loadMLWeights(): Promise<MLWeightVector | null> {
  if (mlWeightsCache && Date.now() - mlWeightsCacheTime < ML_WEIGHTS_CACHE_TTL_MS) {
    return mlWeightsCache;
  }
  try {
    const row = await db.modelState.findUnique({ where: { key: ML_WEIGHTS_KEY } });
    if (!row || !row.notes) {
      mlWeightsCache = null;
      mlWeightsCacheTime = Date.now();
      return null;
    }
    const parsed = JSON.parse(row.notes) as MLWeightVector;
    if (
      typeof parsed.prob === "number" &&
      typeof parsed.sourceCohesion === "number" &&
      typeof parsed.marketClv === "number" &&
      typeof parsed.sourceQuality === "number" &&
      typeof parsed.tierHistory === "number" &&
      typeof parsed.h2h === "number"
    ) {
      mlWeightsCache = parsed;
      mlWeightsCacheTime = Date.now();
      return parsed;
    }
    mlWeightsCache = null;
    mlWeightsCacheTime = Date.now();
    return null;
  } catch {
    mlWeightsCache = null;
    mlWeightsCacheTime = Date.now();
    return null;
  }
}

/**
 * Persist the auto-tuned ML weight vector. Called by the backtest harness
 * after each tuning pass. Invalidates the cache so the next parlay build
 * picks up the new weights immediately.
 */
export async function persistMLWeights(weights: MLWeightVector): Promise<void> {
  const json = JSON.stringify(weights);
  await db.modelState.upsert({
    where: { key: ML_WEIGHTS_KEY },
    create: {
      key: ML_WEIGHTS_KEY,
      value: 1,
      notes: json,
    },
    update: {
      value: 1,
      notes: json,
    },
  });
  mlWeightsCache = null;
  mlWeightsCacheTime = 0;
}

// ──────────────────────────────────────────────────────────────────────────────
// 7-day rolling ROI (for Kelly stake modulation in confidence/engine.ts)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Compute the average daily ROI over the last `days` PerformanceSnapshots.
 * Used by the confidence engine to throttle parlay Kelly stakes when the
 * model is in a recent cold streak — independent of the per-tier lifetime
 * Bayesian shrinkage.
 *
 * Returns 0 when no snapshots exist (cold start → no throttle).
 */
export async function loadRecentRoi(days: number = 7): Promise<{
  avgRoi: number;
  avgKellyRoi: number;
  avgBrier: number;
  samples: number;
}> {
  try {
    const rows = await db.performanceSnapshot.findMany({
      orderBy: { date: "desc" },
      take: days,
      select: { roi: true, kellyRoi: true, calibrationError: true },
    });
    if (rows.length === 0) {
      return { avgRoi: 0, avgKellyRoi: 0, avgBrier: 0, samples: 0 };
    }
    const sum = rows.reduce(
      (acc, r) => {
        acc.roi += r.roi ?? 0;
        acc.kelly += r.kellyRoi ?? 0;
        acc.brier += r.calibrationError ?? 0;
        return acc;
      },
      { roi: 0, kelly: 0, brier: 0 }
    );
    return {
      avgRoi: sum.roi / rows.length,
      avgKellyRoi: sum.kelly / rows.length,
      avgBrier: sum.brier / rows.length,
      samples: rows.length,
    };
  } catch {
    return { avgRoi: 0, avgKellyRoi: 0, avgBrier: 0, samples: 0 };
  }
}
