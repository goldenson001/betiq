/**
 * GET /api/trigger
 * Manually triggers the full daily pipeline. Useful for testing or for
 * running on-demand outside the scheduled 00:00 Brussels window.
 *
 * Query params:
 *   - date=YYYY-MM-DD (optional — defaults to today Brussels)
 *   - phase=scrape|predict|parlays|feedback|snapshot|enrich|all (default: all)
 */

import { requireJobAccess, dispatchDailyAnalysis } from "@/lib/admin/job-access";
import { validDate } from "@/lib/admin/job-policy";
import { NextRequest, NextResponse, after } from "next/server";
import { runDailyPipeline } from "@/lib/scheduler/pipeline";
import { runAllScrapers } from "@/lib/scrapers/orchestrator";
import { generatePredictionsForDate } from "@/lib/prediction/engine";
import { buildAndPersistParlays } from "@/lib/confidence/engine";
import { runFeedbackLoopForUnprocessedDates } from "@/lib/learning/feedback";
import { snapshotOddsForDate } from "@/lib/learning/clv";
import { enrichMatchContext } from "@/lib/scheduler/enrich";
import { brusselsDateString } from "@/lib/time/brussels";
import { db } from "@/lib/db";
import { PrismaClientInitializationError } from "@prisma/client/runtime/library";

export const maxDuration = 300; // 5 min for pipeline runs
export const dynamic = "force-dynamic";

function friendlyError(err: unknown): { status: number; body: Record<string, unknown> } {
  const msg = err instanceof Error ? err.message : String(err);

  // Database not reachable / not configured
  if (
    err instanceof PrismaClientInitializationError ||
    msg.includes("connect") ||
    msg.includes("DATABASE_URL") ||
    msg.includes("Timed out fetching a connection")
  ) {
    return {
      status: 503,
      body: {
        ok: false,
        error: "Database connection failed.",
        
        hint:
          "Set DATABASE_URL in Vercel → Project → Settings → Environment Variables. " +
          "Use a PostgreSQL connection string (e.g. Neon, Supabase). SQLite is not supported on Vercel.",
      },
    };
  }

  // Schema not applied
  if (
    msg.includes("relation") ||
    msg.includes("no such table") ||
    msg.includes("does not exist") ||
    msg.includes("P2021")
  ) {
    return {
      status: 503,
      body: {
        ok: false,
        error: "Database schema not applied.",
        
        hint:
          "Run `npx prisma db push` against your DATABASE_URL from a local terminal, or use the prisma migrate CLI. The schema is in prisma/schema.prisma.",
      },
    };
  }

  return {
    status: 500,
    body: {
      ok: false,
      error: "Pipeline failed",
    },
  };
}

/**
 * Keep Gemini in sync: whenever predictions are (re)built, Gemini analyses
 * the same date right afterwards, in the background (lib/ai, /api/ai/daily).
 */
function syncGemini(date: string) {
  if (!process.env.GEMINI_API_KEY && !process.env.Gemini_api && !process.env.GOOGLE_API_KEY) return;
  after(async () => { try { await dispatchDailyAnalysis(date); } catch { /* cron retries */ } });
}

async function run(req: NextRequest) {
  const denied = await requireJobAccess(req);
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const date = searchParams.get("date") ?? brusselsDateString();
  const phase = searchParams.get("phase") ?? "all";
  // ── Force flag (admin-only escape hatch) ─────────────────────────────────
  // Default behavior is now idempotent: if predictions / parlays already
  // exist for the date, they are NOT overwritten (immutability guard — the
  // user wants picks to stay static after they're first displayed).
  //
  // Pass `?force=true` to bypass the guard and rebuild from scratch. This is
  // admin-only and should NEVER be used on a date whose matches have already
  // been played — it would wipe evaluation results (evaluated/correct/clv).
  // Safe to use before kickoff if you want to refresh picks after a scraper
  // bug fix or a source-weight recalibration.
  if (!validDate(date) || !["scrape", "predict", "parlays", "feedback", "snapshot", "enrich", "all"].includes(phase)) {
    return NextResponse.json({ ok: false, error: "Invalid date or phase" }, { status: 400 });
  }
  if (searchParams.get("force") === "true") {
    return NextResponse.json({ ok: false, error: "Destructive force rebuild disabled; preserve historical predictions." }, { status: 400 });
  }
  const force = false;

  try {
    if (phase === "scrape") {
      const result = await runAllScrapers(date, { force });
      return NextResponse.json({ ok: true, phase, date, force, result });
    }
    if (phase === "predict") {
      const result = await generatePredictionsForDate(date, { force });
      syncGemini(date);
      return NextResponse.json({ ok: true, phase, date, force, result });
    }
    if (phase === "parlays") {
      const result = await buildAndPersistParlays(date, { force });
      return NextResponse.json({ ok: true, phase, date, force, result });
    }
    if (phase === "feedback") {
      const result = await runFeedbackLoopForUnprocessedDates();
      // Also update last-run marker
      await db.modelState.upsert({
        where: { key: "last_feedback_run_date" },
        create: { key: "last_feedback_run_date", value: Number(Date.now()), notes: new Date().toISOString() },
        update: { value: Number(Date.now()), notes: new Date().toISOString() },
      });
      return NextResponse.json({ ok: true, phase, date, result });
    }
    // D1: snapshot phase — capture mid-day odds for steam-move detection
    if (phase === "snapshot") {
      const result = await snapshotOddsForDate(date);
      return NextResponse.json({ ok: true, phase, date, result });
    }
    // D3: enrich phase — fetch injuries + weather + extract best-book odds
    // for all of today's matches. Standalone trigger so the operator can
    // refresh enrichment data without re-running the full pipeline.
    if (phase === "enrich") {
      const result = await enrichMatchContext(date, { force });
      return NextResponse.json({ ok: true, phase, date, force, result });
    }
    // all
    const result = await runDailyPipeline(date, { force });
    // Update last-run marker
    await db.modelState.upsert({
      where: { key: "last_pipeline_run_date" },
      create: { key: "last_pipeline_run_date", value: parseFloat(date.replace(/-/g, "")), notes: date },
      update: { value: parseFloat(date.replace(/-/g, "")), notes: date },
    });
    syncGemini(date);
    return NextResponse.json({ ok: true, phase, date, force, result });
  } catch (err) {
    const { status, body } = friendlyError(err);
    return NextResponse.json(body, { status });
  }
}

export const GET = run;
export const POST = run;
