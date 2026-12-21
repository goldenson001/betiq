/**
 * GET /api/ai/match/[id]               → cached Gemini analysis (if any)
 * GET /api/ai/match/[id]?generate=1    → create it if missing (match not started yet)
 * GET /api/ai/match/[id]?generate=1&refresh=1 → re-run (at most every 30 min)
 */

import { requireJobAccess } from "@/lib/admin/job-access";
import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/ai/match-analysis";
import { geminiConfigured } from "@/lib/ai/gemini";
import { calibrateGemini, getGeminiModel } from "@/lib/ai/gemini-learning";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sp = new URL(req.url).searchParams;
  if (sp.get("generate") === "1" || sp.get("refresh") === "1") {
    const denied = await requireJobAccess(req);
    if (denied) return denied;
  }
  try {
    const { analysis, status } = await analyzeMatch(id, {
      generate: sp.get("generate") === "1",
      refresh: sp.get("refresh") === "1",
    });
    // Add Gemini's probability after its own learned correction (when active for that market).
    if (analysis) {
      const [model, m] = await Promise.all([
        getGeminiModel(),
        db.match.findUnique({ where: { id }, select: { homeTeam: true, awayTeam: true, oddsJson: true, bestBookOddsJson: true, leagueId: true } }),
      ]);
      const picks = analysis.picks.map(p => ({ ...p, calibrated: calibrateGemini(model, p, m) }));
      return NextResponse.json({ ok: true, configured: geminiConfigured(), status, analysis: { ...analysis, picks } });
    }
    return NextResponse.json({ ok: true, configured: geminiConfigured(), status, analysis });
  } catch (err) {
    return NextResponse.json(
      { ok: false, configured: geminiConfigured(), error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

export const GET = run;
export const POST = run;
