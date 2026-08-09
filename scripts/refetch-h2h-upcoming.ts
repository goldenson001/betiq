/**
 * Find upcoming matches with missing H2H, group them by date, and re-run the
 * ESPN scraper (which now uses the seasonseries parser) to populate H2H.
 *
 * This is a focused, idempotent H2H backfill that uses the LIVE ESPN API.
 * Pairs well with scripts/backfill-h2h-from-history.ts which derives H2H from
 * local DB history (for matches whose teams have met in our DB before).
 *
 * Usage: npx tsx scripts/refetch-h2h-upcoming.ts [--days=30]
 */
import { runAllScrapers } from "@/lib/scrapers/orchestrator";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const DAYS = parseInt((process.argv.find((a) => a.startsWith("--days="))?.split("=")[1]) ?? "30", 10);

function ymd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function main() {
  const now = new Date();
  const cutoff = new Date(now.getTime() + DAYS * 86400_000);
  console.log(`[refetch-h2h] finding upcoming matches between ${ymd(now)} and ${ymd(cutoff)} with missing H2H...`);

  const upcoming = await prisma.match.findMany({
    where: {
      kickoffUtc: { gt: now, lt: cutoff },
      h2hJson: null,
    },
    select: { matchDate: true, homeTeam: true, awayTeam: true },
    orderBy: { kickoffUtc: "asc" },
  });
  console.log(`[refetch-h2h] ${upcoming.length} upcoming matches missing H2H`);

  // Group by matchDate (YYYY-MM-DD)
  const dates = new Set<string>();
  for (const m of upcoming) dates.add(m.matchDate);
  console.log(`[refetch-h2h] ${dates.size} unique dates need re-scraping`);

  let totalStored = 0;
  for (const date of Array.from(dates).sort()) {
    try {
      const r = await runAllScrapers(date, { force: true });
      console.log(`  ${date}: matchesStored=${r.matchesStored}`);
      totalStored += r.matchesStored;
    } catch (e) {
      console.log(`  ${date}: ERROR ${(e as Error).message.slice(0, 200)}`);
    }
  }
  console.log(`\n[refetch-h2h] DONE. ${totalStored} matches stored/updated across ${dates.size} dates.`);

  // Verify
  const withH2HNow = await prisma.match.count({
    where: { kickoffUtc: { gt: now, lt: cutoff }, h2hJson: { not: null } },
  });
  const stillMissing = await prisma.match.count({
    where: { kickoffUtc: { gt: now, lt: cutoff }, h2hJson: null },
  });
  console.log(`[refetch-h2h] upcoming with H2H now: ${withH2HNow}`);
  console.log(`[refetch-h2h] upcoming still missing H2H: ${stillMissing}`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
