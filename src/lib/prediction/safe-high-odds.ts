/**
 * Safe High-Odds — shared evaluation utility
 * -------------------------------------------
 * The "Safe High-Odds" tier combines HIGHER ODDS (1.50–2.50) with ALL safety
 * precautions: multi-source consensus, strong edge, positive Kelly stake, safe
 * market. The result is surfaced in the dedicated "Safe High-Odds" tab on the
 * dashboard.
 *
 * This module exists so the criteria can be evaluated in TWO places from a
 * single source of truth:
 *   1. The prediction engine (persisted to Prediction.isSafeHighOdds when a
 *      prediction is first generated)
 *   2. The /api/stats route (re-evaluated on-the-fly using the CURRENT config
 *      so users see immediate relief when thresholds are relaxed — without
 *      needing an admin `?force=true` pipeline re-run)
 *
 * The DB-stored flag remains the canonical value used by the feedback loop
 * for CLV tracking; the on-the-fly evaluation only affects what's DISPLAYED.
 */

import { ENGINE_CONFIG } from "@/lib/config";
import { kelly as kellyStake } from "@/lib/learning/kelly";
import type { MarketQuality } from "@/lib/learning/calibration-store";

/**
 * Markets eligible for the Safe High-Odds tier.
 * Composite/noisy markets (correct_score, htft, bet_builder, win_btts) are
 * excluded — they're too volatile for an investment-grade tier.
 */
export const SAFE_HIGH_ODDS_MARKETS = new Set([
  "1x2",
  "ou25",
  "ou35",
  "btts",
  "asian_handicap",
  "double_chance",
  "dnb",
]);

/**
 * Minimal prediction-like shape required by the evaluator.
 * Both the engine's internal EnginePrediction and the DB's Prediction row
 * satisfy this contract.
 */
export interface SafeHighOddsPickLike {
  market: string;
  bookOdds?: number | null | undefined;
  probability: number;
  consensusSources?: number | null | undefined;
  edge?: number | null | undefined;
  disagreement?: number | null | undefined;
}

/**
 * Options for the evaluator.
 *   - marketLeagueClv: optional Map keyed by `${market}|${leagueId}` →
 *     rolling CLV. When absent, the CLV gate is skipped (same behavior as
 *     the engine when the CLV map is empty — fresh DB, no feedback yet).
 *   - leagueId: used to look up `marketLeagueClv`. When omitted, the CLV
 *     gate is skipped.
 *   - marketQuality: optional Map keyed by market name → rolling 30d
 *     Brier proxy + win rate. When a market's Brier proxy exceeds
 *     ENGINE_CONFIG.MARKET_BRIER_MAX, the pick is REJECTED (auto-throttle).
 *     Closes audit gap B6+B10: markets with poor recent calibration are
 *     excluded from investment-grade recommendations.
 */
export interface SafeHighOddsEvalOptions {
  marketLeagueClv?: Map<string, number> | null;
  leagueId?: string | null;
  marketQuality?: Map<string, MarketQuality> | null;
}

/**
 * Returns `true` if a prediction meets ALL Safe High-Odds criteria:
 *   1. market ∈ SAFE_HIGH_ODDS_MARKETS
 *   2. bookOdds ∈ [SAFE_HIGH_ODDS_MIN_ODDS, SAFE_HIGH_ODDS_MAX_ODDS]
 *   3. probability ≥ SAFE_HIGH_ODDS_MIN_PROB
 *   4. consensusSources ≥ SAFE_HIGH_ODDS_MIN_SOURCES
 *   5. edge ≥ SAFE_HIGH_ODDS_MIN_EDGE
 *   6. CLV gate (only when marketLeagueClv is provided AND has an entry for
 *      this market+league — picks on combos we systematically lose to the
 *      closing line are excluded)
 *   7. disagreement ≤ SAFE_HIGH_ODDS_MAX_DISAGREEMENT (only when defined)
 *   8. Kelly fullKelly > 0 (positive expected value)
 *   9. NEW (gap B6+B10): market rolling 30d Brier proxy ≤ MARKET_BRIER_MAX
 *      (auto-throttle markets where the model has been miscalibrated)
 *
 * Pure function — no side effects, no DB access. Safe to call from API routes.
 */
export function isSafeHighOddsPick(
  p: SafeHighOddsPickLike,
  opts: SafeHighOddsEvalOptions = {}
): boolean {
  if (!SAFE_HIGH_ODDS_MARKETS.has(p.market)) return false;

  // ── NEW (gap B6+B10): per-market Brier gate ──────────────────────────────
  // Auto-throttle markets with poor recent calibration. Markets with <10
  // rolling samples are exempt (cold start). When the market quality map
  // is absent (cold start of the whole system), the gate is skipped.
  if (opts.marketQuality) {
    const mq = opts.marketQuality.get(p.market);
    if (mq && mq.samples >= 10 && mq.brierProxy > ENGINE_CONFIG.MARKET_BRIER_MAX) {
      return false;
    }
  }

  const odds = p.bookOdds ?? 0;
  if (odds < ENGINE_CONFIG.SAFE_HIGH_ODDS_MIN_ODDS) return false;
  if (odds > ENGINE_CONFIG.SAFE_HIGH_ODDS_MAX_ODDS) return false;
  if (p.probability < ENGINE_CONFIG.SAFE_HIGH_ODDS_MIN_PROB) return false;
  if ((p.consensusSources ?? 0) < ENGINE_CONFIG.SAFE_HIGH_ODDS_MIN_SOURCES) return false;
  if ((p.edge ?? 0) < ENGINE_CONFIG.SAFE_HIGH_ODDS_MIN_EDGE) return false;

  // B3: per-(market, league) CLV gate — only fires when a CLV entry exists
  if (opts.marketLeagueClv && opts.leagueId) {
    const clvKey = `${p.market}|${opts.leagueId}`;
    const mlClv = opts.marketLeagueClv.get(clvKey);
    if (mlClv !== undefined && mlClv < ENGINE_CONFIG.MARKET_LEAGUE_MIN_CLV) {
      return false;
    }
  }

  // C2: disagreement gate — exclude "lottery" picks where sources strongly
  // disagree. Only fires when disagreement is defined.
  if (
    p.disagreement !== undefined &&
    p.disagreement !== null &&
    p.disagreement > ENGINE_CONFIG.SAFE_HIGH_ODDS_MAX_DISAGREEMENT
  ) {
    return false;
  }

  // Kelly check — full Kelly must be positive (positive expected value)
  if (!p.bookOdds || p.bookOdds <= 1) return false;
  const k = kellyStake(p.probability, p.bookOdds);
  if (k.fullKelly <= 0) return false;

  return true;
}

/**
 * NEW (gap B6+B10): Compute the per-market edge surcharge for the value-bet
 * filter. When a market's rolling Brier proxy exceeds MARKET_BRIER_WARN,
 * the value-bet min-edge is raised by MARKET_BRIER_EDGE_SURCHARGE. This
 * creates a soft throttle band: 0.18-0.22 = surcharge, >0.22 = excluded
 * (the latter is enforced by isSafeHighOddsPick above).
 *
 * Returns 0 when:
 *   - marketQuality map is absent (cold start)
 *   - market has no entry in the map (insufficient samples)
 *   - market's Brier proxy is below MARKET_BRIER_WARN
 */
export function marketEdgeSurcharge(
  market: string,
  marketQuality: Map<string, MarketQuality> | null | undefined
): number {
  if (!marketQuality) return 0;
  const mq = marketQuality.get(market);
  if (!mq || mq.samples < 10) return 0;
  if (mq.brierProxy <= ENGINE_CONFIG.MARKET_BRIER_WARN) return 0;
  return ENGINE_CONFIG.MARKET_BRIER_EDGE_SURCHARGE;
}
