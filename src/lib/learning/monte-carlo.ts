/**
 * Monte Carlo Ruin Simulator
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs N simulated bet sequences to forecast the bankroll's expected drawdown
 * distribution and probability of "practical ruin" (drawdown > 50%).
 *
 * WHY: A 53%-strike sharp should expect a ~22-unit drawdown over 1,000 bets
 * (Pinnacle/Buchdahl Monte Carlo). Full Kelly can produce 35%+ drawdowns.
 * This simulator lets the operator SEE the expected drawdown before it
 * happens, and tune the Kelly fraction / per-bet cap accordingly.
 *
 * Inputs:
 *   - winProbability:    model's average calibrated probability of winning a bet
 *   - averageOdds:       average decimal odds the system bets at (post line-shopping)
 *   - kellyFraction:     fractional Kelly in use (0.25 = quarter-Kelly)
 *   - perBetCap:         max stake as a fraction of bankroll (e.g. 0.03 = 3%)
 *   - bankroll:          starting bankroll (€)
 *   - bets:              number of bets to simulate
 *   - simulations:       number of Monte Carlo paths (default 10,000)
 *
 * Outputs:
 *   - medianMaxDrawdownPct:    median (across all sims) of the max drawdown %
 *   - meanMaxDrawdownPct:      mean of the max drawdown %
 *   - p10MaxDrawdownPct:       10th percentile (best-case) max drawdown
 *   - p90MaxDrawdownPct:       90th percentile (worst-case) max drawdown
 *   - practicalRuinProbability: P(max drawdown > 50%)
 *   - medianFinalBankroll:     median bankroll after `bets` bets
 *   - p10FinalBankroll:        10th percentile bankroll (worst-case path)
 *   - p90FinalBankroll:        90th percentile bankroll (best-case path)
 *   - expectedGrowthPerBet:    log-growth rate per bet
 *   - samplePath:              one representative path for charting
 */

export interface MonteCarloInput {
  winProbability: number;     // 0..1
  averageOdds: number;        // decimal, e.g. 2.10
  kellyFraction: number;      // 0.25 = quarter-Kelly
  perBetCap: number;          // 0.03 = 3% of bankroll max per bet
  bankroll: number;           // starting bankroll (€)
  bets: number;               // bets to simulate
  simulations?: number;       // default 10,000
  seed?: number;              // for reproducibility
}

export interface MonteCarloResult {
  medianMaxDrawdownPct: number;
  meanMaxDrawdownPct: number;
  p10MaxDrawdownPct: number;
  p90MaxDrawdownPct: number;
  practicalRuinProbability: number;
  medianFinalBankroll: number;
  p10FinalBankroll: number;
  p90FinalBankroll: number;
  expectedGrowthPerBet: number;
  samplePath: Array<{ bet: number; bankroll: number; peak: number }>;
  inputs: MonteCarloInput;
}

/**
 * Run a Monte Carlo simulation of `bets` bets, `simulations` times.
 * Each simulation:
 *   1. Starts with bankroll = input.bankroll
 *   2. For each bet:
 *      - Compute Kelly stake = kellyFraction × (p × b - q) / b  ×  bankroll
 *      - Cap stake at perBetCap × bankroll
 *      - Draw a Bernoulli(p) trial:
 *          win  → bankroll += stake × (odds - 1)
 *          loss → bankroll -= stake
 *      - Track peak bankroll (for drawdown)
 *   3. Record max drawdown and final bankroll
 *
 * Returns aggregate statistics across all simulations.
 */
export function runMonteCarlo(input: MonteCarloInput): MonteCarloResult {
  const simulations = input.simulations ?? 10_000;
  const p = clampProb(input.winProbability);
  const q = 1 - p;
  const b = Math.max(0.01, input.averageOdds - 1); // net odds (profit per unit staked)
  const kellyFrac = clamp(input.kellyFraction, 0, 1);
  const cap = clamp(input.perBetCap, 0, 1);

  // Full Kelly fraction: f = (p*b - q) / b. Apply the fractional multiplier.
  const fullKelly = (p * b - q) / b;
  const stakeFraction = Math.max(0, Math.min(cap, kellyFrac * fullKelly));

  // Expected log-growth per bet (Kelly criterion):
  //   g = p × ln(1 + stakeFrac × b) + q × ln(1 - stakeFrac)
  const expectedGrowthPerBet =
    p * Math.log(1 + stakeFraction * b) + q * Math.log(1 - stakeFraction);

  const rng = mulberry32(input.seed ?? 0x9e3779b9);

  const maxDrawdowns: number[] = new Array(simulations);
  const finalBankrolls: number[] = new Array(simulations);
  let samplePath: Array<{ bet: number; bankroll: number; peak: number }> = [];

  for (let s = 0; s < simulations; s++) {
    let bankroll = input.bankroll;
    let peak = input.bankroll;
    let maxDrawdown = 0;
    const path: Array<{ bet: number; bankroll: number; peak: number }> = [];

    for (let i = 0; i < input.bets; i++) {
      const stake = bankroll * stakeFraction;
      const won = rng() < p;
      if (won) {
        bankroll += stake * b;
      } else {
        bankroll -= stake;
      }
      if (bankroll > peak) peak = bankroll;
      const dd = peak > 0 ? (peak - bankroll) / peak : 0;
      if (dd > maxDrawdown) maxDrawdown = dd;
      // Sample path: keep only the first simulation
      if (s === 0) {
        path.push({ bet: i + 1, bankroll, peak });
      }
    }

    maxDrawdowns[s] = maxDrawdown;
    finalBankrolls[s] = bankroll;
    if (s === 0) samplePath = path;
  }

  maxDrawdowns.sort((a, b2) => a - b2);
  finalBankrolls.sort((a, b2) => a - b2);

  const practicalRuinProbability =
    maxDrawdowns.filter((d) => d > 0.5).length / simulations;

  return {
    medianMaxDrawdownPct: percentile(maxDrawdowns, 0.50),
    meanMaxDrawdownPct: mean(maxDrawdowns),
    p10MaxDrawdownPct: percentile(maxDrawdowns, 0.10),
    p90MaxDrawdownPct: percentile(maxDrawdowns, 0.90),
    practicalRuinProbability,
    medianFinalBankroll: percentile(finalBankrolls, 0.50),
    p10FinalBankroll: percentile(finalBankrolls, 0.10),
    p90FinalBankroll: percentile(finalBankrolls, 0.90),
    expectedGrowthPerBet,
    samplePath,
    inputs: input,
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function clampProb(p: number): number {
  return Math.max(0.001, Math.min(0.999, p));
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function percentile(sortedXs: number[], p: number): number {
  if (sortedXs.length === 0) return 0;
  const idx = Math.floor(p * (sortedXs.length - 1));
  return sortedXs[idx];
}

/** Mulberry32 — small, fast, deterministic PRNG. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Convenience: derive inputs from bankroll history ─────────────────────────

/**
 * Derive a MonteCarloInput from the system's recent performance.
 *
 * Reads the last N settled stakes to compute:
 *   - average win probability (uses mlAdjustedProbability from PickAudit)
 *   - average odds (combined odds across settled stakes)
 *   - current bankroll
 *
 * Then plugs in the system's configured Kelly fraction + per-bet cap.
 */
export async function deriveInputFromHistory(opts: {
  bankroll: number;
  kellyFraction: number;
  perBetCap: number;
  bets: number;
  simulations?: number;
}): Promise<MonteCarloInput | null> {
  // Lazy import to avoid pulling Prisma into the pure-math path
  const { db } = await import("@/lib/db");

  const settled = await db.stakeLedger.findMany({
    where: { status: "settled" },
    select: {
      stakeAmount: true,
      combinedOdds: true,
      actualReturn: true,
      pickAuditId: true,
    },
    orderBy: { settledAt: "desc" },
    take: 200,
  });

  if (settled.length < 20) {
    return null; // not enough data
  }

  // Hydrate probabilities from PickAudit
  const auditIds = settled
    .map((s) => s.pickAuditId)
    .filter((id): id is string => !!id);
  const audits = auditIds.length > 0
    ? await db.pickAudit.findMany({
        where: { id: { in: auditIds } },
        select: { id: true, combinedProbability: true, mlAdjustedProbability: true },
      })
    : [];
  const probById = new Map<string, number>();
  for (const a of audits) {
    probById.set(a.id, a.mlAdjustedProbability ?? a.combinedProbability ?? 0.5);
  }

  // Compute average probability + odds
  let probSum = 0;
  let probN = 0;
  let oddsSum = 0;
  for (const s of settled) {
    if (s.pickAuditId) {
      const p = probById.get(s.pickAuditId);
      if (typeof p === "number") {
        probSum += p;
        probN++;
      }
    }
    oddsSum += s.combinedOdds;
  }

  const winProbability = probN > 0 ? probSum / probN : 0.5;
  const averageOdds = settled.length > 0 ? oddsSum / settled.length : 2.0;

  return {
    winProbability,
    averageOdds,
    kellyFraction: opts.kellyFraction,
    perBetCap: opts.perBetCap,
    bankroll: opts.bankroll,
    bets: opts.bets,
    simulations: opts.simulations,
  };
}
