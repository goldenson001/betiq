/**
 * GET /api/match/[id]
 * Returns a single match with all its predictions and raw source data.
 */

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getOutcomeModel, predView } from "@/lib/learning/outcome-model";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const model = await getOutcomeModel();
  const match = await db.match.findUnique({
    where: { id },
    include: {
      league: true,
      predictions: { orderBy: { confidence: "desc" } },
      rawPredictions: { include: { source: true } },
    },
  });
  if (!match) {
    return NextResponse.json({ ok: false, error: "Match not found" }, { status: 404 });
  }
  // Show real bookmaker odds where they exist (display only — DB unchanged).
  const view = { ...match, predictions: match.predictions.map((p) => ({ ...p, ...predView(p, match, model) })) };
  return NextResponse.json({ ok: true, match: view });
}
