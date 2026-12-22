import {refreshPreviewCloud} from "@/lib/ai/preview-cloud-refresh";
import {refreshParlayHistory} from "@/lib/ai/parlay-history-store";
// Initial fixture ingestion for the independent BetIQ v2 preview.
// This entry point is called only by seed-preview.mjs, never by a public route.
import { db } from "@/lib/db";
import { previewDatabaseUrl } from "./preview-database.mjs";
import { runAllScrapers,ensureSources } from "@/lib/scrapers/orchestrator";
import { generatePredictionsForDate } from "@/lib/prediction/engine";
import { buildAndPersistParlays } from "@/lib/confidence/engine";
import { brusselsDateString } from "@/lib/time/brussels";
import {trainPredictionLedger,capturePredictionLedger} from "@/lib/learning/prediction-ledger-store";
import {runPreviewSync} from "@/lib/preview-sync-runner";
import {PREVIEW_CRON_STATE} from "@/lib/preview-sync-policy";
import {shouldBuildCatchup} from "@/lib/preview-cron-diagnostics";
import { setupPreviewCron } from "./setup-preview-cron";
import { refreshPreviewGemini } from "@/lib/ai/preview-gemini-refresh";
import { sourceAllowed } from "@/lib/scrapers/free-data-policy";
import { refreshStatisticalReviews } from "@/lib/ai/statistical-refresh";
import { recoverPreviewPrices } from "./recover-preview-prices";

async function main() {
  const dedicated = previewDatabaseUrl();
  if (process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== "betiq-v2" ||
      process.env.BETIQ_PREVIEW_INIT_SCHEMA !== "1" ||
      !dedicated || new URL(dedicated).searchParams.get("schema") !== "betiq") {
    throw new Error("Preview seed refused outside the dedicated v2 schema");
  }
  try { await setupPreviewCron(); } catch {
    console.warn("[preview-cron] Schedule setup failed; state is unverified.");
    await db.modelState.upsert({where:{key:PREVIEW_CRON_STATE},create:{key:PREVIEW_CRON_STATE,value:Date.now(),notes:"setup-unverified"},update:{value:Date.now(),notes:"setup-unverified"}}).catch(()=>{});
  }
  await ensureSources();
  const date = brusselsDateString();
  const claim=await db.modelState.findUnique({where:{key:"previewCron:day:"+date}});
  if(shouldBuildCatchup(new Date(),claim)){
    const result=await runPreviewSync("build-catchup");
    console.log("[preview-catchup] Sync result status:",result.status);
    // Avoid duplicate provider calls in this build. Scheduled retries remain bounded by the same claim.
    return;
  }
  console.log("[prediction-ledger] Training",await trainPredictionLedger());
  console.log("[parlay-history]",await refreshParlayHistory().catch(()=>({status:"unavailable"})));
  const tomorrow = brusselsDateString(new Date(Date.now() + 86400000));
  await recoverPreviewPrices([date, tomorrow]);
  for (const day of [date, tomorrow]) {
    const marker = "previewSeed:" + day;
    if (await db.modelState.findUnique({ where: { key: marker } })) {
      const enabled=["football_data","the_odds_api"].filter(name=>sourceAllowed(name));
      const providerKey="previewProviders:v1:"+day+":"+enabled.join(",");
      if(enabled.length&&!await db.modelState.findUnique({where:{key:providerKey}})){
        // Claim once to prevent repeated supplier requests on redeploys.
        try{await db.modelState.create({data:{key:providerKey,value:Date.now(),notes:"attempted"}});
          const res=await runAllScrapers(day);
          console.log("[preview-providers]",day,res.results.filter(r=>enabled.includes(r.source)).map(r=>({source:r.source,ok:!r.error,fixtures:r.matches.length})));
          await generatePredictionsForDate(day);
        }catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
      }
      console.log("[prediction-ledger]",day,await capturePredictionLedger(day));
      console.log("[preview-statistics]",day,await refreshStatisticalReviews(day));
      console.log("[preview-gemini]",day,await refreshPreviewGemini(day));
      console.log("[preview-cloud]",day,await refreshPreviewCloud(day).catch(()=>[]));
      continue;
    }
    const scraped = await runAllScrapers(day);
    const predicted = await generatePredictionsForDate(day);
    console.log("[prediction-ledger]",day,await capturePredictionLedger(day));
    await buildAndPersistParlays(day);
    console.log("[preview-statistics]",day,await refreshStatisticalReviews(day));
      console.log("[preview-gemini]",day,await refreshPreviewGemini(day));
      console.log("[preview-cloud]",day,await refreshPreviewCloud(day).catch(()=>[]));
    console.log("[preview-seed]", day, { fixtures: scraped.matchesStored, predictions: predicted.predictions });
    if (scraped.matchesStored > 0) {
      await db.modelState.upsert({ where: { key: marker }, create: { key: marker, value: Date.now(), notes: "Free-source preview seed" }, update: {} });
    }
  }
}

main().catch(() => {
  console.error("[preview-seed] Initialization failed; inspect database availability and free-source logs.");
  process.exitCode = 1;
}).finally(async () => { await db.$disconnect(); });
