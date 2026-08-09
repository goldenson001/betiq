/**
 * A4 backfill — populate ParlayTierStats.avgTheoreticalProb from existing
 * recentResultsJson data.
 *
 * After adding the `avgTheoreticalProb` column (default 0), all existing
 * ParlayTierStats rows have the field set to 0 — which means `computeTierHaircut`
 * falls back to the legacy 0.92 haircut until enough NEW samples accumulate
 * (~10 per tier at ~5-10 parlays/day = 1-2 days). This script backfills the
 * field from the `recentResultsJson[].combinedProb` data we already have, so
 * the adaptive haircut kicks in immediately for mature tiers.
 *
 * Idempotent: safe to re-run. Reads each row's recentResultsJson, computes the
 * simple mean of `combinedProb` across the recent window, and updates the row.
 *
 * Usage:
 *   npx tsx scripts/backfill-tier-theoretical-prob.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

interface RecentResult {
  date: string;
  won: boolean;
  legsCount: number;
  legsWon: number;
  combinedProb: number;
}

async function main() {
  const rows = await prisma.parlayTierStats.findMany();
  console.log(`[backfill] Found ${rows.length} ParlayTierStats rows`);

  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!row.recentResultsJson) {
      console.log(`[backfill] tier="${row.tier}" — no recentResultsJson, skipping`);
      skipped++;
      continue;
    }

    let recent: RecentResult[] = [];
    try {
      recent = JSON.parse(row.recentResultsJson) as RecentResult[];
    } catch {
      console.warn(`[backfill] tier="${row.tier}" — malformed recentResultsJson, skipping`);
      skipped++;
      continue;
    }

    if (!Array.isArray(recent) || recent.length === 0) {
      console.log(`[backfill] tier="${row.tier}" — empty recent array, skipping`);
      skipped++;
      continue;
    }

    // Mirror the production logic: simple mean across the last 30 entries.
    const window = recent.slice(-30);
    const avg = window.reduce((sum, r) => sum + (r.combinedProb ?? 0), 0) / window.length;

    await prisma.parlayTierStats.update({
      where: { tier: row.tier },
      data: { avgTheoreticalProb: avg },
    });

    const observed = row.rollingWinRate > 0 ? row.rollingWinRate : row.lifetimeWinRate;
    const ratio = avg > 0 ? observed / avg : 0;
    const haircut = Math.max(0.70, Math.min(0.98, ratio || 0.92));

    console.log(
      `[backfill] tier="${row.tier}" — ` +
      `samples=${window.length} avgTheoreticalProb=${avg.toFixed(4)} ` +
      `observedWinRate=${observed.toFixed(4)} ratio=${ratio.toFixed(3)} ` +
      `→ adaptiveHaircut=${haircut.toFixed(3)}`
    );
    updated++;
  }

  console.log(`\n[backfill] Done. Updated ${updated} rows, skipped ${skipped}.`);
}

main()
  .catch((err) => {
    console.error("[backfill] FATAL:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
