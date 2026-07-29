/**
 * Paper Trading Engine
 * ─────────────────────────────────────────────────────────────────────────────
 * Virtual €1000 bankroll simulator that AUTO-PLACES the model's top value bets
 * every day and tracks realized P&L. The P&L feeds back into the ML loop
 * (see profit-ml.ts) so the model continuously re-weights sources based on
 * what actually made money — not just what was "correct" in a Brier sense.
 *
 * DESIGN
 * ──────
 * The bankroll module (`/lib/audit/bankroll.ts`) is the source of truth for
 * the current balance, peak, and drawdown state. This module SITS ON TOP of
 * it and adds:
 *
 *   1. autoPlaceTopBetsForDate(date)
 *      - Called after parlay build by the scheduler (or manually via API)
 *      - Selects the top-N value bets for the day (highest edge × Kelly)
 *      - Respects all risk gates: drawdown multiplier, portfolio cap,
 *        per-bet cap, daily-loss breaker
 *      - Marks each selected stake as status="placed" (paper money) so
 *        settleStakesForDate will compute P&L when matches finish
 *
 *   2. getPnlSummary()
 *      - Realized P&L (settled stakes only): total staked, total returned,
 *        total profit, ROI, win rate
 *      - Unrealized P&L (pending stakes): total at-risk, expected return
 *      - Current bankroll, peak, drawdown
 *      - Per-source P&L attribution (which sources are making us money)
 *
 *   3. getPnlHistory(days)
 *      - Daily P&L series for the sparkline chart
 *
 *   4. resetPaperBankroll()
 *      - Admin-only nuclear option: wipes StakeLedger + BankrollSnapshot
 *      - Restarts at €1000
 *
 * BANKROLL UNITS = EUROS
 * ──────────────────────
 * The user explicitly requested "paper money of 1000 euro". The existing
 * bankroll module uses generic "units" (default 1000). We treat 1 unit = 1
 * euro throughout the paper-trading layer, and surface € labels in the UI.
 *
 * AUTO-PLACEMENT RULES
 * ────────────────────
 * Per day, we auto-place the TOP-N recommendations (default N=8 — roughly
 * one per parlay tier). Selection is by EXPECTED VALUE = stake × (odds − 1):
 * higher EV = higher expected bankroll growth. We then apply:
 *
 *   - Drawdown multiplier (0.0 / 0.5 / 1.0) from getBankrollState()
 *   - Per-bet cap (5% singles, 2% parlays — already in kelly.ts)
 *   - Portfolio cap: total placed exposure ≤ 15% of bankroll
 *
 * If drawdown state is "halted", we skip auto-placement entirely. If
 * "degraded", we still place but stakes are halved (the drawdown multiplier
 * is already applied by getBankrollState → stakeMultiplier, which the
 * recordStakeRecommendations flow uses when computing stakeAmount).
 *
 * IDEMPOTENCE
 * ───────────
 * autoPlaceTopBetsForDate is idempotent — calling it twice on the same date
 * only places NEW recommendations (existing "placed" stakes are skipped).
 * This makes it safe to call from both the scheduler AND a manual API hit.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { db } from "@/lib/db";
import { getBankrollState } from "@/lib/audit/bankroll";
import { ENGINE_CONFIG } from "@/lib/config";

// ──────────────────────────────────────────────────────────────────────────────
// Config
// ──────────────────────────────────────────────────────────────────────────────

/** Initial paper bankroll in euros. Matches BANKROLL_INITIAL_UNITS default. */
export const PAPER_BANKROLL_INITIAL_EUR = Number(
  process.env.BANKROLL_INITIAL_UNITS ?? 1000
);

/** How many top picks to auto-place per day. */
const DEFAULT_TOP_N = Number(process.env.PAPER_TOP_N ?? 8);

/** Maximum daily exposure as a fraction of bankroll (matches DAILY_MAX_EXPOSURE). */
const DEFAULT_MAX_DAILY_EXPOSURE = ENGINE_CONFIG.DAILY_MAX_EXPOSURE;

// ──────────────────────────────────────────────────────────────────────────────
// Write — auto-place top picks
// ──────────────────────────────────────────────────────────────────────────────

export interface AutoPlaceResult {
  date: string;
  bankrollBefore: number;
  bankrollState: "normal" | "degraded" | "halted";
  stakeMultiplier: number;
  placed: Array<{
    parlayId: string;
    tier: string;
    combinedOdds: number;
    recommendedStake: number; // fraction of bankroll
    stakeAmountEur: number;   // euros at risk
    expectedValueEur: number; // stake × (odds − 1)
  }>;
  skipped: number;
  totalStakedEur: number;
  totalExposurePct: number;
  reason: string;
}

/**
 * Auto-place the model's top value bets for a given date.
 *
 * Picks are ranked by expected value (stake × (odds − 1)) and the top N are
 * marked as "placed" in the StakeLedger — turning them from a passive
 * recommendation into an active paper-money bet that will settle P&L when
 * the matches finish.
 *
 * Risk gates applied:
 *   1. Skip ALL placement if drawdown state is "halted".
 *   2. Apply drawdown stake multiplier (already baked into recommendedStake
 *      by the engine — we just respect it here).
 *   3. Stop placing once cumulative exposure reaches DAILY_MAX_EXPOSURE.
 *
 * Idempotent: existing "placed" stakes for the date are skipped.
 */
export async function autoPlaceTopBetsForDate(
  dateStr: string,
  opts?: { topN?: number; maxExposure?: number }
): Promise<AutoPlaceResult> {
  const topN = opts?.topN ?? DEFAULT_TOP_N;
  const maxExposure = opts?.maxExposure ?? DEFAULT_MAX_DAILY_EXPOSURE;

  const bankrollState = await getBankrollState();
  const bankrollBefore = bankrollState.bankroll;

  // ── Halted: zero stakes today ──────────────────────────────────────────
  if (bankrollState.drawdownState === "halted") {
    return {
      date: dateStr,
      bankrollBefore,
      bankrollState: "halted",
      stakeMultiplier: 0,
      placed: [],
      skipped: 0,
      totalStakedEur: 0,
      totalExposurePct: 0,
      reason: `Halted — ${bankrollState.reason}`,
    };
  }

  // ── Load today's recommendations (status="recommended" only — placed
  //    stakes are skipped for idempotency) ────────────────────────────────
  const candidates = await db.stakeLedger.findMany({
    where: {
      matchDate: dateStr,
      status: "recommended",
    },
    orderBy: { recommendedStake: "desc" }, // proxy for EV (stake already accounts for edge × odds)
    take: topN * 3, // load extra so we can filter by exposure cap
  });

  if (candidates.length === 0) {
    return {
      date: dateStr,
      bankrollBefore,
      bankrollState: bankrollState.drawdownState,
      stakeMultiplier: bankrollState.stakeMultiplier,
      placed: [],
      skipped: 0,
      totalStakedEur: 0,
      totalExposurePct: 0,
      reason: "No recommendations to place — pipeline has not built parlays for this date yet.",
    };
  }

  // ── Compute EV per candidate and sort by EV descending ────────────────
  // EV (in euros) = stakeAmount × (combinedOdds − 1) — positive EV is the
  // Kelly criterion's whole reason for existing, so we rank by it.
  const ranked = candidates
    .map((c) => ({
      id: c.id,
      parlayId: c.parlayId,
      tier: c.tier,
      combinedOdds: c.combinedOdds,
      recommendedStake: c.recommendedStake,
      stakeAmountEur: c.stakeAmount,
      expectedValueEur: c.stakeAmount * (c.combinedOdds - 1),
    }))
    .sort((a, b) => b.expectedValueEur - a.expectedValueEur);

  // ── Select top N, respecting the daily exposure cap ───────────────────
  const placed: AutoPlaceResult["placed"] = [];
  let totalStakedEur = 0;
  let totalExposurePct = 0;
  const maxExposureEur = bankrollBefore * maxExposure;

  for (const c of ranked) {
    if (placed.length >= topN) break;
    if (c.stakeAmountEur <= 0) continue;
    if (totalStakedEur + c.stakeAmountEur > maxExposureEur) {
      // Would exceed daily exposure cap — skip this candidate (a smaller one
      // might still fit, so we don't break, just continue).
      continue;
    }
    placed.push({
      parlayId: c.parlayId,
      tier: c.tier,
      combinedOdds: c.combinedOdds,
      recommendedStake: c.recommendedStake,
      stakeAmountEur: c.stakeAmountEur,
      expectedValueEur: c.expectedValueEur,
    });
    totalStakedEur += c.stakeAmountEur;
    totalExposurePct += c.recommendedStake;
  }

  // ── Mark selected stakes as "placed" ──────────────────────────────────
  const placedParlayIds = placed.map((p) => p.parlayId);
  if (placedParlayIds.length > 0) {
    await db.stakeLedger.updateMany({
      where: { parlayId: { in: placedParlayIds }, status: "recommended" },
      data: {
        status: "placed",
        placedAt: new Date(),
        notes: "auto-placed by paper-trading engine",
      },
    });
  }

  const skipped = candidates.length - placed.length;
  totalExposurePct = bankrollBefore > 0 ? totalStakedEur / bankrollBefore : 0;

  return {
    date: dateStr,
    bankrollBefore,
    bankrollState: bankrollState.drawdownState,
    stakeMultiplier: bankrollState.stakeMultiplier,
    placed,
    skipped,
    totalStakedEur,
    totalExposurePct,
    reason:
      bankrollState.drawdownState === "degraded"
        ? `Degraded mode — ${bankrollState.reason}`
        : "Auto-placed top value bets.",
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Read — P&L summary
// ──────────────────────────────────────────────────────────────────────────────

export interface PnlSummary {
  /** Current bankroll in euros (after all settled P&L). */
  bankrollEur: number;
  /** Initial bankroll — €1000 by default. */
  initialBankrollEur: number;
  /** All-time peak bankroll. */
  peakBankrollEur: number;
  /** Drawdown from peak as a fraction [0, 1]. */
  drawdownPct: number;
  /** Drawdown state from risk gate. */
  drawdownState: "normal" | "degraded" | "halted";
  /** Total profit/loss in euros (bankroll − initial). */
  totalProfitEur: number;
  /** Total ROI as a fraction (totalProfit / initial). */
  totalRoi: number;
  /** ── Realized P&L (settled stakes only) ─────────────────────────────── */
  realized: {
    totalStakedEur: number;
    totalReturnedEur: number;
    totalProfitEur: number;
    roi: number;
    settledBets: number;
    wonBets: number;
    lostBets: number;
    voidBets: number;
    winRate: number;
  };
  /** ── Unrealized P&L (placed but not yet settled) ────────────────────── */
  unrealized: {
    openBets: number;
    atRiskEur: number;
    expectedReturnEur: number;
    expectedProfitEur: number;
  };
  /** ── Today'snapshot ──────────────────────────────────────────────────── */
  today: {
    date: string;
    placedBets: number;
    settledBets: number;
    stakedEur: number;
    returnedEur: number;
    profitEur: number;
  };
  /** ── Per-source P&L attribution (top 10 by absolute profit) ─────────── */
  perSource: Array<{
    sourceId: string;
    sourceName: string;
    bets: number;
    stakedEur: number;
    returnedEur: number;
    profitEur: number;
    roi: number;
    winRate: number;
  }>;
  /** ── ML adjustment status ──────────────────────────────────────────── */
  ml: {
    lastUpdatedAt: string | null;
    sourcesAdjusted: number;
    avgWeightDelta: number;
  };
  /** ── Quant-trading metrics (CLV, profit factor, Sharpe, max DD, yield) ──
   *  These are the metrics professional bettors and tipster-trackers use to
   *  judge skill. CLV is the single best predictor of long-run profitability
   *  (it measures edge vs the closing line, independent of short-term variance).
   *  Profit factor > 1.5 is good, > 2.0 is strong. Sharpe > 1.0 is good,
   *  > 2.0 is very good. Yield is profit / total staked (per-bet ROI).
   */
  metrics: {
    /** Mean CLV across all settled bets (positive = beats closing line). */
    avgClv: number;
    /** Profit factor = gross profit / gross loss. >=1.5 good, >=2.0 strong. */
    profitFactor: number;
    /** Sharpe ratio of daily P&L (mean / stdev). >=1.0 good, >=2.0 very good. */
    sharpe: number;
    /** Maximum drawdown from peak bankroll (worst peak-to-trough swing). */
    maxDrawdownPct: number;
    /** Yield = total profit / total staked (per-bet ROI). Different from totalRoi. */
    yieldPct: number;
    /** Total bets placed (settled + open). */
    totalBets: number;
  };
}

/**
 * Compute the full P&L summary for the paper-trading panel.
 *
 * Pulls from StakeLedger (settled + placed), BankrollSnapshot (current
 * balance + peak + drawdown), and Source (per-source attribution via
 * PickAudit.legsJson which carries sourceIds per leg).
 */
export async function getPnlSummary(): Promise<PnlSummary> {
  const bankrollState = await getBankrollState();
  const today = new Date().toISOString().slice(0, 10);

  // ── Realized P&L (settled stakes) ─────────────────────────────────────
  const settled = await db.stakeLedger.findMany({
    where: { status: "settled" },
    select: {
      stakeAmount: true,
      actualReturn: true,
      won: true,
      matchDate: true,
      pickAuditId: true,
    },
  });
  const realizedStaked = settled.reduce((s, x) => s + x.stakeAmount, 0);
  const realizedReturned = settled.reduce((s, x) => s + (x.actualReturn ?? 0), 0);
  const realizedProfit = realizedReturned - realizedStaked;
  const wonBets = settled.filter((x) => x.won === true).length;
  const lostBets = settled.filter((x) => x.won === false).length;
  const voidBets = settled.length - wonBets - lostBets;
  const winRate = wonBets + lostBets > 0 ? wonBets / (wonBets + lostBets) : 0;

  // ── Unrealized P&L (placed, not settled) ──────────────────────────────
  // Pull the parlay's combinedProbability from PickAudit (via parlayId) so we
  // can compute a proper expected return = stake × odds × P(win). This replaces
  // the old 0.5-implied-probability proxy.
  const open = await db.stakeLedger.findMany({
    where: { status: "placed" },
    select: {
      stakeAmount: true,
      combinedOdds: true,
      parlayId: true,
      pickAuditId: true,
    },
  });
  const atRisk = open.reduce((s, x) => s + x.stakeAmount, 0);

  // Look up combinedProbability for each open bet via PickAudit
  const openAuditIds = open.map((o) => o.pickAuditId).filter((id): id is string => !!id);
  const openAudits = openAuditIds.length > 0
    ? await db.pickAudit.findMany({
        where: { id: { in: openAuditIds } },
        select: { id: true, combinedProbability: true, mlAdjustedProbability: true },
      })
    : [];
  const probByAuditId = new Map<string, number>();
  for (const a of openAudits) {
    // Prefer mlAdjustedProbability (calibrated) over raw combinedProbability
    probByAuditId.set(a.id, a.mlAdjustedProbability ?? a.combinedProbability ?? 0.5);
  }

  const expectedReturn = open.reduce((s, x) => {
    let prob = 0.5;
    if (x.pickAuditId) {
      const looked = probByAuditId.get(x.pickAuditId);
      if (typeof looked === "number") prob = looked;
    }
    return s + x.stakeAmount * x.combinedOdds * prob;
  }, 0);

  // ── Today's snapshot ──────────────────────────────────────────────────
  const todayStakes = await db.stakeLedger.findMany({
    where: { matchDate: today },
    select: { stakeAmount: true, actualReturn: true, status: true },
  });
  const todayPlaced = todayStakes.filter((s) => s.status === "placed").length;
  const todaySettled = todayStakes.filter((s) => s.status === "settled");
  const todayStaked = todayStakes
    .filter((s) => s.status === "placed" || s.status === "settled")
    .reduce((s, x) => s + x.stakeAmount, 0);
  const todayReturned = todaySettled.reduce((s, x) => s + (x.actualReturn ?? 0), 0);

  // ── Per-source P&L attribution ────────────────────────────────────────
  // We need to join StakeLedger → PickAudit (legsJson carries per-leg sourceIds)
  // → Source. This is expensive, so we batch it.
  const settledWithAudit = await db.stakeLedger.findMany({
    where: { status: "settled", pickAuditId: { not: null } },
    select: {
      stakeAmount: true,
      actualReturn: true,
      won: true,
      pickAuditId: true,
    },
    take: 500, // cap for performance — last 500 settled bets
  });
  const auditIds = settledWithAudit
    .map((s) => s.pickAuditId)
    .filter(Boolean) as string[];
  const audits: Array<{ id: string; legsJson: string }> = auditIds.length > 0
    ? await db.pickAudit.findMany({
        where: { id: { in: auditIds } },
        select: { id: true, legsJson: true },
      })
    : [];
  const auditById = new Map<string, { id: string; legsJson: string }>(
    audits.map((a) => [a.id, a])
  );

  // For each settled stake, attribute profit/loss equally across all sources
  // that contributed to ANY leg of the parlay.
  const sourcePnl = new Map<string, {
    bets: number;
    staked: number;
    returned: number;
    won: number;
    lost: number;
  }>();
  for (const s of settledWithAudit) {
    const audit = s.pickAuditId ? auditById.get(s.pickAuditId) : null;
    if (!audit?.legsJson) continue;
    let sourceIds: string[] = [];
    try {
      const legs = JSON.parse(audit.legsJson) as Array<{
        sources?: Array<{ sourceId?: string }>;
        sourcesJson?: string;
      }>;
      // Collect all unique source IDs across all legs
      const ids = new Set<string>();
      for (const leg of legs) {
        if (Array.isArray(leg.sources)) {
          for (const src of leg.sources) {
            if (src?.sourceId) ids.add(src.sourceId);
          }
        }
      }
      sourceIds = Array.from(ids);
    } catch {
      continue;
    }
    if (sourceIds.length === 0) continue;
    // Attribute equal share to each contributing source
    const share = 1 / sourceIds.length;
    for (const sid of sourceIds) {
      const entry = sourcePnl.get(sid) ?? { bets: 0, staked: 0, returned: 0, won: 0, lost: 0 };
      entry.bets++;
      entry.staked += s.stakeAmount * share;
      entry.returned += (s.actualReturn ?? 0) * share;
      if (s.won === true) entry.won++;
      else if (s.won === false) entry.lost++;
      sourcePnl.set(sid, entry);
    }
  }

  // Hydrate source names. legsJson may carry either source.id (cuid, new engine)
  // or source.name (legacy entries) in the `sourceId` slot — look up by both.
  const sourceIds = Array.from(sourcePnl.keys());
  const sources: Array<{ id: string; name: string; displayName: string }> = sourceIds.length > 0
    ? await db.source.findMany({
        where: { OR: [{ id: { in: sourceIds } }, { name: { in: sourceIds } }] },
        select: { id: true, name: true, displayName: true },
      })
    : [];
  // Map by both id and name so we can resolve either form
  const sourceNameById = new Map<string, string>();
  for (const s of sources) {
    sourceNameById.set(s.id, s.displayName || s.name);
    sourceNameById.set(s.name, s.displayName || s.name);
  }

  const perSource = Array.from(sourcePnl.entries())
    .map(([sid, e]) => {
      const profit = e.returned - e.staked;
      return {
        sourceId: sid,
        sourceName: sourceNameById.get(sid) ?? sid,
        bets: e.bets,
        stakedEur: e.staked,
        returnedEur: e.returned,
        profitEur: profit,
        roi: e.staked > 0 ? profit / e.staked : 0,
        winRate: e.won + e.lost > 0 ? e.won / (e.won + e.lost) : 0,
      };
    })
    .sort((a, b) => Math.abs(b.profitEur) - Math.abs(a.profitEur))
    .slice(0, 10);

  // ── ML status ─────────────────────────────────────────────────────────
  const mlState = await db.modelState.findUnique({ where: { key: "profit_ml_last_run" } });
  const mlSourcesAdjusted = await db.modelState.findUnique({ where: { key: "profit_ml_sources_adjusted" } });
  const mlAvgDelta = await db.modelState.findUnique({ where: { key: "profit_ml_avg_delta" } });

  // ── Compose ───────────────────────────────────────────────────────────
  const totalProfit = bankrollState.bankroll - PAPER_BANKROLL_INITIAL_EUR;
  const totalRoi = PAPER_BANKROLL_INITIAL_EUR > 0
    ? totalProfit / PAPER_BANKROLL_INITIAL_EUR
    : 0;

  // ── Quant-trading metrics ─────────────────────────────────────────────
  // CLV: mean CLV across all settled bets. We pull this from PickAudit
  // (parlays don't have CLV directly — we approximate using the average CLV
  // of all legs in each settled parlay).
  const settledAuditIds = settled
    .map((s) => s.pickAuditId)
    .filter((id): id is string => !!id);
  const settledAudits = settledAuditIds.length > 0
    ? await db.pickAudit.findMany({
        where: { id: { in: settledAuditIds } },
        select: { id: true, legsJson: true },
      })
    : [];
  // For each settled audit, parse legsJson and pull per-leg CLV from
  // linked Prediction rows. This is expensive but bounded (≤500 settled).
  const legPredictionIds = new Set<string>();
  for (const a of settledAudits) {
    try {
      const legs = JSON.parse(a.legsJson) as Array<{ predictionId?: string }>;
      for (const leg of legs) {
        if (leg.predictionId) legPredictionIds.add(leg.predictionId);
      }
    } catch { /* malformed — skip */ }
  }
  const legPredictions = legPredictionIds.size > 0
    ? await db.prediction.findMany({
        where: { id: { in: Array.from(legPredictionIds) } },
        select: { id: true, clv: true },
      })
    : [];
  const clvById = new Map<string, number | null>();
  for (const p of legPredictions) {
    clvById.set(p.id, p.clv);
  }
  let clvSum = 0;
  let clvN = 0;
  for (const a of settledAudits) {
    try {
      const legs = JSON.parse(a.legsJson) as Array<{ predictionId?: string }>;
      const legClvs: number[] = [];
      for (const leg of legs) {
        if (leg.predictionId) {
          const clv = clvById.get(leg.predictionId);
          if (typeof clv === "number") legClvs.push(clv);
        }
      }
      if (legClvs.length > 0) {
        const avgLegClv = legClvs.reduce((s, x) => s + x, 0) / legClvs.length;
        clvSum += avgLegClv;
        clvN++;
      }
    } catch { /* skip */ }
  }
  const avgClv = clvN > 0 ? clvSum / clvN : 0;

  // Profit factor = gross profit / gross loss (absolute)
  let grossProfit = 0;
  let grossLoss = 0;
  for (const s of settled) {
    const profit = (s.actualReturn ?? 0) - s.stakeAmount;
    if (profit > 0) grossProfit += profit;
    else grossLoss += -profit;
  }
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0);

  // Sharpe ratio of daily P&L (mean / stdev), annualized to ~365 betting days
  const snapshots = await db.bankrollSnapshot.findMany({
    orderBy: { date: "asc" },
    take: 90,
    select: { totalProfit: true },
  });
  let sharpe = 0;
  if (snapshots.length >= 5) {
    const profits = snapshots.map((s) => s.totalProfit);
    const mean = profits.reduce((s, x) => s + x, 0) / profits.length;
    const variance = profits.reduce((s, x) => s + (x - mean) ** 2, 0) / profits.length;
    const stdev = Math.sqrt(variance);
    sharpe = stdev > 0 ? (mean / stdev) * Math.sqrt(365) : 0;
  }

  // Max drawdown from snapshots — bankroll-based, single source of truth
  let maxDrawdownPct = 0;
  const bankrollSnaps = await db.bankrollSnapshot.findMany({
    orderBy: { date: "asc" },
    take: 365,
    select: { bankroll: true, peakBankroll: true },
  });
  let peak = PAPER_BANKROLL_INITIAL_EUR;
  for (const snap of bankrollSnaps) {
    if (snap.peakBankroll > peak) peak = snap.peakBankroll;
    const dd = peak > 0 ? (peak - snap.bankroll) / peak : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }

  const yieldPct = realizedStaked > 0 ? realizedProfit / realizedStaked : 0;
  const totalBets = settled.length + open.length;

  return {
    bankrollEur: bankrollState.bankroll,
    initialBankrollEur: PAPER_BANKROLL_INITIAL_EUR,
    peakBankrollEur: bankrollState.peakBankroll,
    drawdownPct: bankrollState.drawdownPct,
    drawdownState: bankrollState.drawdownState,
    totalProfitEur: totalProfit,
    totalRoi,
    realized: {
      totalStakedEur: realizedStaked,
      totalReturnedEur: realizedReturned,
      totalProfitEur: realizedProfit,
      roi: realizedStaked > 0 ? realizedProfit / realizedStaked : 0,
      settledBets: settled.length,
      wonBets,
      lostBets,
      voidBets,
      winRate,
    },
    unrealized: {
      openBets: open.length,
      atRiskEur: atRisk,
      expectedReturnEur: expectedReturn,
      expectedProfitEur: expectedReturn - atRisk,
    },
    today: {
      date: today,
      placedBets: todayPlaced,
      settledBets: todaySettled.length,
      stakedEur: todayStaked,
      returnedEur: todayReturned,
      profitEur: todayReturned - todayStaked,
    },
    perSource,
    ml: {
      lastUpdatedAt: mlState?.updatedAt?.toISOString() ?? null,
      sourcesAdjusted: mlSourcesAdjusted?.value ?? 0,
      avgWeightDelta: mlAvgDelta?.value ?? 0,
    },
    metrics: {
      avgClv,
      profitFactor: profitFactor === Infinity ? 99 : profitFactor,
      sharpe,
      maxDrawdownPct,
      yieldPct,
      totalBets,
    },
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Read — P&L history (daily series for sparkline)
// ──────────────────────────────────────────────────────────────────────────────

export interface PnlHistoryRow {
  date: string;
  bankrollEur: number;
  peakBankrollEur: number;
  drawdownPct: number;
  drawdownState: string;
  stakedEur: number;
  returnedEur: number;
  profitEur: number;
  parlaysPlaced: number;
  parlaysWon: number;
  parlaysLost: number;
}

/**
 * Daily P&L history from BankrollSnapshot, most recent first.
 *
 * The snapshot is written by `snapshotBankroll(date)` at the end of each
 * day after all of that day's matches have settled. So this is the
 * authoritative daily P&L series.
 */
export async function getPnlHistory(opts?: { days?: number }): Promise<PnlHistoryRow[]> {
  const days = Math.min(365, opts?.days ?? 90);
  const rows = await db.bankrollSnapshot.findMany({
    orderBy: { date: "desc" },
    take: days,
  });
  return rows.map((r) => ({
    date: r.date,
    bankrollEur: r.bankroll,
    peakBankrollEur: r.peakBankroll,
    drawdownPct: r.drawdownPct,
    drawdownState: r.drawdownState,
    stakedEur: r.totalStaked,
    returnedEur: r.totalReturned,
    profitEur: r.totalProfit,
    parlaysPlaced: r.parlaysPlaced,
    parlaysWon: r.parlaysWon,
    parlaysLost: r.parlaysLost,
  }));
}

// ──────────────────────────────────────────────────────────────────────────────
// Write — reset (admin nuclear option)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Reset the paper-trading bankroll back to €1000.
 *
 * This is the "start over" button. Wipes:
 *   - StakeLedger (all bet history)
 *   - BankrollSnapshot (all daily P&L history)
 *
 * Does NOT wipe:
 *   - Matches, Predictions, Parlays — those are model outputs, not bankroll
 *   - Source weights, calibration — the ML state survives a bankroll reset
 *     (no point retraining from scratch; the source accuracy history is
 *     still valid signal)
 *
 * Returns the new initial state.
 */
export async function resetPaperBankroll(): Promise<{
  newBankrollEur: number;
  wipedStakes: number;
  wipedSnapshots: number;
}> {
  const wipedStakes = await db.stakeLedger.count();
  const wipedSnapshots = await db.bankrollSnapshot.count();

  await db.stakeLedger.deleteMany({});
  await db.bankrollSnapshot.deleteMany({});

  return {
    newBankrollEur: PAPER_BANKROLL_INITIAL_EUR,
    wipedStakes,
    wipedSnapshots,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Format helpers (euros)
// ──────────────────────────────────────────────────────────────────────────────

/** Format a euro amount with 2 decimals and thousands separator. */
export function formatEur(amount: number): string {
  const sign = amount < 0 ? "−" : "";
  const abs = Math.abs(amount);
  return `${sign}€${abs.toLocaleString("en-IE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Compact euro format for chart axes (€1.2k, €12k, etc.). */
export function formatEurCompact(amount: number): string {
  const sign = amount < 0 ? "−" : "";
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${sign}€${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}€${(abs / 1_000).toFixed(1)}k`;
  return `${sign}€${abs.toFixed(0)}`;
}

/** Format a percentage (0.045 → "+4.50%"). */
export function formatPct(fraction: number, withSign = true): string {
  const pct = fraction * 100;
  const sign = withSign && pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}
