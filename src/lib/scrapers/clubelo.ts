/**
 * ClubElo scraper — TRULY free, no-auth gold-standard Elo ratings.
 * ──────────────────────────────────────────────────────────────────────────
 * Source: http://api.clubelo.com/
 *
 * Maintained by Lorenz Gilch since 2007. Daily snapshots of 5000+ clubs
 * worldwide since 1939. Gold-standard Elo implementation (more sophisticated
 * than BetIQ's hand-rolled K=20 + HFA=+65 model).
 *
 * No API key, no rate limits (politeness: <1 req/sec suggested), no auth.
 * Returns plain CSV (UTF-8, LF line endings, no BOM).
 *
 * Role in BetIQ:
 *   1. DAILY: fetch `/today` snapshot → cross-check BetIQ's TeamRating table.
 *      When ClubElo and BetIQ disagree by >50 points for a team, log it as a
 *      signal that BetIQ's Elo has drifted (useful for early-season teams
 *      where BetIQ has few matches but ClubElo has historical context).
 *   2. ON-DEMAND: per-match, fetch the home + away clubs' historical Elo to
 *      backfill `Match.h2hJson` with a richer H2H picture (Elo trend over the
 *      last 10 meetings, not just the current snapshot).
 *
 * URL patterns:
 *   GET http://api.clubelo.com/<YYYY-MM-DD>      → 594-row CSV of all teams
 *   GET http://api.clubelo.com/<ClubSlug>        → multi-row CSV of one team's history
 *   GET http://api.clubelo.com/<ClubSlug>/<YYYY-MM-DD> → single Elo value
 *
 * CSV columns (today snapshot):
 *   Rank,Club,Country,Level,Elo,From,To
 *   1,Arsenal,ENG,1,2063.75805664,2026-05-31,2026-08-21
 *
 * Special values:
 *   - Rank can be the string "None" for unranked (lower-division + pre-1960s)
 *   - Country uses 3-letter football codes (ENG/ESP/GER/FRA/ITA), NOT ISO-3166
 *   - Elo is a float-as-string (parseFloat to use)
 */

import { db } from "@/lib/db";
import { normalizeTeam } from "./normalize";

const SOURCE = "clubelo";
const API_BASE = "http://api.clubelo.com";

export interface ClubEloRow {
  rank: number | null; // null when CSV value is "None"
  club: string; // raw name from ClubElo (e.g. "Man United", "Bayern")
  clubNormalized: string; // BetIQ-normalized name
  country: string; // 3-letter football code (ENG/ESP/GER/...)
  level: number; // 0 = unranked, 1 = top flight, 2 = 2nd tier
  elo: number;
  from: string; // YYYY-MM-DD — Elo value effective from
  to: string; // YYYY-MM-DD — Elo value superseded on
}

/**
 * Parse a single CSV line into a ClubEloRow.
 *
 * Handles the "None" rank sentinel + float-as-string Elo. Trims whitespace.
 * Throws on malformed rows (caller should catch and skip).
 */
function parseClubEloCsvLine(line: string): ClubEloRow | null {
  const parts = line.split(",").map((s) => s.trim());
  if (parts.length < 7) return null;
  const [rankStr, club, country, levelStr, eloStr, from, to] = parts;
  if (!club || !eloStr) return null;
  const rank = rankStr === "None" ? null : parseInt(rankStr, 10);
  const level = parseInt(levelStr, 10);
  const elo = parseFloat(eloStr);
  if (!Number.isFinite(elo)) return null;
  return {
    rank: Number.isFinite(rank) ? rank : null,
    club,
    clubNormalized: normalizeTeam(club),
    country,
    level: Number.isFinite(level) ? level : 0,
    elo,
    from,
    to,
  };
}

/**
 * Fetch and parse a ClubElo CSV response.
 *
 * The API returns plain text/csv (no BOM, LF endings, 3 trailing newlines).
 * We split on newlines, skip empty lines, and parse each non-empty line.
 */
async function fetchClubEloCsv(path: string): Promise<ClubEloRow[]> {
  const url = `${API_BASE}/${path}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(30000), // bumped from 10s — 594-row snapshot can take ~9s
    headers: { Accept: "text/csv, text/plain, */*" },
  });
  if (!res.ok) {
    throw new Error(`ClubElo ${path}: HTTP ${res.status}`);
  }
  const text = await res.text();
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
  // Skip header row
  if (lines.length === 0) return [];
  const rows: ClubEloRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = parseClubEloCsvLine(lines[i]);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Fetch today's ClubElo snapshot (or a specific date's snapshot).
 *
 * Returns ALL ~594 ranked clubs. Each row has the club's current Elo, country,
 * level (1=top flight, 2=2nd tier, 0=unranked), and the date range the Elo
 * value has been effective.
 *
 * Use this to:
 *   - Seed BetIQ's TeamRating table for teams without match history
 *   - Cross-check BetIQ's hand-rolled Elo against ClubElo's gold-standard
 *   - Backfill Elo for historical matches (using per-date snapshots)
 */
export async function fetchClubEloSnapshot(
  date?: string
): Promise<ClubEloRow[]> {
  const d = date ?? new Date().toISOString().slice(0, 10);
  return fetchClubEloCsv(d);
}

/**
 * Fetch a single club's full Elo history (1939→present, ~6400 rows for a
 * major club like Chelsea).
 *
 * Returns rows in chronological order with `from`/`to` date ranges. Use this
 * to compute rolling Elo trends or to backfill TeamRating history.
 *
 * NOTE: ClubElo uses its own slug convention (lowercase, no spaces, no
 * accents — e.g. "Chelsea", "ManCity", "ManUnited", "ParisSG", "ACMilan").
 * The slug is case-sensitive; pass it exactly as ClubElo spells it.
 */
export async function fetchClubEloHistory(clubSlug: string): Promise<ClubEloRow[]> {
  return fetchClubEloCsv(clubSlug);
}

/**
 * Upsert ClubElo ratings into BetIQ's TeamRating table.
 *
 * For each row in the snapshot:
 *   - If a TeamRating row exists for (teamName, leagueId="clubelo"), update it
 *     with the ClubElo Elo value (preserving BetIQ's `matches` count + `form`).
 *   - If no row exists, create one seeded with the ClubElo Elo value.
 *
 * We use leagueId="clubelo" as a SEPARATE namespace from per-league ratings
 * so ClubElo data doesn't overwrite BetIQ's hand-rolled ratings — both can
 * coexist and the prediction engine can choose which to consult.
 *
 * Returns counts for logging: how many teams were created vs updated.
 */
export async function syncClubEloToTeamRatings(
  date?: string
): Promise<{ created: number; updated: number; skipped: number }> {
  const snapshot = await fetchClubEloSnapshot(date);
  const LEAGUE_ID = "clubelo";
  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const row of snapshot) {
    if (!row.clubNormalized) {
      skipped++;
      continue;
    }
    const teamName = row.clubNormalized.toLowerCase().trim();
    try {
      const existing = await db.teamRating.findUnique({
        where: { teamName_leagueId: { teamName, leagueId: LEAGUE_ID } },
      });
      if (existing) {
        await db.teamRating.update({
          where: { id: existing.id },
          data: {
            rating: row.elo,
            // Don't overwrite `matches` or `form` — those are BetIQ-tracked
          },
        });
        updated++;
      } else {
        await db.teamRating.create({
          data: {
            teamName,
            leagueId: LEAGUE_ID,
            rating: row.elo,
            matches: 0,
            form: null,
          },
        });
        created++;
      }
    } catch (err) {
      // Log + skip — one bad row shouldn't fail the whole sync
      console.warn(`[clubelo] failed to upsert ${teamName}:`, err);
      skipped++;
    }
  }

  console.log(
    `[clubelo] sync for ${date ?? "today"}: ${created} created, ` +
    `${updated} updated, ${skipped} skipped (total ${snapshot.length} rows)`
  );

  return { created, updated, skipped };
}

/**
 * Wrapper that produces a ScrapeResult-shaped object so this scraper can be
 * wired into the orchestrator's runAllScrapers() pipeline alongside the other
 * sources. ClubElo doesn't provide per-match predictions — it provides
 * team-strength ratings. So this returns an EMPTY match list (ClubElo data is
 * consumed by `syncClubEloToTeamRatings()` instead).
 *
 * The orchestrator calls this for the side effect of refreshing TeamRating
 * rows under leagueId="clubelo".
 */
export async function scrapeClubElo(_targetDate?: string): Promise<{
  source: string;
  matches: never[];
  startedAt: Date;
  finishedAt: Date;
  error?: string;
}> {
  const startedAt = new Date();
  try {
    const result = await syncClubEloToTeamRatings();
    return {
      source: SOURCE,
      matches: [],
      startedAt,
      finishedAt: new Date(),
      error: result.created + result.updated === 0
        ? "No ClubElo rows synced (network error or empty snapshot)"
        : undefined,
    };
  } catch (err) {
    return {
      source: SOURCE,
      matches: [],
      startedAt,
      finishedAt: new Date(),
      error: String(err),
    };
  }
}
