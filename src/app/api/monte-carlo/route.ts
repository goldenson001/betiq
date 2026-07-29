/**
 * GET /api/monte-carlo
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs a Monte Carlo simulation of the system's future bankroll path. Returns
 * the expected drawdown distribution + probability of "practical ruin" (DD > 50%)
 * so the operator can see what's coming before it happens.
 *
 * Inputs are derived from the system's recent settled-bet history:
 *   - winProbability  = mean(mlAdjustedProbability) across last 200 settled bets
 *   - averageOdds     = mean(combinedOdds) across last 200 settled bets
 *   - kellyFraction   = system's configured Kelly fraction (default 0.25 = ¼-Kelly)
 *   - perBetCap       = system's configured per-bet cap (default 0.03 = 3%)
 *   - bankroll        = current bankroll
 *   - bets            = query param `bets` (default 1000)
 *   - simulations     = query param `simulations` (default 10000)
 *
 * Owner-gated.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/lib/admin/auth";
import { runMonteCarlo, deriveInputFromHistory, type MonteCarloResult } from "@/lib/learning/monte-carlo";
import { getBankrollState } from "@/lib/audit/bankroll";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const { ok, response } = await requireOwner(request);
  if (!ok) return response;

  try {
    const { searchParams } = new URL(request.url);
    const bets = Math.min(5000, Math.max(50, Number(searchParams.get("bets") ?? 1000)));
    const simulations = Math.min(50000, Math.max(100, Number(searchParams.get("simulations") ?? 10000)));
    // Override params (optional — useful for what-if analysis)
    const overrideWinProb = searchParams.get("winProb");
    const overrideOdds = searchParams.get("odds");
    const overrideKelly = searchParams.get("kelly");
    const overrideCap = searchParams.get("cap");

    const bankrollState = await getBankrollState();

    // System-configured Kelly fraction + per-bet cap (env-overridable)
    const kellyFraction = Number(process.env.KELLY_FRACTION_SINGLE ?? 0.25);
    const perBetCap = Number(process.env.KELLY_MAX_STAKE ?? 0.03);

    let input;
    if (overrideWinProb && overrideOdds) {
      input = {
        winProbability: Number(overrideWinProb),
        averageOdds: Number(overrideOdds),
        kellyFraction: overrideKelly ? Number(overrideKelly) : kellyFraction,
        perBetCap: overrideCap ? Number(overrideCap) : perBetCap,
        bankroll: bankrollState.bankroll,
        bets,
        simulations,
      };
    } else {
      input = await deriveInputFromHistory({
        bankroll: bankrollState.bankroll,
        kellyFraction: overrideKelly ? Number(overrideKelly) : kellyFraction,
        perBetCap: overrideCap ? Number(overrideCap) : perBetCap,
        bets,
        simulations,
      });
    }

    if (!input) {
      return NextResponse.json({
        ok: false,
        error: "Not enough settled bets to derive simulation inputs (need ≥20).",
      }, { status: 400 });
    }

    const result: MonteCarloResult = runMonteCarlo(input);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[/api/monte-carlo] error:", err);
    return NextResponse.json(
      { ok: false, error: "Failed to run Monte Carlo simulation", detail: String(err) },
      { status: 500 }
    );
  }
}
