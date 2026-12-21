/**
 * POST /api/paper-trading/place
 * ─────────────────────────────────────────────────────────────────────────────
 * Trigger auto-placement of the model's top value bets for a given date.
 *
 * Query params:
 *   - date (optional, YYYY-MM-DD, defaults to Brussels today)
 *   - topN (optional, default 8)
 *   - maxExposure (optional, default 0.15 = 15%)
 *
 * This is the "place today's paper bets" button. Idempotent — calling it
 * twice on the same date only places NEW recommendations.
 *
 * Owner-gated: paper-trading P&L is real to the user, even if it's virtual
 * money — we don't expose this endpoint to non-owners.
 */
import { sameOriginPost } from "@/lib/admin/job-policy";
import { NextRequest, NextResponse } from "next/server";
import { autoPlaceTopBetsForDate } from "@/lib/audit/paper-trading";
import { requireOwner } from "@/lib/admin/auth";
import { brusselsDateString } from "@/lib/time/brussels";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!sameOriginPost(request.method, request.headers.get("origin"), request.url)) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  const { ok, response } = await requireOwner(request);
  if (!ok) return response;

  try {
    const url = new URL(request.url);
    const params = url.searchParams;
    const date = params.get("date") ?? brusselsDateString(new Date());
    const topN = params.get("topN") ? parseInt(params.get("topN")!, 10) : undefined;
    const maxExposure = params.get("maxExposure")
      ? parseFloat(params.get("maxExposure")!)
      : undefined;

    const result = await autoPlaceTopBetsForDate(date, { topN, maxExposure });

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    console.error("[/api/paper-trading/place] error:", err);
    return NextResponse.json(
      { ok: false, error: "Failed to auto-place bets", detail: String(err) },
      { status: 500 }
    );
  }
}

