/**
 * GET /api/stakes
 * ─────────────────────────────────────────────────────────────────────────────
 * Query the stake ledger — the source of truth for actual money P&L.
 *
 * Query params:
 *   - date / startDate / endDate / tier / status / limit  — ledger filters
 *   - aggregate=true                                       — per-tier ROI
 *   - segment=market|league|tier|month                    — per-segment ROI
 *     (returns one row per segment value, sorted by totalStaked desc)
 */
import { NextRequest, NextResponse } from "next/server";
import {
  getStakeLedger,
  aggregateStakeLedgerByTier,
  aggregateStakeLedgerBySegment,
  type SegmentDimension,
} from "@/lib/audit/stake-ledger";
import { requireOwner } from "@/lib/admin/auth";

export const dynamic = "force-dynamic";

const VALID_SEGMENTS: SegmentDimension[] = ["market", "league", "tier", "month"];

export async function GET(request: NextRequest) {
  // Owner-gate: stake ledger contains real-money P&L and bet history —
  // never exposed to non-owners. The 404 (not 401) is intentional so we
  // don't leak the endpoint's existence to scrapers.
  const { ok, response } = await requireOwner(request);
  if (!ok) return response;

  try {
    const url = new URL(request.url);
    const params = url.searchParams;

    const matchDate = params.get("date") ?? undefined;
    const startDate = params.get("startDate") ?? undefined;
    const endDate = params.get("endDate") ?? undefined;
    const tier = params.get("tier") ?? undefined;
    const status = params.get("status") ?? undefined;
    const limit = Math.min(500, parseInt(params.get("limit") ?? "100", 10));
    const aggregate = params.get("aggregate") === "true";
    const segment = params.get("segment") as SegmentDimension | null;

    // ── D3: Per-segment ROI review (strengths/weaknesses) ──────────────────
    if (segment) {
      if (!VALID_SEGMENTS.includes(segment)) {
        return NextResponse.json(
          { error: `Invalid segment. Must be one of: ${VALID_SEGMENTS.join(", ")}` },
          { status: 400 }
        );
      }
      const rows = await aggregateStakeLedgerBySegment({
        dimension: segment,
        startDate,
        endDate,
      });
      return NextResponse.json({
        mode: "segment",
        dimension: segment,
        startDate: startDate ?? null,
        endDate: endDate ?? null,
        segments: rows,
      });
    }

    if (aggregate) {
      const agg = await aggregateStakeLedgerByTier({ startDate, endDate });
      return NextResponse.json({
        mode: "aggregate",
        startDate: startDate ?? null,
        endDate: endDate ?? null,
        tiers: agg,
      });
    }

    const rows = await getStakeLedger({
      matchDate,
      startDate,
      endDate,
      tier,
      status,
      limit,
    });

    return NextResponse.json({
      mode: "detail",
      count: rows.length,
      stakes: rows,
    });
  } catch (err) {
    console.error("[/api/stakes] error:", err);
    return NextResponse.json(
      { error: "Failed to load stake ledger", detail: String(err) },
      { status: 500 }
    );
  }
}
