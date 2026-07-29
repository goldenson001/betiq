/**
 * Profit-Driven ML Weight Adjustment
 * ─────────────────────────────────────────────────────────────────────────────
 * The existing feedback loop (`/lib/learning/feedback.ts`) updates each
 * source's weight based on ACCURACY (correctness via Brier score / EMA
 * toward accuracy). That's the right signal for "is this source's
 * probability estimate calibrated?" — but it's the WRONG signal for "is
 * this source making us money?"
 *
 * A source can be 70% accurate and still LOSE money if its 30% misses
 * happen to coincide with long-odds bets (where one loss wipes out three
 * wins). Conversely, a 55%-accurate source that consistently flags value
 * at short odds can be a steady profit engine.
 *
 * This module adds a SECOND weight-adjustment signal based on REALIZED
 * P&L attribution per source. The two signals are blended:
 *
 *   final_weight = 0.5 × accuracy_weight + 0.5 × profit_weight
 *
 * Both weights are clamped to [SOURCE_MIN_WEIGHT, SOURCE_MAX_WEIGHT]
 * (default [0.05, 0.40]).
 *
 * ALGORITHM
 * ─────────
 * For each settled StakeLedger row, attribute the realized profit/loss
 * equally across all sources that contributed to ANY leg of the parlay
 * (via PickAudit.legsJson which carries per-leg sourceIds). Accumulate:
 *
 *   per_source.profit_eur += realizedProfit × (1 / numContributingSources)
 *   per_source.staked_eur += stakeAmount × (1 / numContributingSources)
 *
 * Then compute each source's ROI = profit / staked, and map it through
 * a tanh squashing function to a [0, 1] weight:
 *
 *   profit_score = 0.5 + 0.5 × tanh(roi × scale)
 *
 * Where `scale` (default 4.0) controls how aggressively ROI translates
 * to weight. A source with ROI=+25% gets ~0.96; ROI=0 gets 0.5;
 * ROI=−25% gets ~0.04.
 *
 * This is exponential moving average-friendly: we combine the latest
 * profit_score with the previous weight via 70/30 (favor history to
 * avoid overreacting to one bad day):
 *
 *   new_profit_weight = 0.7 × old_weight + 0.3 × profit_score
 *
 * The final weight is then blended with the accuracy-based weight from
 * the existing feedback loop:
 *
 *   final_weight = 0.5 × accuracy_weight + 0.5 × new_profit_weight
 *
 * This runs INSIDE the existing feedback loop, AFTER the accuracy update,
 * so both signals compose.
 *
 * The blend ratio (0.5/0.5) is configurable via env vars:
 *   PROFIT_ML_ACCURACY_BLEND (default 0.5)
 *   PROFIT_ML_PROFIT_BLEND   (default 0.5)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { db } from "@/lib/db";
import { ENGINE_CONFIG } from "@/lib/config";

// ──────────────────────────────────────────────────────────────────────────────
// Config
// ──────────────────────────────────────────────────────────────────────────────

const ACCURACY_BLEND = Number(process.env.PROFIT_ML_ACCURACY_BLEND ?? 0.5);
const PROFIT_BLEND = Number(process.env.PROFIT_ML_PROFIT_BLEND ?? 0.5);
/** How aggressively ROI translates to weight (higher = sharper). */
const ROI_SCALE = Number(process.env.PROFIT_ML_ROI_SCALE ?? 4.0);
/** EMA factor — higher = more weight on the new profit_score. */
const EMA_ALPHA = Number(process.env.PROFIT_ML_EMA_ALPHA ?? 0.3);
/** Window of settled stakes to look back over (default 90 days). */
const LOOKBACK_DAYS = Number(process.env.PROFIT_ML_LOOKBACK_DAYS ?? 90);
/** Minimum samples before profit-driven adjustment kicks in. */
const MIN_SAMPLES = Number(process.env.PROFIT_ML_MIN_SAMPLES ?? 20);

// ──────────────────────────────────────────────────────────────────────────────
// Math helpers
// ──────────────────────────────────────────────────────────────────────────────

/** Numerically-stable tanh. */
function tanh(x: number): number {
  if (x > 20) return 1;
  if (x < -20) return -1;
  const e2 = Math.exp(2 * x);
  return (e2 - 1) / (e2 + 1);
}

/**
 * Map ROI ∈ (−∞, +∞) to a profit_score ∈ [0, 1] via tanh squashing.
 *
 *   ROI = +0.25 → score ≈ 0.96
 *   ROI =  0.00 → score = 0.50
 *   ROI = −0.25 → score ≈ 0.04
 *
 * This preserves sign (negative ROI → score < 0.5) and saturates so a
 * runaway winning source can't dominate beyond the SOURCE_MAX_WEIGHT cap.
 */
export function roiToProfitScore(roi: number, scale: number = ROI_SCALE): number {
  return 0.5 + 0.5 * tanh(roi * scale);
}

// ──────────────────────────────────────────────────────────────────────────────
// Per-source P&L attribution
// ──────────────────────────────────────────────────────────────────────────────

interface SourcePnlAttribution {
  sourceId: string;
  bets: number;
  stakedEur: number;
  returnedEur: number;
  profitEur: number;
  roi: number;
}

/**
 * For every SETTLED StakeLedger row in the lookback window, attribute its
 * realized P&L to the sources that contributed to the parlay's legs.
 *
 * Attribution is EQUAL per contributing source — if 3 sources each backed
 * a leg in a 4-leg parlay, each gets 1/3 of the profit/loss. This is a
 * conservative simplification; a more sophisticated version would weight
 * by per-leg probability contribution, but equal attribution is robust
 * and avoids over-claiming precision we don't have.
 *
 * The parlay's leg→source mapping is read from PickAudit.legsJson, which
 * is a JSON-encoded array of leg objects each carrying a `sources` array.
 */
export async function computePerSourcePnl(opts?: {
  sinceDate?: string;
}): Promise<SourcePnlAttribution[]> {
  const sinceDate =
    opts?.sinceDate ??
    new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

  // Load settled stakes in the window
  const settled = await db.stakeLedger.findMany({
    where: {
      status: "settled",
      matchDate: { gte: sinceDate },
      pickAuditId: { not: null },
    },
    select: {
      stakeAmount: true,
      actualReturn: true,
      won: true,
      pickAuditId: true,
    },
  });

  if (settled.length === 0) return [];

  // Batch-load the PickAudit legsJson for all referenced audits
  const auditIds = Array.from(
    new Set(settled.map((s) => s.pickAuditId).filter(Boolean) as string[])
  );
  const audits: Array<{ id: string; legsJson: string }> = auditIds.length > 0
    ? await db.pickAudit.findMany({
        where: { id: { in: auditIds } },
        select: { id: true, legsJson: true },
      })
    : [];
  const auditById = new Map<string, { id: string; legsJson: string }>(
    audits.map((a) => [a.id, a])
  );

  // Per-source accumulators
  const perSource = new Map<string, {
    bets: number;
    staked: number;
    returned: number;
  }>();

  for (const s of settled) {
    const audit = s.pickAuditId ? auditById.get(s.pickAuditId) : null;
    if (!audit?.legsJson) continue;
    let sourceIds: string[] = [];
    try {
      const legs = JSON.parse(audit.legsJson) as Array<{
        sources?: Array<{ sourceId?: string }>;
      }>;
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

    // Equal attribution
    const share = 1 / sourceIds.length;
    for (const sid of sourceIds) {
      const entry = perSource.get(sid) ?? { bets: 0, staked: 0, returned: 0 };
      entry.bets++;
      entry.staked += s.stakeAmount * share;
      entry.returned += (s.actualReturn ?? 0) * share;
      perSource.set(sid, entry);
    }
  }

  return Array.from(perSource.entries()).map(([sourceId, e]) => {
    const profit = e.returned - e.staked;
    return {
      sourceId,
      bets: e.bets,
      stakedEur: e.staked,
      returnedEur: e.returned,
      profitEur: profit,
      roi: e.staked > 0 ? profit / e.staked : 0,
    };
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// Weight update — runs inside the feedback loop after accuracy updates
// ──────────────────────────────────────────────────────────────────────────────

export interface ProfitMlResult {
  sourcesEvaluated: number;
  sourcesAdjusted: number;
  avgWeightDelta: number;
  skippedReason: string | null;
  details: Array<{
    sourceId: string;
    sourceName: string;
    bets: number;
    roi: number;
    profitScore: number;
    oldWeight: number;
    newWeight: number;
    delta: number;
  }>;
}

/**
 * Adjust each source's weight based on its realized P&L attribution.
 *
 * Should be called AFTER the existing accuracy-based weight update in
 * `feedback.ts` — that update sets the "accuracy_weight" we then blend
 * with our "profit_weight".
 *
 * If fewer than MIN_SAMPLES settled bets exist in the lookback window,
 * this is a no-op (we don't have enough signal to override the accuracy
 * weight yet).
 */
export async function applyProfitDrivenWeightAdjustment(): Promise<ProfitMlResult> {
  const attributions = await computePerSourcePnl();

  if (attributions.length === 0) {
    return {
      sourcesEvaluated: 0,
      sourcesAdjusted: 0,
      avgWeightDelta: 0,
      skippedReason: `No settled stakes with pickAudit links in the last ${LOOKBACK_DAYS} days.`,
      details: [],
    };
  }

  // Filter to sources with enough samples
  const qualified = attributions.filter((a) => a.bets >= MIN_SAMPLES);
  if (qualified.length === 0) {
    return {
      sourcesEvaluated: attributions.length,
      sourcesAdjusted: 0,
      avgWeightDelta: 0,
      skippedReason: `Fewer than ${MIN_SAMPLES} bets per source — not enough signal to adjust weights.`,
      details: [],
    };
  }

  // Hydrate source names + current weights. legsJson may carry either
  // source.id (cuid, new engine) or source.name (legacy entries) in the
  // `sourceId` slot — look up by both.
  const sourceIds = qualified.map((a) => a.sourceId);
  const sources: Array<{ id: string; name: string; displayName: string; weight: number }> =
    await db.source.findMany({
      where: { OR: [{ id: { in: sourceIds } }, { name: { in: sourceIds } }] },
      select: { id: true, name: true, displayName: true, weight: true },
    });
  // Map by both id and name so we can resolve either form
  const sourceById = new Map<string, { id: string; name: string; displayName: string; weight: number }>();
  for (const s of sources) {
    sourceById.set(s.id, s);
    sourceById.set(s.name, s);
  }

  const details: ProfitMlResult["details"] = [];
  let totalDelta = 0;
  let adjustedCount = 0;

  for (const attr of qualified) {
    const source = sourceById.get(attr.sourceId);
    if (!source) continue;

    const oldWeight = source.weight;
    const profitScore = roiToProfitScore(attr.roi);

    // EMA update: new_profit_weight = (1-α) × old + α × profit_score
    const profitWeight = (1 - EMA_ALPHA) * oldWeight + EMA_ALPHA * profitScore;

    // Blend with current weight (which is the accuracy-updated weight from
    // the feedback loop's earlier pass): the accuracy_weight IS oldWeight
    // here, so the blend becomes:
    //   final = ACCURACY_BLEND × oldWeight + PROFIT_BLEND × profitWeight
    const blended =
      ACCURACY_BLEND * oldWeight + PROFIT_BLEND * profitWeight;

    // Clamp to engine bounds
    const newWeight = Math.max(
      ENGINE_CONFIG.SOURCE_MIN_WEIGHT,
      Math.min(ENGINE_CONFIG.SOURCE_MAX_WEIGHT, blended)
    );

    const delta = newWeight - oldWeight;

    // Persist — only update if delta is material (avoid floating-point churn)
    if (Math.abs(delta) > 0.001) {
      await db.source.update({
        where: { id: source.id },
        data: { weight: newWeight },
      });
      adjustedCount++;
      totalDelta += delta;
    }

    details.push({
      sourceId: source.id,
      sourceName: source.displayName || source.name,
      bets: attr.bets,
      roi: attr.roi,
      profitScore,
      oldWeight,
      newWeight,
      delta,
    });
  }

  // Sort by absolute delta for visibility
  details.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  // Persist ML state for the dashboard
  const avgDelta = adjustedCount > 0 ? totalDelta / adjustedCount : 0;
  await db.modelState.upsert({
    where: { key: "profit_ml_last_run" },
    create: {
      key: "profit_ml_last_run",
      value: Date.now(),
      notes: `Profit-driven ML weight adjustment. Evaluated ${attributions.length} sources, adjusted ${adjustedCount}.`,
    },
    update: {
      value: Date.now(),
      notes: `Profit-driven ML weight adjustment. Evaluated ${attributions.length} sources, adjusted ${adjustedCount}.`,
    },
  });
  await db.modelState.upsert({
    where: { key: "profit_ml_sources_adjusted" },
    create: { key: "profit_ml_sources_adjusted", value: adjustedCount },
    update: { key: "profit_ml_sources_adjusted", value: adjustedCount },
  });
  await db.modelState.upsert({
    where: { key: "profit_ml_avg_delta" },
    create: { key: "profit_ml_avg_delta", value: avgDelta },
    update: { key: "profit_ml_avg_delta", value: avgDelta },
  });

  return {
    sourcesEvaluated: attributions.length,
    sourcesAdjusted: adjustedCount,
    avgWeightDelta: avgDelta,
    skippedReason: null,
    details,
  };
}
