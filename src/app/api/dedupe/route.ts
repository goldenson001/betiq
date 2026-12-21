/**
 * POST /api/dedupe
 * ───────────────
 * Manually triggers match deduplication. Useful as a one-time cleanup after
 * deploying the externalId-format fix — the user can hit this once to merge
 * existing duplicate Match rows immediately, without waiting for the next
 * pipeline run.
 *
 * Query params:
 *   - all=1  Scan ALL matches (default: only last 30 days)
 *
 * Returns the DedupeResult summary.
 */

import { requireJobAccess } from "@/lib/admin/job-access";
import { NextRequest, NextResponse } from "next/server";
import { dedupeMatches } from "@/lib/scrapers/dedupe";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const denied = await requireJobAccess(req);
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const scanAll = searchParams.get("all") === "1";

  try {
    const result = await dedupeMatches({
      limitToRecentDays: scanAll ? 0 : 30,
    });
    return NextResponse.json({
      ok: true,
      ...result,
      message:
        result.matchesDeleted > 0
          ? `Merged ${result.matchesDeleted} duplicate match(es). Refresh the dashboard — duplicate prediction cards are gone.`
          : "No duplicate matches found. Database is clean.",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, error: msg },
      { status: 500 }
    );
  }
}
