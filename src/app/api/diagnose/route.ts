/**
 * GET /api/diagnose
 * Surfaces runtime diagnostics — useful when the dashboard is broken on Vercel.
 * No secrets are exposed; only first/last 4 chars of DATABASE_URL.
 */

import { requireOwner } from "@/lib/admin/auth";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function GET(req: NextRequest) {
  const owner = await requireOwner(req);
  if (!owner.ok) return owner.response!;
  const startedAt = Date.now();
  const env: Record<string, string | boolean | undefined> = {
    NODE_ENV: process.env.NODE_ENV,
    TZ: process.env.TZ,
    PORT: process.env.PORT,
    DISABLE_SCHEDULER: process.env.DISABLE_SCHEDULER,
    DATABASE_URL_set: !!process.env.DATABASE_URL,
    NEXT_RUNTIME: process.env.NEXT_RUNTIME,
  };

  // Try a DB ping
  let dbState: "ok" | "error" | "pending";
  let dbError: string | undefined;
  let tableCount = 0;
  let matchCount = 0;
  let sourceCount = 0;
  try {
    sourceCount = await db.source.count();
    matchCount = await db.match.count();
    tableCount = 8; // expected by schema
    dbState = "ok";
  } catch (err) {
    dbState = "error";
    console.error("[diagnose] DB unavailable", err);
    dbError = "Database check failed";
  }

  return NextResponse.json({
    ok: dbState === "ok",
    runtime: {
      time: new Date().toISOString(),
      ms: Date.now() - startedAt,
      platform: "vercel" in process.env || !!process.env.VERCEL ? "vercel" : "other",
      vercelRegion: process.env.VERCEL_REGION,
    },
    env,
    database: {
      state: dbState,
      error: dbError,
      sourceCount,
      matchCount,
      expectedTables: tableCount,
    },
    nextSteps:
      dbState === "error"
        ? dbError && (dbError.includes("connect") || dbError.includes("DATABASE_URL"))
          ? "1) Create a PostgreSQL database (Neon: https://neon.tech, Supabase: https://supabase.com). 2) Copy its connection string. 3) Vercel → Project → Settings → Environment Variables → Add DATABASE_URL. 4) Redeploy."
          : dbError && (dbError.includes("relation") || dbError.includes("does not exist"))
            ? "Schema not applied. From a local terminal: `DATABASE_URL='your-pg-url' npx prisma db push`. Then visit /api/trigger?phase=all to populate matches."
            : "Unknown DB error. Check Vercel function logs."
        : "DB OK. If dashboard still shows no matches, run /api/trigger?phase=all to backfill today's data.",
  });
}
