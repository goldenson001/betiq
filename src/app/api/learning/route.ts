/**
 * GET /api/learning            → summary of the self-learning model
 * GET /api/learning?retrain=1  → retrain now from all graded picks (also run by the daily cron)
 */

import { requireJobAccess } from "@/lib/admin/job-access";
import { NextRequest, NextResponse } from "next/server";
import { getOutcomeModel } from "@/lib/learning/outcome-model";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LABELS: Record<string, string> = {
  "1x2": "1X2 (1 / X / 2)",
  double_chance: "Double chance (1X / X2 / 12)",
  dnb: "Draw no bet",
  ou15: "Over/Under 1.5",
  ou25: "Over/Under 2.5",
  ou35: "Over/Under 3.5",
  btts: "Both teams to score",
  asian_handicap: "Asian handicap",
  correct_score: "Correct score",
  htft: "Half-time / Full-time",
  corners_ou: "Corners O/U",
  cards_ou: "Cards O/U",
};

async function run(req: NextRequest) {
  const retrain = new URL(req.url).searchParams.get("retrain") === "1";
  if (retrain) {
    const denied = await requireJobAccess(req);
    if (denied) return denied;
  }
  const model = await getOutcomeModel({ retrain });
  if (!model) {
    return NextResponse.json({ ok: false, message: "Learning model not available yet." });
  }
  const markets = Object.values(model.markets)
    .sort((a, b) => b.n - a.n)
    .map(m => ({
      market: m.market,
      label: LABELS[m.market] ?? m.market,
      picks: m.n,
      hitRate: m.hitRate,
      claimed: m.claimed,
      brierRaw: m.brierRaw,
      brierLearned: m.brierLearned,
      improvement: m.brierRaw > 0 ? Math.round((1 - m.brierLearned / m.brierRaw) * 1000) / 10 : 0,
      holdoutPicks: m.holdoutN,
      active: m.active,
      trust: m.trust,
      leaguesAdjusted: Object.keys(m.league).length,
      overconfident: m.overconfident,
    }));
  return NextResponse.json({
    ok: true,
    trainedAt: model.trainedAt,
    samples: model.samples,
    skipped: model.skipped,
    halfLifeDays: model.halfLifeDays,
    activeMarkets: markets.filter(m => m.active).length,
    markets,
  });
}

export const GET = run;
export const POST = run;
