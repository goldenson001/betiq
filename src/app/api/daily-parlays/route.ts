/**
 * GET /api/daily-parlays?date=YYYY-MM-DD
 * Daily parlays built from the picks most likely to win (see
 * lib/daily-parlays/builder.ts) plus their record over the previous 14 days.
 * Read-only — nothing is written to the database.
 */

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { buildDailyParlays, type DPMatch } from "@/lib/daily-parlays/builder";
import { dedupeForDisplay } from "@/lib/dedupe-view";
import { getOutcomeModel } from "@/lib/learning/outcome-model";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HISTORY_DAYS = 14;

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const SELECT = {
  id: true, matchDate: true, kickoffUtc: true, kickoffBrussels: true,
  homeTeam: true, awayTeam: true, status: true, homeScore: true, awayScore: true,
  oddsJson: true, bestBookOddsJson: true, h2hJson: true, createdAt: true, leagueId: true,
  league: { select: { name: true } },
  predictions: {
    where: { market: { in: ["1x2", "double_chance", "ou25"] } },
    select: { market: true, selection: true, probability: true, coverage: true },
  },
} as const;

export async function GET(req: NextRequest) {
  const date = new URL(req.url).searchParams.get("date") ?? brusselsDateString();
  try {
    const today = (await db.match.findMany({
      where: { matchDate: date },
      select: SELECT,
      orderBy: { kickoffUtc: "asc" },
    })) as unknown as DPMatch[];
    // Win chances use the self-learning model where it has proven better than
    // the raw engine. Past days below are rebuilt WITHOUT it, so the track
    // record isn't flattered by a model that has already seen those results.
    const model = await getOutcomeModel();
    // One copy per fixture, so the same game can't appear twice in a parlay.
    const built = buildDailyParlays(date, dedupeForDisplay(today).kept, model);

    // Track record: rebuild the same parlays for the previous days (deterministic).
    const pastDates = Array.from({ length: HISTORY_DAYS }, (_, i) => shiftDate(date, -(i + 1)));
    const past = (await db.match.findMany({
      where: { matchDate: { in: pastDates } },
      select: SELECT,
    })) as unknown as DPMatch[];
    const byDate = new Map<string, DPMatch[]>();
    for (const m of past) {
      if (!byDate.has(m.matchDate)) byDate.set(m.matchDate, []);
      byDate.get(m.matchDate)!.push(m);
    }
    const record: Record<string, { won: number; lost: number; pending: number }> = {};
    const days: { date: string; results: { name: string; status: string; combinedOdds: number }[] }[] = [];
    for (const d of pastDates) {
      const ms = byDate.get(d);
      if (!ms || ms.length === 0) continue;
      const { parlays } = buildDailyParlays(d, dedupeForDisplay(ms).kept);
      if (parlays.length === 0) continue;
      days.push({ date: d, results: parlays.map(p => ({ name: p.name, status: p.status, combinedOdds: p.combinedOdds })) });
      for (const p of parlays) {
        record[p.name] ??= { won: 0, lost: 0, pending: 0 };
        record[p.name][p.status]++;
      }
    }

    return NextResponse.json({ ok: true, date, ...built, record, history: days });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
