/**
 * POST /api/paper-trading/reset
 * ─────────────────────────────────────────────────────────────────────────────
 * Reset the paper-trading bankroll back to €1000. Wipes StakeLedger and
 * BankrollSnapshot. Does NOT touch Source weights, Predictions, or Parlays
 * — the ML state survives a bankroll reset.
 *
 * Owner-gated. Use with caution — there is no undo.
 */
import { sameOriginPost } from "@/lib/admin/job-policy";
import { NextRequest, NextResponse } from "next/server";
import { resetPaperBankroll } from "@/lib/audit/paper-trading";
import { requireOwner } from "@/lib/admin/auth";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!sameOriginPost(request.method, request.headers.get("origin"), request.url)) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  const { ok, response } = await requireOwner(request);
  if (!ok) return response;

  try {
    const result = await resetPaperBankroll();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[/api/paper-trading/reset] error:", err);
    return NextResponse.json(
      { ok: false, error: "Failed to reset bankroll", detail: String(err) },
      { status: 500 }
    );
  }
}
