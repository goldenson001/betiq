import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { runAllScrapers } from "@/lib/scrapers/orchestrator";
import { generatePredictionsForDate } from "@/lib/prediction/engine";
import { buildAndPersistParlays } from "@/lib/confidence/engine";
import { processResultsForDate } from "@/lib/learning/feedback";
import { refreshStatisticalReviews } from "@/lib/ai/statistical-refresh";
import { getOutcomeModel } from "@/lib/learning/outcome-model";
import { candidateToken, tokenMatches, previewSyncAllowed, PREVIEW_CRON_HASH, PREVIEW_CRON_STATE, PREVIEW_CRON_LAST, PREVIEW_CRON_EXPRESSION } from "@/lib/preview-sync-policy";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const unavailable = () => NextResponse.json({ok:false,error:"Not found"},{status:404});
const unauthorized = () => NextResponse.json({ok:false,error:"Unauthorized"},{status:401});

export async function GET() {
  if (!previewSyncAllowed()) return unavailable();
  try {
    const [config,last] = await Promise.all([
      db.modelState.findUnique({where:{key:PREVIEW_CRON_STATE}}),
      db.modelState.findUnique({where:{key:PREVIEW_CRON_LAST}})
    ]);
    return NextResponse.json({ok:true,configured:config?.notes==="scheduled",scheduleUtc:PREVIEW_CRON_EXPRESSION,lastRun:last?.notes?JSON.parse(last.notes):null});
  } catch {
    return NextResponse.json({ok:false,error:"Preview status unavailable"},{status:503});
  }
}

export async function POST(req: NextRequest) {
  if (!previewSyncAllowed()) return unavailable();
  const token = candidateToken(req.headers.get("authorization"));
  if (!token) return unauthorized();
  let claimed = false;
  const date = brusselsDateString();
  const key = "previewCron:day:" + date;
  try {
    const secret = await db.modelState.findUnique({where:{key:PREVIEW_CRON_HASH}});
    if (!tokenMatches(token,secret?.notes)) return unauthorized();
    try {
      await db.modelState.create({data:{key,value:Date.now(),notes:"running"}});
      claimed = true;
    } catch (e) {
      if ((e as {code?:string}).code !== "P2002") throw e;
      return NextResponse.json({ok:true,status:"already-claimed",date});
    }
    // Settle recent fixtures only; bound both provider requests and DB growth.
    for (const days of [2,1]) {
      const prior=brusselsDateString(new Date(Date.now()-days*86400000));
      if(await db.match.count({where:{matchDate:prior,resultProcessed:false}})>0) await processResultsForDate(prior);
    }
    await getOutcomeModel({retrain:true});
    const details=[];
    for (const day of [date,brusselsDateString(new Date(Date.now()+86400000))]) {
      const scraped=await runAllScrapers(day);
      const predicted=await generatePredictionsForDate(day);
      await buildAndPersistParlays(day);
      const statistical=await refreshStatisticalReviews(day);
      details.push({date:day,fixtures:scraped.matchesStored,predictions:predicted.predictions,statistical,successfulSources:scraped.results.filter(x=>!x.error).map(x=>x.source)});
      if (!scraped.results.some(x=>!x.error)) throw new Error("All free data sources unavailable");
    }
    const result={status:"completed",at:new Date().toISOString(),details};
    await db.modelState.upsert({where:{key:PREVIEW_CRON_LAST},create:{key:PREVIEW_CRON_LAST,value:Date.now(),notes:JSON.stringify(result)},update:{value:Date.now(),notes:JSON.stringify(result)}});
    await db.modelState.upsert({where:{key:"last_pipeline_run_date"},create:{key:"last_pipeline_run_date",value:Date.now(),notes:result.at},update:{value:Date.now(),notes:result.at}});
    await db.modelState.update({where:{key},data:{notes:"completed"}});
    return NextResponse.json({ok:true,...result});
  } catch {
    if(claimed) {
      const result={status:"failed",at:new Date().toISOString()};
      await db.modelState.upsert({where:{key:PREVIEW_CRON_LAST},create:{key:PREVIEW_CRON_LAST,value:Date.now(),notes:JSON.stringify(result)},update:{value:Date.now(),notes:JSON.stringify(result)}}).catch(()=>{});
      await db.modelState.update({where:{key},data:{notes:"failed"}}).catch(()=>{});
    }
    return NextResponse.json({ok:false,error:"Preview synchronization failed"},{status:503});
  }
}
