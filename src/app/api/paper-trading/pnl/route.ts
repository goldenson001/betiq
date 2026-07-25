/**
 * GET /api/paper-trading/pnl
 * ─────────────────────────────────────────────────────────────────────────────
 * Returns the full P&L summary for the paper-trading panel:
 *   - Current bankroll (€), peak, drawdown
 *   - Realized P&L (settled), unrealized (open), today's snapshot
 *   - Per-source P&L attribution (top 10 by absolute profit)
 *   - ML feedback status (last run, sources adjusted, avg delta)
 *
 * Owner-gated.
 */
import { NextRequest, NextResponse } from "next/server";
import { getPnlSummary } from "@/lib/audit/paper-trading";
import { requireOwner } from "@/lib/admin/auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { ok, response } = await requireOwner(request);
  if (!ok) return response;

  try {
    const summary = await getPnlSummary();
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error("[/api/paper-trading/pnl] error:", err);
    return NextResponse.json(
      { ok: false, error: "Failed to load P&L summary", detail: String(err) },
      { status: 500 }
    );
  }
}
