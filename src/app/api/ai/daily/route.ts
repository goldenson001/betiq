/**
 * GET /api/ai/daily — pre-analyses today's matches with Gemini (cron, once a day).
 * Matches with real bookmaker prices and the earliest kick-offs go first; it
 * stops before the time limit and skips matches already analysed. The rest
 * are analysed on demand when someone opens the match.
 */

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { analyzeMatch, AI_KEY_PREFIX } from "@/lib/ai/match-analysis";
import { geminiConfigured } from "@/lib/ai/gemini";
import { dedupeForDisplay } from "@/lib/dedupe-view";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BUDGET_MS = 240_000;
const MAX_MATCHES = 25;

export async function GET() {
  if (!geminiConfigured()) return NextResponse.json({ ok: false, message: "GEMINI_API_KEY is not set" });
  const started = Date.now();
  const date = brusselsDateString();
  const all = await db.match.findMany({
    where: { matchDate: date, status: "scheduled", kickoffUtc: { gt: new Date() } },
    select: { id: true, homeTeam: true, awayTeam: true, kickoffUtc: true, bestBookOddsJson: true, oddsJson: true, h2hJson: true, createdAt: true },
    orderBy: { kickoffUtc: "asc" },
  });
  const matches = dedupeForDisplay(all).kept
    .sort((a, b) => (b.bestBookOddsJson ? 1 : 0) - (a.bestBookOddsJson ? 1 : 0) || +a.kickoffUtc - +b.kickoffUtc);
  const done = new Set((await db.modelState.findMany({
    where: { key: { in: matches.map(m => AI_KEY_PREFIX + m.id) } }, select: { key: true },
  })).map(r => r.key.slice(AI_KEY_PREFIX.length)));

  const results: { match: string; status: string }[] = [];
  for (const m of matches) {
    if (results.length >= MAX_MATCHES || Date.now() - started > BUDGET_MS) break;
    if (done.has(m.id)) continue;
    try {
      const r = await analyzeMatch(m.id, { generate: true });
      results.push({ match: `${m.homeTeam} v ${m.awayTeam}`, status: r.status });
    } catch (err) {
      results.push({ match: `${m.homeTeam} v ${m.awayTeam}`, status: `error: ${err instanceof Error ? err.message.slice(0, 120) : "?"}` });
      if (/429|quota|RESOURCE_EXHAUSTED|rejected the API key/i.test(String(err))) break;
    }
  }
  return NextResponse.json({ ok: true, date, analysed: results.filter(r => r.status === "generated").length, alreadyDone: done.size, results });
}
