import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { runAllScrapers } from "@/lib/scrapers/orchestrator";
import { generatePredictionsForDate } from "@/lib/prediction/engine";
import { buildAndPersistParlays } from "@/lib/confidence/engine";
import { processResultsForDate } from "@/lib/learning/feedback";
import { refreshStatisticalReviews } from "@/lib/ai/statistical-refresh";
import { getOutcomeModel } from "@/lib/learning/outcome-model";
import { candidateToken, tokenMatches, previewSyncAllowed, PREVIEW_CRON_HASH, PREVIEW_CRON_STATE, PREVIEW_CRON_LAST, PREVIEW_CRON_EXPRESSION, retryableClaim, PREVIEW_RETRY_DELAY_MS } from "@/lib/preview-sync-policy";

import { coverageStatus, sourceCoverage, reportKey, readReport, reportForDisplay, canFreezeCoverage, validCalendarDate, shiftCalendarDate, type SyncReport } from "@/lib/sync-coverage";

import {chooseSettlementDates,settlementKey,readSettlement,LOOKBACK_DAYS,ELAPSED_GRACE_MS,type SettlementReport} from "@/lib/learning/settlement-policy";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const unavailable = () => NextResponse.json({ok:false,error:"Not found"},{status:404});
const unauthorized = () => NextResponse.json({ok:false,error:"Unauthorized"},{status:401});

export async function GET(req: NextRequest) {
  if (!previewSyncAllowed()) return unavailable();
  const date=req.nextUrl.searchParams.get('date')??brusselsDateString();
  if(!validCalendarDate(date))return NextResponse.json({ok:false,error:'Invalid date'},{status:400});
  try {
    const [config,last,claim,report,settled,overdue] = await Promise.all([
      db.modelState.findUnique({where:{key:PREVIEW_CRON_STATE}}),
      db.modelState.findUnique({where:{key:PREVIEW_CRON_LAST}}),
      db.modelState.findUnique({where:{key:"previewCron:day:"+brusselsDateString()}}),
      db.modelState.findUnique({where:{key:reportKey(date)}}),
      db.modelState.findUnique({where:{key:settlementKey(date)}}),
      db.match.count({where:{matchDate:date,resultProcessed:false,kickoffUtc:{lte:new Date(Date.now()-ELAPSED_GRACE_MS)}}})
    ]);
    return NextResponse.json({ok:true,configured:config?.notes==="scheduled",scheduleUtc:PREVIEW_CRON_EXPRESSION,todayStatus:claim?.notes??"not-started",lastRun:last?.notes?JSON.parse(last.notes):null,date,coverage:reportForDisplay(readReport(report?.notes,date)),settlement:{overdue,lastAttempt:readSettlement(settled?.notes,date)}},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return NextResponse.json({ok:false,error:"Preview status unavailable"},{status:503});
  }
}

export async function POST(req: NextRequest) {
  if (!previewSyncAllowed()) return unavailable();
  const token = candidateToken(req.headers.get("authorization"));
  if (!token) return unauthorized();
  let claimed = false;
  let attempt=1;
  let stage="authorization";
  let report:SyncReport|null=null;
  async function saveReport(next:SyncReport){
    const key=reportKey(next.date),data={value:Date.parse(next.at),notes:JSON.stringify(next)};
    await db.modelState.upsert({where:{key},create:{key,...data},update:data});
    report=next;
  }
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
      const existing=await db.modelState.findUnique({where:{key}});
      const now=Date.now();
      if(!existing||!retryableClaim(existing.notes,existing.value,now))return NextResponse.json({ok:true,status:"already-claimed",date});
      const updated=await db.modelState.updateMany({where:{key,notes:existing.notes,value:{lte:now-PREVIEW_RETRY_DELAY_MS}},data:{notes:"running-retry",value:now}});
      if(updated.count!==1)return NextResponse.json({ok:true,status:"already-claimed",date});
      attempt=2;claimed=true;
    }
    // Retry a bounded recent backlog; a failed result fetch must not block new fixture ingestion.
    stage="result-settlement";
    const settlement: SettlementReport[]=[];
    const cutoff=new Date(Date.now()-ELAPSED_GRACE_MS);
    const backlog=await db.match.groupBy({by:["matchDate"],where:{matchDate:{gte:shiftCalendarDate(date,-LOOKBACK_DAYS),lte:date},
      resultProcessed:false,kickoffUtc:{lte:cutoff}},_count:{_all:true}});
    const recent=await db.modelState.findMany({where:{key:{in:backlog.map(r=>settlementKey(r.matchDate))}},select:{key:true,value:true}});
    const attempts=new Map(recent.map(r=>[r.key,r.value]));
    const targets=chooseSettlementDates(backlog.map(r=>({date:r.matchDate,overdue:r._count._all,lastAttempt:attempts.get(settlementKey(r.matchDate))??null})),date);
    let settlementRetry=false;
    for(const prior of targets){
      const key=settlementKey(prior);
      const overdueBefore=backlog.find(r=>r.matchDate===prior)?._count._all??0;
      const save=async(r:SettlementReport)=>{
        const data={value:Date.parse(r.at),notes:JSON.stringify(r)};
        await db.modelState.upsert({where:{key},create:{key,...data},update:data});
      };
      let result:SettlementReport={date:prior,at:new Date().toISOString(),status:"running",overdue:overdueBefore,processed:0,predictionsEvaluated:0};
      await save(result);
      try{
        const processed=await processResultsForDate(prior);
        const overdue=await db.match.count({where:{matchDate:prior,resultProcessed:false,kickoffUtc:{lte:cutoff}}});
        result={date:prior,at:new Date().toISOString(),status:overdue?"pending":"complete",overdue,processed:processed.matchesProcessed,predictionsEvaluated:processed.predictionsEvaluated};
      }catch{
        result={...result,at:new Date().toISOString(),status:"failed"};
      }
      if(result.status!=="complete")settlementRetry=true;
      await save(result);
      settlement.push(result);
    }
    stage="model-training";
    await getOutcomeModel({retrain:true});
    const details=[];
    let needsRetry=settlementRetry;
    for (const day of [date,shiftCalendarDate(date,1)]) {
      stage="fixture-ingestion";
      await saveReport({date:day,at:new Date().toISOString(),stage,status:"running",sources:[]});
      const scraped=await runAllScrapers(day);
      const sources=sourceCoverage(scraped.results,day),status=coverageStatus(sources);
      await saveReport({date:day,at:new Date().toISOString(),stage,status:"running",sources});
      if(status!=="ready")needsRetry=true;
      if(status==="failed"||status==="unconfirmed"){
        await saveReport({date:day,at:new Date().toISOString(),stage,status,sources});
        details.push({date:day,fixtures:scraped.matchesStored,predictions:0,coverage:status,successfulSources:sources.filter(s=>s.status!=="failed").map(s=>s.source)});
        report=null;
        continue;
      }
      stage="prediction-generation";
      const predicted=await generatePredictionsForDate(day);
      stage="parlay-generation";
      // Do not freeze daily groups on fallback-only coverage before the scheduled retry.
      if(canFreezeCoverage(status,attempt))await buildAndPersistParlays(day);
      stage="statistical-reviews";
      const statistical=canFreezeCoverage(status,attempt)?await refreshStatisticalReviews(day):null;
      await saveReport({date:day,at:new Date().toISOString(),stage:"pipeline-complete",status,sources});
      details.push({date:day,fixtures:scraped.matchesStored,predictions:predicted.predictions,statistical,coverage:status,successfulSources:scraped.results.filter(x=>!x.error).map(x=>x.source)});
      report=null;
    }
    const result={status:needsRetry?"limited":"completed",at:new Date().toISOString(),attempt,settlement,details};
    await db.modelState.upsert({where:{key:PREVIEW_CRON_LAST},create:{key:PREVIEW_CRON_LAST,value:Date.now(),notes:JSON.stringify(result)},update:{value:Date.now(),notes:JSON.stringify(result)}});
    if(!needsRetry)await db.modelState.upsert({where:{key:"last_pipeline_run_date"},create:{key:"last_pipeline_run_date",value:Date.now(),notes:result.at},update:{value:Date.now(),notes:result.at}});
    await db.modelState.update({where:{key},data:{notes:needsRetry?(attempt===2?"failed-retry":"failed"):"completed"}});
    return NextResponse.json({ok:!needsRetry,...result},{status:needsRetry?503:200});
  } catch {
    if(claimed) {
      if(report){const previous=report as SyncReport;await saveReport({...previous,at:new Date().toISOString(),stage,status:"failed"}).catch(()=>{});}
      const result={status:"failed",at:new Date().toISOString(),attempt,stage};
      await db.modelState.upsert({where:{key:PREVIEW_CRON_LAST},create:{key:PREVIEW_CRON_LAST,value:Date.now(),notes:JSON.stringify(result)},update:{value:Date.now(),notes:JSON.stringify(result)}}).catch(()=>{});
      await db.modelState.update({where:{key},data:{notes:attempt===2?"failed-retry":"failed"}}).catch(()=>{});
    }
    return NextResponse.json({ok:false,error:"Preview synchronization failed"},{status:503});
  }
}
