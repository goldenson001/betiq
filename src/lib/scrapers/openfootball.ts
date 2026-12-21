/**
 * openfootball/football.json scraper — TRULY free, no-auth fixtures fallback.
 * ──────────────────────────────────────────────────────────────────────────
 * Source: https://github.com/openfootball/football.json
 *
 * Raw JSON files on GitHub for 26 leagues × 17 seasons. Public domain.
 * No API key, no rate limits, no auth, no registration.
 *
 * Role in BetIQ: SECONDARY fixture source. ESPN remains canonical, but when
 * ESPN rate-limits or returns 0 matches, openfootball confirms kickoffs +
 * final scores so the dashboard never goes empty. Also useful for backfilling
 * historical fixtures + scores for the walk-forward backtest harness.
 *
 * Pattern: mirrors the-odds-api.ts (no key needed, just HTTPS GET).
 *
 * League code mapping (openfootball filename → BetIQ league):
 *   en.1 → Premier League (England)
 *   en.2 → Championship (England)
 *   es.1 → La Liga (Spain)
 *   it.1 → Serie A (Italy)
 *   de.1 → Bundesliga (Germany)
 *   fr.1 → Ligue 1 (France)
 *   nl.1 → Eredivisie (Netherlands)
 *   pt.1 → Primeira Liga (Portugal)
 *   be.1 → First Division A (Belgium)
 *   tr.1 → Süper Lig (Turkey)
 *   gr.1 → Super League Greece (Greece)
 *   ch.1 → Swiss Super League (Switzerland)
 *   at.1 → Austrian Bundesliga (Austria)
 *   dk.1 → Danish Superliga (Denmark)
 *   se.1 → Allsvenskan (Sweden)
 *   no.1 → Eliteserien (Norway)
 *   fi.1 → Veikkausliiga (Finland)
 *   pl.1 → Ekstraklasa (Poland)
 *   cz.1 → Czech First League (Czech Republic)
 *
 * URL pattern:
 *   https://raw.githubusercontent.com/openfootball/football.json/master/<season>/<league>.json
 *
 *   where <season> = "2024-25" (current season), and <league> = "en.1", etc.
 *
 * The file contains a single JSON object with `matches: OpenFootballMatch[]`.
 * Each match has team1/team2 (full official names with FC suffix), date, time,
 * and an optional score object (empty for unscheduled/future matches).
 */

import type { ScrapeResult, ScrapedMatchData } from "@/lib/types";
import { emptyScrapeResult } from "./base";
import { normalizeTeam, makeExternalId, normalizeLeague } from "./normalize";

const SOURCE = "openfootball";
const GITHUB_BASE =
  "https://raw.githubusercontent.com/openfootball/football.json/master";

/**
 * League codes to fetch. Each entry maps an openfootball filename prefix to
 * a BetIQ league name + country (used for `ensureLeague()`).
 *
 * NOTE: openfootball uses 2-letter ISO country codes (en, es, it, de, fr, ...)
 * with a numeric suffix for division. We map these to the same league names
 * the other scrapers use, so deduplication via `ensureLeague(name)` works
 * correctly across sources.
 */
const LEAGUES: Array<{
  code: string; // openfootball filename prefix (e.g. "en.1")
  leagueName: string;
  country: string;
}> = [
  { code: "en.1", leagueName: "Premier League", country: "England" },
  { code: "en.2", leagueName: "Championship", country: "England" },
  { code: "en.3", leagueName: "League One", country: "England" },
  { code: "en.4", leagueName: "League Two", country: "England" },
  { code: "es.1", leagueName: "La Liga", country: "Spain" },
  { code: "it.1", leagueName: "Serie A", country: "Italy" },
  { code: "de.1", leagueName: "Bundesliga", country: "Germany" },
  { code: "de.2", leagueName: "2. Bundesliga", country: "Germany" },
  { code: "de.3", leagueName: "3. Liga", country: "Germany" },
  { code: "fr.1", leagueName: "Ligue 1", country: "France" },
  { code: "fr.2", leagueName: "Ligue 2", country: "France" },
  { code: "es.2", leagueName: "Segunda Division", country: "Spain" },
  { code: "it.2", leagueName: "Serie B", country: "Italy" },
  { code: "sco.1", leagueName: "Scottish Premiership", country: "Scotland" },
  { code: "nl.1", leagueName: "Eredivisie", country: "Netherlands" },
  { code: "pt.1", leagueName: "Primeira Liga", country: "Portugal" },
  { code: "be.1", leagueName: "First Division A", country: "Belgium" },
  { code: "tr.1", leagueName: "Süper Lig", country: "Turkey" },
  { code: "gr.1", leagueName: "Super League Greece", country: "Greece" },
  { code: "ch.1", leagueName: "Swiss Super League", country: "Switzerland" },
  { code: "at.1", leagueName: "Austrian Bundesliga", country: "Austria" },
  { code: "dk.1", leagueName: "Danish Superliga", country: "Denmark" },
  { code: "se.1", leagueName: "Allsvenskan", country: "Sweden" },
  { code: "no.1", leagueName: "Eliteserien", country: "Norway" },
  { code: "pl.1", leagueName: "Ekstraklasa", country: "Poland" },
  { code: "cz.1", leagueName: "Czech First League", country: "Czech Republic" },
];

/**
 * Compute the openfootball season string for a given calendar date.
 *
 * openfootball uses "YYYY-YY" format where YYYY is the year the season
 * started and YY is the year it ends (e.g. "2024-25" for the 2024/25 season).
 *
 * European seasons span two calendar years (Aug→May), so:
 *   - Jan→Jul: previous season (e.g. Jan 2025 = "2024-25")
 *   - Aug→Dec: current season (e.g. Sep 2024 = "2024-25")
 */
function openfootballSeason(date: Date): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth(); // 0=Jan, 7=Aug
  if (month >= 7) {
    // Aug-Dec: season starts this year
    const startYear = year;
    const endYear = (year + 1) % 100;
    const endYearStr = endYear < 10 ? `0${endYear}` : `${endYear}`;
    return `${startYear}-${endYearStr}`;
  } else {
    // Jan-Jul: season started last year
    const startYear = year - 1;
    const endYear = year % 100;
    const endYearStr = endYear < 10 ? `0${endYear}` : `${endYear}`;
    return `${startYear}-${endYearStr}`;
  }
}

interface OpenFootballMatch {
  round: string;
  date: string; // "YYYY-MM-DD"
  time?: string; // "HH:MM" — no timezone (treat as UTC for BetIQ)
  team1: string;
  team2: string;
  score?: {
    ht?: [number, number];
    ft?: [number, number];
  };
  // For unscheduled/future matches: score is the empty object {}
}

interface OpenFootballLeagueFile {
  name: string;
  matches: OpenFootballMatch[];
}

/**
 * Scrape openfootball/football.json for matches on a target date.
 *
 * Fetches all configured league files in parallel, filters matches by date,
 * and returns ScrapedMatchData[] with normalized team names + externalIds.
 *
 * This source does NOT provide odds or probabilities — only fixtures + scores.
 * The `prediction` field on each ScrapedMatchData is therefore minimal: it
 * just carries the score (when available) for backfill/backtest use cases.
 */
export async function scrapeOpenFootball(targetDate?: string): Promise<ScrapeResult> {
  const startedAt = new Date();
  const date = targetDate ?? new Date().toISOString().slice(0, 10);
  const season = openfootballSeason(new Date(date + "T12:00:00Z"));

  const matches: ScrapedMatchData[] = [];

  // Fetch all league files in parallel. Each fetch is independent; if one
  // league file is missing (404), we just skip it — the other leagues still
  // load. Promise.allSettled ensures one failure doesn't kill the scrape.
  const responses = await Promise.allSettled(
    LEAGUES.map(async (league) => {
      const url = `${GITHUB_BASE}/${season}/${league.code}.json`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        // 404 is common — openfootball doesn't have every league every season
        if (res.status !== 404) {
          throw new Error(`${league.code}: HTTP ${res.status}`);
        }
        return { league, data: null as OpenFootballLeagueFile | null };
      }
      return { league, data: (await res.json()) as OpenFootballLeagueFile };
    })
  );

  let validFeeds = 0;
  for (const r of responses) {
    if (r.status !== "fulfilled") continue;
    const { league, data } = r.value;
    if (!data || !Array.isArray(data.matches)) continue;
    validFeeds++;

    for (const m of data.matches) {
      if (!m.date || !m.team1 || !m.team2) continue;
      if (m.date !== date) continue;

      // Normalize team names so dedup matches ESPN/the-odds-api
      const homeNorm = normalizeTeam(m.team1);
      const awayNorm = normalizeTeam(m.team2);
      if (!homeNorm || !awayNorm) continue;
      const externalId = makeExternalId(date, homeNorm, awayNorm);

      // Build kickoff ISO — openfootball gives date + optional time (no tz).
      // Treat as UTC for BetIQ; the orchestrator will convert to Brussels tz.
      if (!m.time || !/^([01]\d|2[0-3]):[0-5]\d$/.test(m.time)) continue;
      const timeStr = m.time;
      const kickoffUtc = new Date(`${m.date}T${timeStr}:00Z`);
      const kickoffBrussels = kickoffUtc.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Brussels",
      });

      // Score (present for finished matches; empty object for unscheduled)
      const htHome = m.score?.ht?.[0];
      const htAway = m.score?.ht?.[1];

      matches.push({
        match: {
          externalId,
          matchDate: date,
          kickoffUtc,
          kickoffBrussels,
          leagueName: league.leagueName,
          country: league.country,
          homeTeam: homeNorm,
          awayTeam: awayNorm,
        },
        prediction: {
          // openfootball doesn't provide predictions or odds — minimal payload.
          // Score is included so the orchestrator can backfill finished matches.
          raw: {
            source: SOURCE,
            league: league.code,
            season,
            round: m.round,
            score: m.score ?? null,
          },
        },
      });
    }
  }

  return {
    source: SOURCE,
    matches,
    startedAt,
    finishedAt: new Date(),
    ...(validFeeds === 0 ? { error: "No valid OpenFootball league files for season" } : {}),
  };
}
