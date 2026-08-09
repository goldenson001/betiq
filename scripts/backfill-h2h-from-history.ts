/**
 * Backfill `Match.h2hJson` for every match in the DB by deriving H2H
 * from the local historical match table.
 *
 * Why this exists:
 *   - ESPN's `/summary` endpoint is the only scraper source that populates
 *     h2hJson, and only for upcoming matches. Once a match is finished,
 *     ESPN's `headToHeadGames` array becomes unreliable / empty.
 *   - The football-data.co.uk CSV backfill (Task D) loaded 3504 finished
 *     matches with scores but no H2H data.
 *   - The UI renders an H2H row only when `h2hJson` is non-null with
 *     totalGames > 0, so H2H is currently invisible for ALL matches.
 *
 * What this script does:
 *   - Loads all matches with status="finished" (have scores).
 *   - Groups them by normalized (homeTeam, awayTeam) key.
 *   - For every match M in the DB, finds all prior finished matches where
 *     the two teams met (in either direction — home/away swap counts).
 *   - Builds an H2HSummary { totalGames, homeWins, awayWins, draws, lastMatches }
 *     from the perspective of M's home team. "homeWins" = matches won by
 *     M's home team (regardless of which side they were on historically).
 *   - Writes the JSON to Match.h2hJson, only for matches where h2hJson is
 *     currently null (idempotent — won't overwrite a richer ESPN-derived H2H).
 *
 * Usage:
 *   npx tsx scripts/backfill-h2h-from-history.ts [--dry-run] [--overwrite]
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const DRY_RUN = process.argv.includes("--dry-run");
const OVERWRITE = process.argv.includes("--overwrite");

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
  homeWins: number;       // wins by the target match's home team
  awayWins: number;       // wins by the target match's away team
  draws: number;
  lastMatches: H2HMatch[]; // most recent first, capped at 10
}

/**
 * Normalize team name for matching across sources.
 * Strips legal suffixes (FC, AFC, CF, etc.), collapses whitespace,
 * title-cases the result. This matches src/lib/scrapers/normalize.ts.
 */
function normalizeTeam(name: string): string {
  if (!name) return "";
  const cleaned = name
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\.$/, "")
    .replace(/\b(fc|cf|ac|sc|ssc|rc|as|cd|afc|vfl|vfb|tsg|rb|sk|fk)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned
    .split(" ")
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

interface FinishedMatch {
  id: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  kickoffUtc: Date;
  matchDate: string;
  h2hJson: string | null;
}

async function main() {
  console.log(`[backfill-h2h] mode: ${DRY_RUN ? "DRY-RUN" : "WRITE"} | overwrite: ${OVERWRITE}`);
  console.log(`[backfill-h2h] loading target matches (any status, no existing H2H)...`);

  // Targets: ALL matches (finished or upcoming) without existing h2hJson.
  // This lets us populate H2H for upcoming fixtures too — not just finished ones.
  const allMatches: FinishedMatch[] = await prisma.match.findMany({
    where: {
      ...(OVERWRITE ? {} : { h2hJson: null }),
    },
    orderBy: { kickoffUtc: "asc" },
    select: {
      id: true,
      homeTeam: true,
      awayTeam: true,
      homeScore: true,
      awayScore: true,
      kickoffUtc: true,
      matchDate: true,
      h2hJson: true,
    },
  });

  console.log(`[backfill-h2h] ${allMatches.length} candidate matches`);

  // Build a chronological index of all finished matches (must have scores
  // to determine H2H results). Used as the lookup history for both finished
  // and upcoming targets.
  const allHistory: FinishedMatch[] = await prisma.match.findMany({
    where: {
      status: "finished",
      homeScore: { not: null },
      awayScore: { not: null },
    },
    orderBy: { kickoffUtc: "asc" },
    select: {
      id: true,
      homeTeam: true,
      awayTeam: true,
      homeScore: true,
      awayScore: true,
      kickoffUtc: true,
      matchDate: true,
      h2hJson: true,
    },
  });
  console.log(`[backfill-h2h] ${allHistory.length} historical matches indexed for H2H lookup`);

  // Index historical matches by normalized team pair key.
  // Key is sorted team pair so (A,B) and (B,A) collide.
  // Map<key, FinishedMatch[]> — already in chronological order because of orderBy above.
  const historyByPair = new Map<string, FinishedMatch[]>();
  for (const m of allHistory) {
    const h = normalizeTeam(m.homeTeam);
    const a = normalizeTeam(m.awayTeam);
    if (!h || !a || h === a) continue;
    const key = h < a ? `${h}|${a}` : `${a}|${h}`;
    let arr = historyByPair.get(key);
    if (!arr) { arr = []; historyByPair.set(key, arr); }
    arr.push(m);
  }
  console.log(`[backfill-h2h] ${historyByPair.size} unique team pairs indexed`);

  let processed = 0;
  let written = 0;
  let skippedAlreadyPopulated = 0;
  let skippedNoHistory = 0;
  const errors: string[] = [];

  for (const target of allMatches) {
    processed++;
    if (processed % 500 === 0) {
      console.log(`[backfill-h2h] progress: ${processed}/${allMatches.length} (written=${written})`);
    }

    if (!OVERWRITE && target.h2hJson) {
      skippedAlreadyPopulated++;
      continue;
    }

    const homeNorm = normalizeTeam(target.homeTeam);
    const awayNorm = normalizeTeam(target.awayTeam);
    if (!homeNorm || !awayNorm || homeNorm === awayNorm) continue;
    const key = homeNorm < awayNorm ? `${homeNorm}|${awayNorm}` : `${awayNorm}|${homeNorm}`;
    const history = historyByPair.get(key);
    if (!history || history.length === 0) {
      skippedNoHistory++;
      continue;
    }

    // Find all meetings BEFORE target.kickoffUtc.
    const priorMeetings = history.filter((m) => m.kickoffUtc.getTime() < target.kickoffUtc.getTime());
    if (priorMeetings.length === 0) {
      skippedNoHistory++;
      continue;
    }

    // Build H2HSummary from target's perspective.
    let homeWins = 0;
    let awayWins = 0;
    let draws = 0;
    const lastMatches: H2HMatch[] = [];

    for (const m of priorMeetings) {
      // Determine which side of the historical match corresponds to target's
      // home team / away team.
      const mHomeNorm = normalizeTeam(m.homeTeam);
      const mAwayNorm = normalizeTeam(m.awayTeam);
      const targetHomeIsMHome = mHomeNorm === homeNorm;
      const targetHomeIsMAway = mAwayNorm === homeNorm;
      // (One of these must be true given the pair key matched.)
      const hs = m.homeScore ?? 0;
      const as = m.awayScore ?? 0;
      let result: "home" | "away" | "draw";
      if (hs > as) result = "home";
      else if (as > hs) result = "away";
      else result = "draw";

      // Translate to target's perspective.
      let targetResult: "home" | "away" | "draw";
      if (result === "draw") {
        targetResult = "draw";
      } else if (targetHomeIsMHome && result === "home") {
        targetResult = "home";
      } else if (targetHomeIsMAway && result === "away") {
        targetResult = "home";
      } else {
        targetResult = "away";
      }

      if (targetResult === "home") homeWins++;
      else if (targetResult === "away") awayWins++;
      else draws++;

      lastMatches.push({
        date: m.matchDate ?? m.kickoffUtc.toISOString(),
        homeTeam: m.homeTeam,
        awayTeam: m.awayTeam,
        homeScore: hs,
        awayScore: as,
        result, // historical result (from the historical match's home team's perspective)
      });
    }

    // Sort by date descending and cap at 10
    lastMatches.sort((a, b) => {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return b.date.localeCompare(a.date);
    });
    const capped = lastMatches.slice(0, 10);

    const summary: H2HSummary = {
      totalGames: priorMeetings.length,
      homeWins,
      awayWins,
      draws,
      lastMatches: capped,
    };

    if (DRY_RUN) {
      written++;
      if (written <= 5) {
        console.log(`  [DRY-RUN sample] ${target.homeTeam} vs ${target.awayTeam}: ${summary.totalGames}g, ${summary.homeWins}H-${summary.draws}D-${summary.awayWins}A`);
      }
      continue;
    }

    try {
      await prisma.match.update({
        where: { id: target.id },
        data: { h2hJson: JSON.stringify(summary) },
      });
      written++;
    } catch (e) {
      errors.push(`update failed for ${target.id}: ${(e as Error).message}`);
    }
  }

  console.log(`\n[backfill-h2h] DONE`);
  console.log(`  processed:               ${processed}`);
  console.log(`  written:                 ${written}`);
  console.log(`  skipped (already filled):${skippedAlreadyPopulated}`);
  console.log(`  skipped (no prior H2H):  ${skippedNoHistory}`);
  console.log(`  errors:                  ${errors.length}`);
  if (errors.length > 0) {
    console.log(`  first 5 errors:`);
    for (const e of errors.slice(0, 5)) console.log(`    ${e}`);
  }
}

main()
  .catch((e) => {
    console.error("[backfill-h2h] FATAL:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
