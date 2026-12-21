/**
 * Scheduler
 * ─────────
 * Two mechanisms:
 *   1. Long-running setInterval that fires at the next 00:00 Brussels, then
 *      every 24h. Used when the app is the only process running.
 *   2. On-boot check that runs the pipeline if today's pipeline hasn't run
 *      yet (so a restart at any time will backfill today's data).
 */

import { runDailyPipeline } from "./pipeline";
import { brusselsDateString, nextMidnightBrussels } from "@/lib/time/brussels";
import { db } from "@/lib/db";

const PIPELINE_KEY = "last_pipeline_run_date";

let timer: NodeJS.Timeout | null = null;
let booted = false;
let running = false;

async function getLastRunDate(): Promise<string | null> {
  const row = await db.modelState.findUnique({ where: { key: PIPELINE_KEY } });
  return row?.notes ?? null;
}

async function setLastRunDate(date: string): Promise<void> {
  // We store the date as a numeric representation so it fits the Float field.
  const numeric = parseFloat(date.replace(/-/g, ""));
  await db.modelState.upsert({
    where: { key: PIPELINE_KEY },
    create: { key: PIPELINE_KEY, value: numeric, notes: date },
    update: { value: numeric, notes: date },
  });
}

async function runPipelineIfNeeded(targetDate?: string): Promise<void> {
  if (running) return;
  running = true;
  const dateStr = targetDate ?? brusselsDateString();
  try {
    const last = await getLastRunDate();
    if (last === dateStr) return;
    await runDailyPipeline(dateStr);
    await setLastRunDate(dateStr);
    console.log(`[scheduler] Pipeline completed for ${dateStr}`);
  } catch (err) {
    console.error("[scheduler] Pipeline failed:", err);
  } finally { running = false; }
}

export function startScheduler(): void {
  if (booted) return;
  booted = true;

  // On boot, run pipeline if today's hasn't run
  runPipelineIfNeeded().catch((err) =>
    console.error("[scheduler] Boot pipeline error:", err)
  );

  // Recalculate the next local midnight after each run (handles DST).
  function scheduleNext() {
    if (!booted) return;
    timer = setTimeout(async () => {
      await runPipelineIfNeeded();
      scheduleNext();
    }, Math.max(1000, nextMidnightBrussels().getTime() - Date.now()));
  }
  scheduleNext();
}

export function stopScheduler(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  booted = false;
}
