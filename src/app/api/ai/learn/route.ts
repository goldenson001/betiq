/**
 * GET /api/ai/learn — retrains Gemini's learning model from its graded picks
 * (cron, nightly after results are in). Returns what it learned.
 */

import { requireJobAccess } from "@/lib/admin/job-access";
import { NextRequest, NextResponse } from "next/server";
import { getGeminiModel } from "@/lib/ai/gemini-learning";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function run(req: NextRequest) {
  const denied = await requireJobAccess(req);
  if (denied) return denied;

  const model = await getGeminiModel({ retrain: true });
  if (!model) return NextResponse.json({ ok: false, message: "Could not train the Gemini learning model." });
  return NextResponse.json({
    ok: true,
    trainedAt: model.trainedAt,
    samples: model.samples,
    activeCorrections: Object.values(model.markets).filter(m => m.active).map(m => m.market),
    perMarket: model.perMarket,
    lessons: model.lessons,
    mistakes: model.mistakes,
  });
}

export const GET = run;
export const POST = run;
