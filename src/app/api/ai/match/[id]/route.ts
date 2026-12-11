/**
 * GET /api/ai/match/[id]               → cached Gemini analysis (if any)
 * GET /api/ai/match/[id]?generate=1    → create it if missing (match not started yet)
 * GET /api/ai/match/[id]?generate=1&refresh=1 → re-run (at most every 30 min)
 */

import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/ai/match-analysis";
import { geminiConfigured } from "@/lib/ai/gemini";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sp = new URL(req.url).searchParams;
  try {
    const { analysis, status } = await analyzeMatch(id, {
      generate: sp.get("generate") === "1",
      refresh: sp.get("refresh") === "1",
    });
    return NextResponse.json({ ok: true, configured: geminiConfigured(), status, analysis });
  } catch (err) {
    return NextResponse.json(
      { ok: false, configured: geminiConfigured(), error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}
