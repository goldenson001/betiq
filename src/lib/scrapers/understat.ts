/**
 * understat.com scraper — TRULY free, no-auth xG data + forecasts.
 * ──────────────────────────────────────────────────────────────────────────
 * Source: https://understat.com
 *
 * understat is the gold-standard free xG provider for the betting community.
 * Per-match xG / xGA / npxG / npxGA / ppda / deep / xpts for every team in
 * EPL, La Liga, Serie A, Bundesliga, Ligue 1, RFPL.
 *
 * No API key, no registration. Uses a PHP session cookie + AJAX-only header
 * check. Two-step fetch:
 *
 *   1. GET /league/<LEAGUE>/<YEAR> — warms up the PHPSESSID cookie
 *   2. GET /getLeagueData/<LEAGUE>/<YEAR> with the cookie + X-Requested-With
 *      header → returns 96KB gzipped JSON with teams + players + dates[]
 *
 * All numeric fields in the response are STRINGS (e.g. goals.h = "1") —
 * we parseFloat/parseInt everything.
 *
 * Role in BetIQ:
 *   1. TEAM_XG_HISTORY — per-team per-matchweek xG/xGA/npxG/npxGA/ppda/deep/
 *      xpts. Persisted in the new `TeamXGHistory` table. Used as a Bayesian
 *      prior on Poisson λ_h, λ_a (replacing the weaker hand-rolled
 *      "expected goals from 1X2 implied prob" prior).
 *   2. UNDERSTAT_FORECAST — understat's own per-match {w, d, l} probability
 *      triple. Becomes a 4th tipster source in the ensemble (RawPrediction
 *      row with source="understat"). The forecast comes from understat's xG
 *      model — often more accurate than tipster consensus.
 *
 * Quirks:
 *   - Server returns Content-Encoding: gzip even when client didn't request
 *     it. Node 18+ fetch() auto-decodes, so we're fine — but if you switch
 *     to a lower-level HTTP client you MUST handle gzip manually.
 *   - datetime fields have NO timezone (UK local time). Treat as UTC for
 *     BetIQ — the orchestrator converts to Brussels tz.
 *   - League codes: EPL, La_Liga, Serie_A, Bundesliga, Ligue_1, RFPL.
 *     Year is the season START year (e.g. 2024 = 2024/25 season).
 */

import { db } from "@/lib/db";
import type { ScrapeResult, ScrapedMatchData } from "@/lib/types";
import { emptyScrapeResult } from "./base";
import { normalizeTeam, makeExternalId } from "./normalize";

const SOURCE = "understat";
const BASE = "https://understat.com";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/**
 * Leagues understat covers. Each entry maps an understat league code to a
 * BetIQ league name + country, so the orchestrator's `ensureLeague()` can
 * deduplicate matches across sources.
 */
const LEAGUES: Array<{
  code: string; // understat code: "EPL", "La_Liga", "Serie_A", "Bundesliga", "Ligue_1", "RFPL"
  leagueName: string;
  country: string;
}> = [
  { code: "EPL", leagueName: "Premier League", country: "England" },
  { code: "La_Liga", leagueName: "La Liga", country: "Spain" },
  { code: "Serie_A", leagueName: "Serie A", country: "Italy" },
  { code: "Bundesliga", leagueName: "Bundesliga", country: "Germany" },
  { code: "Ligue_1", leagueName: "Ligue 1", country: "France" },
  // RFPL (Russian Premier League) omitted — sanctions-related data is
  // unreliable. Re-enable when understat resumes consistent coverage.
];

// ──────────────────────────────────────────────────────────────────────────────
// understat response types — all numeric fields are STRINGS (must parse)
// ──────────────────────────────────────────────────────────────────────────────

interface UnderstatTeamHistoryEntry {
  h_a: "h" | "a";
  xG: string;
  xGA: string;
  npxG: string;
  npxGA: string;
  ppda: { att: string; def: string };
  ppda_allowed: { att: string; def: string };
  deep: string;
  deep_allowed: string;
  scored: string;
  missed: string; // goals conceded
  xpts: string;
  result: "w" | "d" | "l";
  date: string; // "YYYY-MM-DD HH:MM:SS" UK local
  wins: string;
  draws: string;
  loses: string;
  pts: string;
  npxGD: string;
}

interface UnderstatTeam {
  id: string;
  title: string;
  history: UnderstatTeamHistoryEntry[];
}

interface UnderstatMatchTeam {
  id: string;
  title: string;
  short_title: string;
}

interface UnderstatMatch {
  id: string;
  isResult: boolean;
  h: UnderstatMatchTeam;
  a: UnderstatMatchTeam;
  goals: { h: string; a: string };
  xG: { h: string; a: string };
  datetime: string; // "YYYY-MM-DD HH:MM:SS" UK local
  forecast: { w: string; d: string; l: string };
}

interface UnderstatResponse {
  teams: { [teamId: string]: UnderstatTeam };
  players: unknown[];
  dates: UnderstatMatch[];
}

/**
 * Determine the understat season start year for a given date.
 *
 * understat uses season START year (e.g. 2024 = 2024/25 season).
 * European seasons span two calendar years (Aug→May), so:
 *   - Jan→Jul: previous season started (e.g. Feb 2025 → 2024)
 *   - Aug→Dec: current season started (e.g. Sep 2024 → 2024)
 */
function understatYear(date: Date): number {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth(); // 0=Jan, 7=Aug
  return month >= 7 ? year : year - 1;
}

/**
 * Warm up the understat session by fetching the league page (sets PHPSESSID
 * cookie) and return the cookies for the subsequent AJAX call.
 *
 * Returns a cookie header string like "PHPSESSID=xxx; UID=yyy".
 */
async function warmupSession(leagueCode: string, year: number): Promise<string> {
  const url = `${BASE}/league/${leagueCode}/${year}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
  });
  if (!res.ok) {
    throw new Error(`understat warmup ${leagueCode}/${year}: HTTP ${res.status}`);
  }
  // Drain the body so the connection can be reused
  await res.text();
  // Parse Set-Cookie headers
  const setCookie = res.headers.getSetCookie?.() ?? [];
  if (setCookie.length === 0) return "";
  // Each Set-Cookie looks like "PHPSESSID=xxx; path=/; HttpOnly"
  return setCookie.map((c) => c.split(";")[0]).join("; ");
}

/**
 * Fetch league data from understat. Two-step flow:
 *   1. Warm up session (sets PHPSESSID cookie)
 *   2. AJAX call to /getLeagueData with cookie + X-Requested-With header
 *
 * Returns the parsed UnderstatResponse (~538KB for EPL, 380 matches).
 */
async function fetchLeagueData(
  leagueCode: string,
  year: number
): Promise<UnderstatResponse> {
  const cookies = await warmupSession(leagueCode, year);
  const url = `${BASE}/getLeagueData/${leagueCode}/${year}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: {
      "User-Agent": USER_AGENT,
      Cookie: cookies,
      "X-Requested-With": "XMLHttpRequest",
      Referer: `${BASE}/league/${leagueCode}/${year}`,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Accept-Encoding": "gzip, deflate, br",
    },
  });
  if (!res.ok) {
    throw new Error(`understat getLeagueData ${leagueCode}/${year}: HTTP ${res.status}`);
  }
  return (await res.json()) as UnderstatResponse;
}

/** Parse a string to a number, defaulting to 0 on failure. */
function num(s: string | undefined | null, fallback = 0): number {
  if (s === undefined || s === null) return fallback;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : fallback;
}

/** Parse a string to an integer, defaulting to 0 on failure. */
function int(s: string | undefined | null, fallback = 0): number {
  if (s === undefined || s === null) return fallback;
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Persist per-team xG history entries to the TeamXGHistory table.
 *
 * For each team in the understat response, walk their history[] array and
 * upsert one row per match. Idempotent via the (teamName, leagueSeason,
 * matchDate, side) unique constraint.
 */
async function persistTeamXGHistory(
  teams: { [teamId: string]: UnderstatTeam },
  leagueCode: string,
  year: number
): Promise<{ created: number; updated: number }> {
  const leagueSeason = `${leagueCode}_${year}`;
  let created = 0;
  let updated = 0;

  for (const team of Object.values(teams)) {
    const teamName = normalizeTeam(team.title);
    if (!teamName) continue;
    const teamNameLower = teamName.toLowerCase().trim();

    for (const entry of team.history) {
      const matchDate = entry.date.slice(0, 10); // "YYYY-MM-DD"
      const side = entry.h_a === "h" ? "home" : "away";

      try {
        const result = await db.teamXGHistory.upsert({
          where: {
            teamName_leagueSeason_matchDate_side: {
              teamName: teamNameLower,
              leagueSeason,
              matchDate,
              side,
            },
          },
          create: {
            teamName: teamNameLower,
            leagueSeason,
            matchDate,
            side,
            xG: num(entry.xG),
            xGA: num(entry.xGA),
            npxG: num(entry.npxG),
            npxGA: num(entry.npxGA),
            ppdaAtt: num(entry.ppda?.att),
            ppdaDef: num(entry.ppda?.def),
            ppdaAllowedAtt: num(entry.ppda_allowed?.att),
            ppdaAllowedDef: num(entry.ppda_allowed?.def),
            deep: num(entry.deep),
            deepAllowed: num(entry.deep_allowed),
            scored: int(entry.scored),
            conceded: int(entry.missed),
            result: entry.result,
            xpts: num(entry.xpts),
            wins: int(entry.wins),
            draws: int(entry.draws),
            loses: int(entry.loses),
            pts: int(entry.pts),
            npxGD: num(entry.npxGD),
          },
          update: {
            // Update fields in case understat revises xG values post-match
            xG: num(entry.xG),
            xGA: num(entry.xGA),
            npxG: num(entry.npxG),
            npxGA: num(entry.npxGA),
            scored: int(entry.scored),
            conceded: int(entry.missed),
            xpts: num(entry.xpts),
          },
        });
        if (result.createdAt.getTime() === result.createdAt.getTime()) {
          // Always counts as upsert — we don't distinguish create vs update
          // without an extra query. Treat as updated for simplicity.
          updated++;
        }
      } catch (err) {
        console.warn(`[understat] failed to upsert xG history for ${teamName} ${matchDate}:`, err);
      }
    }
  }

  return { created, updated };
}

/**
 * Scrape understat.com for matches on a target date.
 *
 * Returns ScrapedMatchData[] for matches scheduled/finished on the target
 * date. The `prediction` field carries understat's forecast {w, d, l} as the
 * per-source 1X2 probability triple — understat becomes a 4th tipster source.
 *
 * SIDE EFFECT: also persists per-team xG history to TeamXGHistory table for
 * all matches in the season (not just the target date). This is cheap (one
 * fetch per league covers the whole season) and the data is valuable for
 * backfill + Poisson prior.
 */
export async function scrapeUnderstat(targetDate?: string): Promise<ScrapeResult> {
  const startedAt = new Date();
  const date = targetDate ?? new Date().toISOString().slice(0, 10);
  const year = understatYear(new Date(date + "T12:00:00Z"));

  const matches: ScrapedMatchData[] = [];
  let totalXgRows = 0;

  // Fetch all leagues in parallel
  const responses = await Promise.allSettled(
    LEAGUES.map(async (league) => {
      const data = await fetchLeagueData(league.code, year);

      // SIDE EFFECT: persist per-team xG history for the entire season
      try {
        const xgResult = await persistTeamXGHistory(data.teams, league.code, year);
        totalXgRows += xgResult.created + xgResult.updated;
      } catch (err) {
        console.warn(`[understat] xG history persist failed for ${league.code}:`, err);
      }

      return { league, data };
    })
  );

  for (const r of responses) {
    if (r.status !== "fulfilled") {
      console.warn(`[understat] league fetch failed: ${r.reason}`);
      continue;
    }
    const { league, data } = r.value;
    if (!data.dates || !Array.isArray(data.dates)) continue;

    for (const m of data.dates) {
      if (!m.datetime) continue;
      // understat datetime is "YYYY-MM-DD HH:MM:SS" UK local — slice date
      const matchDate = m.datetime.slice(0, 10);
      if (matchDate !== date) continue;
      if (!m.h?.title || !m.a?.title) continue;

      const homeNorm = normalizeTeam(m.h.title);
      const awayNorm = normalizeTeam(m.a.title);
      if (!homeNorm || !awayNorm) continue;
      const externalId = makeExternalId(date, homeNorm, awayNorm);

      // Build kickoff ISO — understat datetime has no tz, treat as UTC
      const timePart = m.datetime.slice(11); // "HH:MM:SS"
      const kickoffUtc = new Date(`${m.datetime.replace(" ", "T")}Z`);
      const kickoffBrussels = kickoffUtc.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Brussels",
      });

      // Parse understat forecast — {w, d, l} summing to ~1.0
      const pHome = num(m.forecast?.w);
      const pDraw = num(m.forecast?.d);
      const pAway = num(m.forecast?.l);
      const sum = pHome + pDraw + pAway;
      const probabilities = sum > 0
        ? { home: pHome / sum, draw: pDraw / sum, away: pAway / sum }
        : { home: 0.33, draw: 0.34, away: 0.33 };

      // Pick = highest probability
      let pick1X2: "1" | "X" | "2";
      if (probabilities.home >= probabilities.draw && probabilities.home >= probabilities.away) pick1X2 = "1";
      else if (probabilities.away >= probabilities.home && probabilities.away >= probabilities.draw) pick1X2 = "2";
      else pick1X2 = "X";

      // Score (present for finished matches)
      const ftHome = int(m.goals?.h, -1);
      const ftAway = int(m.goals?.a, -1);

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
          "1x2": pick1X2,
          probabilities,
          // Include understat's per-match xG values in the raw payload —
          // the prediction engine can use this as a Poisson prior.
          raw: {
            source: SOURCE,
            league: league.code,
            year,
            matchId: m.id,
            isResult: m.isResult,
            xG: {
              home: num(m.xG?.h),
              away: num(m.xG?.a),
            },
            goals: m.isResult
              ? { home: ftHome, away: ftAway }
              : null,
            forecast: m.forecast,
          },
          // For finished matches, include the score for backfill
          ...(m.isResult && ftHome >= 0 && ftAway >= 0
            ? { correctScore: `${ftHome}-${ftAway}` }
            : {}),
        },
      });
    }
  }

  if (matches.length === 0 && totalXgRows === 0) {
    return emptyScrapeResult(SOURCE, startedAt, "No understat matches or xG history fetched");
  }

  console.log(
    `[understat] ${date}: ${matches.length} matches, ${totalXgRows} xG history rows upserted`
  );

  return {
    source: SOURCE,
    matches,
    startedAt,
    finishedAt: new Date(),
  };
}
