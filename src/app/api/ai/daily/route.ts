/**
 * GET /api/ai/daily?date=YYYY-MM-DD — Gemini analyses the day's matches.
 *
 * Runs automatically right after every prediction update (/api/trigger) so
 * Gemini stays in sync with the rest of the site, plus a safety cron after
 * Google's daily quota reset. Matches are sent to Gemini 6 at a time (one
 * request per 6 matches) to stay within the free quota. If time runs out
 * before every match is done, the route calls itself again to continue
 * (up to 15 rounds). It stops when Gemini's quota is used up and records
 * that, so the site can say why some matches are missing.
 * Order: matches with real 1X2 prices first, earliest kick-off first.
 */

import { NextRequest, NextResponse, after } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { analyzeBatch, AI_KEY_PREFIX, AI_STATUS_KEY } from "@/lib/ai/match-analysis";
import { geminiConfigured, GeminiError } from "@/lib/ai/gemini";
import { dedupeForDisplay } from "@/lib/dedupe-view";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BUDGET_MS = 200_000;
const BATCH = 6;
const MAX_CHAIN = 15;

async function saveStatus(s: Record<string, unknown>) {
  await db.modelState.upsert({
    where: { key: AI_STATUS_KEY },
    create: { key: AI_STATUS_KEY, value: Date.now(), notes: JSON.stringify(s) },
    update: { value: Date.now(), notes: JSON.stringify(s) },
  });
}

export async function GET(req: NextRequest) {
  if (!geminiConfigured()) return NextResponse.json({ ok: false, message: "GEMINI_API_KEY is not set" });
  const url = new URL(req.url);
  const date = url.searchParams.get("date") ?? brusselsDateString();
  const chain = Number(url.searchParams.get("chain") ?? "0") || 0;
  const started = Date.now();

  const all = await db.match.findMany({
    where: { matchDate: date, status: "scheduled", kickoffUtc: { gt: new Date() } },
    select: {
      id: true, kickoffUtc: true, homeTeam: true, awayTeam: true, bestBookOddsJson: true, oddsJson: true,
      h2hJson: true, createdAt: true,
    },
    orderBy: { kickoffUtc: "asc" },
  });
  const kept = dedupeForDisplay(all).kept;
  const rank = (m: (typeof kept)[number]) => (m.oddsJson || m.bestBookOddsJson ? 0 : 1);
  const matches = [...kept].sort((a, b) => rank(a) - rank(b) || +a.kickoffUtc - +b.kickoffUtc);
  const done = new Set((await db.modelState.findMany({
    where: { key: { in: matches.map(m => AI_KEY_PREFIX + m.id) } }, select: { key: true },
  })).map(r => r.key.slice(AI_KEY_PREFIX.length)));
  const todo = matches.filter(m => !done.has(m.id));

  let analysed = 0;
  let errors = 0;
  let stopReason: string | null = null;
  let i = 0;
  while (i < todo.length) {
    if (Date.now() - started > BUDGET_MS) { stopReason = "time"; break; }
    const batch = todo.slice(i, i + BATCH);
    i += BATCH;
    const stopFor = (err: unknown) => {
      const status = err instanceof GeminiError ? err.status : undefined;
      return status === 429 ? "quota" : status === 503 ? "busy" : null;
    };
    const oneByOne = async (ms: typeof batch) => {
      for (const m of ms) {
        if (Date.now() - started > BUDGET_MS) return;
        try { analysed += (await analyzeBatch([m.id])).generated.length; }
        catch (e) { const s = stopFor(e); if (s) { stopReason = s; return; } errors++; }
      }
    };
    try {
      const r = await analyzeBatch(batch.map(m => m.id));
      analysed += r.generated.length;
      // Matches Gemini left out of a batch reply → retry them one by one.
      await oneByOne(batch.filter(m => !r.generated.includes(m.id) && !r.skipped.includes(m.id)));
    } catch (err) {
      const s = stopFor(err);
      if (s) { stopReason = s; break; }
      console.warn("[ai/daily] batch failed, retrying one by one:", err);
      // A bad/cut-off batch reply shouldn't lose 6 matches: retry each alone.
      await oneByOne(batch);
    }
    if (stopReason) break;
  }
  if (!stopReason && errors > 0) stopReason = "error";
  const remaining = Math.max(0, todo.length - analysed);

  await saveStatus({
    date, at: new Date().toISOString(), chain, analysed, remaining,
    total: matches.length, done: matches.length - remaining, stopReason, errors,
  });

  // Not finished and not blocked by Gemini → continue in a fresh request.
  if (remaining > 0 && (stopReason === "time" || (stopReason === "error" && analysed > 0)) && chain < MAX_CHAIN) {
    const next = `${url.origin}/api/ai/daily?date=${date}&chain=${chain + 1}`;
    after(async () => { try { await fetch(next, { cache: "no-store" }); } catch { /* next cron retries */ } });
  }
  return NextResponse.json({ ok: true, date, chain, analysed, remaining, total: matches.length, stopReason });
}
