/**
 * GET /api/paper-trading/history
 * ─────────────────────────────────────────────────────────────────────────────
 * Returns daily P&L history from BankrollSnapshot (most recent first).
 *
 * Query params:
 *   - days (optional, default 90, max 365)
 *
 * Owner-gated.
 */
import { NextRequest, NextResponse } from "next/server";
import { getPnlHistory } from "@/lib/audit/paper-trading";
import { requireOwner } from "@/lib/admin/auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { ok, response } = await requireOwner(request);
  if (!ok) return response;

  try {
    const url = new URL(request.url);
    const days = parseInt(url.searchParams.get("days") ?? "90", 10);
    const history = await getPnlHistory({ days });
    return NextResponse.json({ ok: true, count: history.length, history });
  } catch (err) {
    console.error("[/api/paper-trading/history] error:", err);
    return NextResponse.json(
      { ok: false, error: "Failed to load P&L history", detail: String(err) },
      { status: 500 }
    );
  }
}
