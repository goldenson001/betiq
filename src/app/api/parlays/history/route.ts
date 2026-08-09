/**
 * GET /api/parlays/history
 * ──────────────────────────
 * Returns historical parlay ROI broken down by tier. Used by the Parlays tab
 * to render a "Parlay Performance" summary card so the user can see at a
 * glance which tiers are profitable and which are losing money — addressing
 * the user's request: "going through all the past ML record i think there
 * should be something you should like to adjust most especially when it comes
 * to the parlays. The parlay record isn't looking ok at all."
 *
 * The endpoint aggregates ALL evaluated parlays in the DB (no date filter)
 * and computes per-tier:
 *   - total parlays settled
 *   - won / lost counts
 *   - win rate (%)
 *   - total staked (sum of recommendedStake × bankroll — paper-trading units)
 *   - total returned (sum of stake × combinedOdds for won parlays)
 *   - net P&L (returned − staked)
 *   - ROI (net P&L / staked)
 *
 * Plus a global summary across all tiers. Response shape:
 *
 *   {
 *     ok: true,
 *     tiers: [
 *       { tier, label, total, won, lost, winRate, staked, returned, netPnl, roi }
 *     ],
 *     overall: { total, won, lost, winRate, staked, returned, netPnl, roi }
 *   }
 *
 * NOTE: this endpoint reads from the Parlay table directly. Stake amounts are
 * stored as fractions of bankroll (0-0.02), so "staked" and "returned" are
 * also in bankroll-fraction units. To convert to € amounts, multiply by the
 * bankroll at the time of each bet (we approximate using the current
 * bankroll — the paper-trading ledger has the exact per-bet bankroll).
 */

import { NextResponse } from "next/server";
import { db } from "@/lib/db";

/** Human-readable labels for each tier — kept in sync with parlay-card.tsx. */
const TIER_LABELS: Record<string, string> = {
  // v3 active tiers
  safe_double: "Safe Double",
  value_double: "Value Double",
  safe_treble: "Safe Treble",
  // v3.1 BTTS+Win value parlay
  btts_win_value: "BTTS+Win Value",
  // Legacy tiers (still in DB from previous builds)
  safest: "Safest (legacy)",
  medium_risk: "Medium Risk (legacy)",
  high_risk: "High Risk (legacy)",
  mega_odds: "Mega Odds (retired)",
  odds_3_a: "Target Odds 3 — A (legacy)",
  odds_3_b: "Target Odds 3 — B (legacy)",
  odds_5_a: "Target Odds 5 — A (legacy)",
  odds_5_b: "Target Odds 5 — B (legacy)",
  daily_best: "Daily Best (legacy)",
  safe: "Safe Accumulator (legacy)",
  value: "Value Bet (legacy)",
};

/** Display order — v3 active tiers first, then legacy by build priority. */
const TIER_ORDER = [
  "safe_double",
  "value_double",
  "safe_treble",
  "btts_win_value",
  "safest",
  "medium_risk",
  "high_risk",
  "mega_odds",
  "odds_3_a",
  "odds_3_b",
  "odds_5_a",
  "odds_5_b",
  "daily_best",
  "safe",
  "value",
];

export async function GET() {
  // Load all evaluated parlays — we only settle ROI on evaluated rows.
  // Un-evaluated rows (today's parlays, or matches not yet finished) are
  // excluded from the historical ROI computation.
  const parlays = await db.parlay.findMany({
    where: { evaluated: true },
    select: {
      type: true,
      won: true,
      combinedOdds: true,
      recommendedStake: true,
    },
  });

  // Aggregate per-tier
  const tierAgg = new Map<
    string,
    {
      total: number;
      won: number;
      lost: number;
      staked: number; // sum of recommendedStake (bankroll fractions)
      returned: number; // stake × odds for won; 0 for lost
    }
  >();

  for (const p of parlays) {
    const t = p.type;
    const cur = tierAgg.get(t) ?? { total: 0, won: 0, lost: 0, staked: 0, returned: 0 };
    cur.total += 1;
    const stake = p.recommendedStake ?? 0;
    cur.staked += stake;
    if (p.won === true) {
      cur.won += 1;
      cur.returned += stake * p.combinedOdds;
    } else {
      cur.lost += 1;
      // lost parlays return 0 — stake is fully lost
    }
    tierAgg.set(t, cur);
  }

  // Build the response array, ordered by TIER_ORDER. Tiers with zero parlays
  // are omitted (no row in the response).
  const tiers = TIER_ORDER
    .map((tier) => {
      const agg = tierAgg.get(tier);
      if (!agg || agg.total === 0) return null;
      const winRate = agg.total > 0 ? agg.won / agg.total : 0;
      const netPnl = agg.returned - agg.staked;
      const roi = agg.staked > 0 ? netPnl / agg.staked : 0;
      return {
        tier,
        label: TIER_LABELS[tier] ?? tier,
        total: agg.total,
        won: agg.won,
        lost: agg.lost,
        winRate,
        staked: agg.staked,
        returned: agg.returned,
        netPnl,
        roi,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // Overall summary across all tiers
  const overall = tiers.reduce(
    (acc, t) => {
      acc.total += t.total;
      acc.won += t.won;
      acc.lost += t.lost;
      acc.staked += t.staked;
      acc.returned += t.returned;
      return acc;
    },
    { total: 0, won: 0, lost: 0, staked: 0, returned: 0 }
  );
  const overallWinRate = overall.total > 0 ? overall.won / overall.total : 0;
  const overallNetPnl = overall.returned - overall.staked;
  const overallRoi = overall.staked > 0 ? overallNetPnl / overall.staked : 0;

  return NextResponse.json({
    ok: true,
    tiers,
    overall: {
      total: overall.total,
      won: overall.won,
      lost: overall.lost,
      winRate: overallWinRate,
      staked: overall.staked,
      returned: overall.returned,
      netPnl: overallNetPnl,
      roi: overallRoi,
    },
  });
}
