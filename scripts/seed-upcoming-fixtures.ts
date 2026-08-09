/**
 * Trigger ESPN scrape for upcoming fixtures across the next N days.
 *
 * Why: ESPN's scrapeEspn only fetches ONE day at a time. The dashboard shows
 * upcoming matches, so we need to seed the DB for the next ~14 days to have
 * any fixtures to show. Once seeded, the daily cron at /api/trigger?phase=all
 * will keep it fresh.
 *
 * Usage:
 *   npx tsx scripts/seed-upcoming-fixtures.ts [days=14]
 */
import { runAllScrapers } from "@/lib/scrapers/orchestrator";

const DAYS = parseInt(process.argv[2] ?? "14", 10);

function ymd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function main() {
  const today = new Date();
  console.log(`[seed-upcoming] scraping ${DAYS} days starting today (${ymd(today)})`);

  let totalStored = 0;
  let totalPredictions = 0;
  for (let i = 0; i < DAYS; i++) {
    const d = new Date(today.getTime() + i * 86400_000);
    const dateStr = ymd(d);
    try {
      const r = await runAllScrapers(dateStr, { force: false });
      console.log(`  ${dateStr}: matchesStored=${r.matchesStored}, predictions=${r.predictionsStored}`);
      totalStored += r.matchesStored;
      totalPredictions += r.predictionsStored;
    } catch (e) {
      console.log(`  ${dateStr}: ERROR ${(e as Error).message.slice(0, 200)}`);
    }
  }
  console.log(`\n[seed-upcoming] DONE. ${DAYS} days scanned, ${totalStored} matches stored, ${totalPredictions} predictions stored.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
