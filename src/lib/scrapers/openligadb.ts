/**
 * OpenLigaDB scraper — TRULY free, no-auth German football data.
 * ──────────────────────────────────────────────────────────────────────────
 * Source: https://api.openligadb.de/
 *
 * Open-source community project. Provides fixtures + match results + goal
 * events for German Bundesliga, 2. Bundesliga, 3. Liga, DFB-Pokal, plus
 * selected other leagues (Champions League, Europa League).
 *
 * No API key, no rate limits, no registration. Plain HTTPS JSON.
 *
 * Role in BetIQ:
 *   1. Fixture source for German leagues (Bundesliga + 2. Bundesliga). When
 *      ESPN rate-limits or misses a fixture, OpenLigaDB confirms kickoffs.
 *   2. Goal-event source — OpenLigaDB provides rich per-goal data (minute,
 *      scorer, penalty/own-goal/overtime flags). We persist this in the new
 *      `MatchGoalEvent` table for future "late goal" prediction markets.
 *   3. Result backfill — when a match finishes, OpenLigaDB confirms the
 *      final score + HT score for matches where ESPN is slow to update.
 *
 * CRITICAL URL TRAP:
 *   www.openligadb.de/api/* → 301 → HTML page (NOT JSON!)
 *   api.openligadb.de/*     → JSON (correct)
 *
 *   Always use api.openligadb.de — no /api/ prefix.
 *
 * Headers required:
 *   Accept: application/json  (without this, even api.openligadb.de may serve HTML)
 *
 * Time fields:
 *   matchDateTime     — local German time (W. Europe Standard Time)
 *   matchDateTimeUTC  — ISO 8601 UTC ← USE THIS for kickoffUtc
 *
 * Result fields (OpenLigaDB quirks):
 *   matchResults: [] for upcoming; [HT result, FT result] for finished
 *   resultOrderID: 1 = HT (Halbzeitergebnis), 2 = FT (Endergebnis)
 *   Use resultOrderID, NOT the German resultName string.
 *
 * Goal fields:
 *   goals: [] for upcoming; full goal log for finished
 *   isOvertime = stoppage time (NOT extra time — confusing naming)
 */

import { db } from "@/lib/db";
import type { ScrapeResult, ScrapedMatchData } from "@/lib/types";
import { emptyScrapeResult } from "./base";
import { normalizeTeam, makeExternalId } from "./normalize";
import { brusselsDateString } from "@/lib/time/brussels";

const SOURCE = "openligadb";
const API_BASE = "https://api.openligadb.de";

// League shortcuts OpenLigaDB uses. We only fetch the top 2 German divisions
// (bl1, bl2) + DFB-Pokal — the others overlap with sources we already have.
const LEAGUES: Array<{
  shortcut: string;
  leagueName: string;
  country: string;
}> = [
  { shortcut: "bl1", leagueName: "Bundesliga", country: "Germany" },
  { shortcut: "bl2", leagueName: "2. Bundesliga", country: "Germany" },
  { shortcut: "bl3", leagueName: "3. Liga", country: "Germany" },
  { shortcut: "dfb", leagueName: "DFB Pokal", country: "Germany" },
];

interface OpenLigaDBTeam {
  teamId: number;
  teamName: string;
  shortName?: string;
}

interface OpenLigaDBResult {
  resultID: number;
  resultName: string;
  pointsTeam1: number;
  pointsTeam2: number;
  resultOrderID: number; // 1 = HT, 2 = FT
}

interface OpenLigaDBGoal {
  goalID: number;
  scoreTeam1: number;
  scoreTeam2: number;
  matchMinute: number;
  goalGetterName: string;
  scoringTeamId: number;
  isPenalty: boolean;
  isOwnGoal: boolean;
  isOvertime: boolean;
  comment: string | null;
}

interface OpenLigaDBMatch {
  matchID: number;
  matchDateTime: string; // local German time
  matchDateTimeUTC: string; // ISO 8601 UTC — use this
  leagueShortcut: string;
  leagueName: string;
  leagueSeason: number;
  group: {
    groupName: string;
    groupOrderID: number;
  };
  team1: OpenLigaDBTeam;
  team2: OpenLigaDBTeam;
  matchIsFinished: boolean;
  matchResults: OpenLigaDBResult[];
  goals: OpenLigaDBGoal[];
  location: { locationCity: string; locationStadium: string } | null;
}

/**
 * Scrape OpenLigaDB for matches on a target date.
 *
 * Fetches the current season's matches for each configured league, filters
 * by date, and returns ScrapedMatchData[] with normalized team names +
 * externalIds. For finished matches, also persists goal events to the
 * MatchGoalEvent table (idempotent via externalGoalId).
 *
 * Goal events are persisted as a SIDE EFFECT — they're not part of the
 * returned ScrapeResult. Callers who want goal events query MatchGoalEvent
 * directly.
 */
export async function scrapeOpenLigaDb(targetDate?: string): Promise<ScrapeResult> {
  const startedAt = new Date();
  const date = targetDate ?? brusselsDateString();
  const year = Number(date.slice(0, 4));
  const season = Number(date.slice(5, 7)) >= 7 ? year : year - 1;

  const matches: ScrapedMatchData[] = [];

  // Fetch all leagues in parallel
  const responses = await Promise.allSettled(
    LEAGUES.map(async (league) => {
      // Current season endpoint: /getmatchdata/<shortcut>
      // Returns ALL matches for the current season (up to ~350 for BL).
      // We filter by date client-side because OpenLigaDB doesn't support
      // date-filtered queries on the season endpoint.
      const url = `${API_BASE}/getmatchdata/${league.shortcut}/${season}`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        throw new Error(`${league.shortcut}: HTTP ${res.status}`);
      }
      return {
        league,
        data: (await res.json()) as OpenLigaDBMatch[],
      };
    })
  );

  let validFeeds = 0;
  for (const r of responses) {
    if (r.status !== "fulfilled") continue;
    const { league, data } = r.value;
    if (!Array.isArray(data)) continue;
    validFeeds++;

    for (const m of data) {
      if (!m.matchDateTimeUTC) continue;
      const kickoffUtc = new Date(m.matchDateTimeUTC);
      if (!Number.isFinite(kickoffUtc.getTime())) continue;
      const matchDate = brusselsDateString(kickoffUtc);
      if (matchDate !== date) continue;
      if (!m.team1?.teamName || !m.team2?.teamName) continue;

      // Normalize team names so dedup matches ESPN/the-odds-api. OpenLigaDB
      // uses German conventions: "FC Bayern München", "Bayer 04 Leverkusen",
      // "Borussia Mönchengladbach" — normalizeTeam() handles the umlauts +
      // prefix stripping.
      const homeNorm = normalizeTeam(m.team1.teamName);
      const awayNorm = normalizeTeam(m.team2.teamName);
      if (!homeNorm || !awayNorm) continue;
      const externalId = makeExternalId(date, homeNorm, awayNorm);

      const kickoffBrussels = kickoffUtc.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Brussels",
      });

      // Extract scores for finished matches
      let ftHome: number | undefined;
      let ftAway: number | undefined;
      let htHome: number | undefined;
      let htAway: number | undefined;
      if (m.matchIsFinished && m.matchResults.length > 0) {
        const ft = m.matchResults.find((r) => r.resultOrderID === 2);
        const ht = m.matchResults.find((r) => r.resultOrderID === 1);
        if (ft) {
          ftHome = ft.pointsTeam1;
          ftAway = ft.pointsTeam2;
        }
        if (ht) {
          htHome = ht.pointsTeam1;
          htAway = ht.pointsTeam2;
        }
      }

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
          // OpenLigaDB doesn't provide odds or predictions — minimal payload
          raw: {
            source: SOURCE,
            league: league.shortcut,
            season: m.leagueSeason,
            matchId: m.matchID,
            matchday: m.group?.groupOrderID,
            stadium: m.location?.locationStadium ?? null,
            score: ftHome !== undefined && ftAway !== undefined ? { home: ftHome, away: ftAway } : null,
          },
        },
      });

      // ── SIDE EFFECT: persist goal events for finished matches ──────────
      // We do this here (in the scraper) rather than in the orchestrator so
      // the orchestrator doesn't need to know OpenLigaDB-specific structure.
      // Idempotent via externalGoalId — re-running the scraper won't dup.
      if (m.matchIsFinished && m.goals.length > 0) {
        try {
          await persistGoalEvents(externalId, m);
        } catch (err) {
          // Don't fail the scrape over goal-event persistence
          console.warn(`[openligadb] goal events failed for ${externalId}:`, err);
        }
      }
    }
  }

  return {
    source: SOURCE,
    matches,
    startedAt,
    finishedAt: new Date(),
    ...(validFeeds === 0 ? { error: "No valid OpenLigaDB league feeds" } : {}),
  };
}

/**
 * Persist OpenLigaDB goal events for a finished match.
 *
 * Looks up the Match row by externalId (created earlier in the scrape), then
 * upserts each goal event keyed by (matchId, externalGoalId). Idempotent.
 */
async function persistGoalEvents(externalId: string, m: OpenLigaDBMatch): Promise<void> {
  const match = await db.match.findUnique({ where: { externalId } });
  if (!match) return;

  for (const goal of m.goals) {
    const externalGoalId = String(goal.goalID);
    const scoringSide = goal.scoringTeamId === m.team1.teamId ? "home" : "away";
    await db.matchGoalEvent.upsert({
      where: {
        matchId_externalGoalId: {
          matchId: match.id,
          externalGoalId,
        },
      },
      create: {
        matchId: match.id,
        externalGoalId,
        scoreHome: goal.scoreTeam1,
        scoreAway: goal.scoreTeam2,
        matchMinute: goal.matchMinute,
        scorerName: goal.goalGetterName,
        scoringSide,
        isPenalty: goal.isPenalty,
        isOwnGoal: goal.isOwnGoal,
        isOvertime: goal.isOvertime,
        comment: goal.comment,
      },
      update: {
        // No updates needed — goal events are immutable once recorded
      },
    });
  }
}
