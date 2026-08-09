/**
 * Fast H2H-only fetcher for upcoming matches.
 *
 * Strategy:
 *   1. For each date that has upcoming matches missing H2H, fetch ESPN
 *      scoreboards across all leagues in parallel (one HTTP call per league).
 *   2. Build a team-pair → ESPN event ID map per date.
 *   3. For each upcoming match in DB, find the matching ESPN event ID by
 *      normalized team-name match.
 *   4. Fetch ESPN summary for that event, parse seasonseries → H2HSummary.
 *   5. Update Match.h2hJson directly.
 *
 * Idempotent: skips matches that already have h2hJson populated (unless
 * --overwrite is passed).
 *
 * Usage: npx tsx scripts/fetch-h2h-direct.ts [--days=30] [--overwrite] [--batch=12]
 */
import { PrismaClient } from "@prisma/client";
import { LEAGUES } from "@/lib/scrapers/espn";
import { normalizeTeam } from "@/lib/scrapers/normalize";

const prisma = new PrismaClient();
const DAYS = parseInt((process.argv.find((a) => a.startsWith("--days="))?.split("=")[1]) ?? "30", 10);
const OVERWRITE = process.argv.includes("--overwrite");
const BATCH_SIZE = parseInt((process.argv.find((a) => a.startsWith("--batch="))?.split("=")[1]) ?? "12", 10);

// ─── Types ────────────────────────────────────────────────────────────────────
interface H2HMatch {
  date: string | null;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  result: "home" | "away" | "draw";
}
interface H2HSummary {
  totalGames: number;
  homeWins: number;
  awayWins: number;
  draws: number;
  lastMatches: H2HMatch[];
}

interface UpcomingMatch {
  id: string;
  externalId: string;
  homeTeam: string;
  awayTeam: string;
  leagueId: string | null;
  kickoffUtc: Date;
  matchDate: string;
}

interface EspnEvent {
  id: string;
  date: string;
  homeName: string;
  awayName: string;
}

// ─── Parser (mirror of parseSeasonSeriesH2H in src/lib/scrapers/espn.ts) ─────
function parseSeasonSeriesH2H(seasonSeries: unknown): H2HSummary | null {
  if (!Array.isArray(seasonSeries) || seasonSeries.length === 0) return null;
  const h2hEntry = (seasonSeries as Array<Record<string, unknown>>).find(
    (e) => e && e.type === "head-to-head",
  );
  if (!h2hEntry) return null;
  const events = h2hEntry.events;
  if (!Array.isArray(events) || events.length === 0) return null;
  const matches: H2HMatch[] = [];
  let homeWins = 0, awayWins = 0, draws = 0;
  for (const game of events as Array<Record<string, unknown>>) {
    const competitors = game.competitors;
    if (!Array.isArray(competitors) || competitors.length < 2) continue;
    const homeC = (competitors as Array<Record<string, unknown>>).find((c) => c.homeAway === "home") ?? competitors[0];
    const awayC = (competitors as Array<Record<string, unknown>>).find((c) => c.homeAway === "away") ?? competitors[1];
    if (!homeC || !awayC) continue;
    const homeTeam = homeC.team as Record<string, unknown> | undefined;
    const awayTeam = awayC.team as Record<string, unknown> | undefined;
    const homeName = (homeTeam?.displayName as string) ?? (homeTeam?.shortDisplayName as string) ?? (homeTeam?.name as string) ?? (homeTeam?.abbreviation as string);
    const awayName = (awayTeam?.displayName as string) ?? (awayTeam?.shortDisplayName as string) ?? (awayTeam?.name as string) ?? (awayTeam?.abbreviation as string);
    if (!homeName || !awayName) continue;
    const homeScore = homeC.score != null ? parseInt(String(homeC.score), 10) : 0;
    const awayScore = awayC.score != null ? parseInt(String(awayC.score), 10) : 0;
    if (Number.isNaN(homeScore) || Number.isNaN(awayScore)) continue;
    let result: "home" | "away" | "draw";
    if (homeScore > awayScore) { result = "home"; homeWins++; }
    else if (awayScore > homeScore) { result = "away"; awayWins++; }
    else { result = "draw"; draws++; }
    matches.push({ date: (game.date as string) ?? null, homeTeam: homeName, awayTeam: awayName, homeScore, awayScore, result });
  }
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    if (!a.date) return 1;
    if (!b.date) return -1;
    return b.date.localeCompare(a.date);
  });
  return { totalGames: matches.length, homeWins, awayWins, draws, lastMatches: matches.slice(0, 10) };
}

// ─── ESPN scoreboard fetcher ──────────────────────────────────────────────────
async function fetchEspnScoreboard(code: string, dateCompact: string): Promise<EspnEvent[]> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${code}/scoreboard?dates=${dateCompact}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const json = await res.json() as Record<string, unknown>;
    const events = json.events;
    if (!Array.isArray(events)) return [];
    const out: EspnEvent[] = [];
    for (const ev of events as Array<Record<string, unknown>>) {
      const id = String(ev.id ?? "");
      const date = String(ev.date ?? "");
      const comp = (ev.competitions as Array<Record<string, unknown>> | undefined)?.[0];
      const comps = comp?.competitors as Array<Record<string, unknown>> | undefined;
      if (!comps || comps.length < 2) continue;
      const homeC = comps.find((c) => c.homeAway === "home") ?? comps[0];
      const awayC = comps.find((c) => c.homeAway === "away") ?? comps[1];
      const homeName = (homeC?.team as Record<string, unknown> | undefined)?.displayName as string | undefined;
      const awayName = (awayC?.team as Record<string, unknown> | undefined)?.displayName as string | undefined;
      if (!id || !homeName || !awayName) continue;
      out.push({ id, date, homeName, awayName });
    }
    return out;
  } catch {
    return [];
  }
}

// ─── ESPN summary fetcher (returns H2H only) ──────────────────────────────────
async function fetchH2HFromSummary(code: string, eventId: string): Promise<H2HSummary | null> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${code}/summary?event=${eventId}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const json = await res.json() as Record<string, unknown>;
    return parseSeasonSeriesH2H(json.seasonseries);
  } catch {
    return null;
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const now = new Date();
  const cutoff = new Date(now.getTime() + DAYS * 86400_000);
  console.log(`[fetch-h2h] mode: ${OVERWRITE ? "OVERWRITE" : "SKIP-EXISTING"}, days=${DAYS}, batch=${BATCH_SIZE}`);
  console.log(`[fetch-h2h] window: ${now.toISOString()} → ${cutoff.toISOString()}`);

  const matches: UpcomingMatch[] = await prisma.match.findMany({
    where: {
      kickoffUtc: { gt: now, lt: cutoff },
      ...(OVERWRITE ? {} : { h2hJson: null }),
    },
    select: { id: true, externalId: true, homeTeam: true, awayTeam: true, leagueId: true, kickoffUtc: true, matchDate: true },
    orderBy: { kickoffUtc: "asc" },
  });
  console.log(`[fetch-h2h] ${matches.length} upcoming matches need H2H fetch`);

  // Group by matchDate (YYYY-MM-DD) — ESPN scoreboard is queried by date.
  const byDate = new Map<string, UpcomingMatch[]>();
  for (const m of matches) {
    let arr = byDate.get(m.matchDate);
    if (!arr) { arr = []; byDate.set(m.matchDate, arr); }
    arr.push(m);
  }
  console.log(`[fetch-h2h] ${byDate.size} unique dates`);

  let processed = 0;
  let written = 0;
  let noEspnEvent = 0;   // no matching ESPN event for this match
  let noH2H = 0;         // ESPN returned no H2H for this event
  let errors = 0;
  const startMs = Date.now();

  for (const [dateStr, dayMatches] of Array.from(byDate.entries()).sort()) {
    const dateCompact = dateStr.replace(/-/g, "");
    // Step 1: fetch ESPN scoreboards for ALL leagues on this date in parallel.
    const scoreboardResults = await Promise.all(
      LEAGUES.map(async (l) => ({ code: l.code, events: await fetchEspnScoreboard(l.code, dateCompact) })),
    );
    // Index by normalized team-pair key (sorted), so we can match either direction.
    const eventByPair = new Map<string, { eventId: string; code: string }>();
    for (const { code, events } of scoreboardResults) {
      for (const e of events) {
        const h = normalizeTeam(e.homeName);
        const a = normalizeTeam(e.awayName);
        if (!h || !a) continue;
        const key = h < a ? `${h}|${a}` : `${a}|${h}`;
        // First match wins (don't overwrite if two leagues somehow have the same teams)
        if (!eventByPair.has(key)) eventByPair.set(key, { eventId: e.id, code });
      }
    }

    // Step 2: for each DB match on this date, find the ESPN event by team-pair match.
    const toFetch: { m: UpcomingMatch; eventId: string; code: string }[] = [];
    for (const m of dayMatches) {
      const h = normalizeTeam(m.homeTeam);
      const a = normalizeTeam(m.awayTeam);
      if (!h || !a) { noEspnEvent++; processed++; continue; }
      const key = h < a ? `${h}|${a}` : `${a}|${h}`;
      const hit = eventByPair.get(key);
      if (!hit) { noEspnEvent++; processed++; continue; }
      toFetch.push({ m, eventId: hit.eventId, code: hit.code });
    }

    if (toFetch.length === 0) {
      console.log(`[fetch-h2h] ${dateStr}: 0 ESPN matches found (noEspnEvent=${noEspnEvent})`);
      continue;
    }

    // Step 3: fetch H2H for each matched event in batches.
    for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
      const batch = toFetch.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (t) => ({ t, h2h: await fetchH2HFromSummary(t.code, t.eventId) })),
      );
      for (const { t, h2h } of results) {
        processed++;
        if (!h2h) { noH2H++; continue; }
        try {
          await prisma.match.update({
            where: { id: t.m.id },
            data: { h2hJson: JSON.stringify(h2h) },
          });
          written++;
        } catch {
          errors++;
        }
      }
    }

    const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
    console.log(`[fetch-h2h] ${dateStr}: matched=${toFetch.length} (total written=${written}, noEspnEvent=${noEspnEvent}, noH2H=${noH2H}) — ${elapsed}s elapsed`);
  }

  console.log(`\n[fetch-h2h] DONE`);
  console.log(`  processed:    ${processed}`);
  console.log(`  written:      ${written}`);
  console.log(`  noEspnEvent:  ${noEspnEvent}`);
  console.log(`  noH2H:        ${noH2H}`);
  console.log(`  errors:       ${errors}`);
}

main()
  .catch((e) => { console.error("[fetch-h2h] FATAL:", e); process.exit(1); })
  .finally(() => prisma.$disconnect());
