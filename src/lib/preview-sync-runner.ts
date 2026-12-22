import {refreshPreviewCloud} from "@/lib/ai/preview-cloud-refresh";
import {refreshParlayHistory} from "@/lib/ai/parlay-history-store";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { runAllScrapers } from "@/lib/scrapers/orchestrator";
import { generatePredictionsForDate } from "@/lib/prediction/engine";
import { buildAndPersistParlays } from "@/lib/confidence/engine";
import { processResultsForDate } from "@/lib/learning/feedback";
import { refreshPreviewGemini } from "@/lib/ai/preview-gemini-refresh";
import { refreshStatisticalReviews } from "@/lib/ai/statistical-refresh";
import {trainPredictionLedger,capturePredictionLedger} from "@/lib/learning/prediction-ledger-store";
import { getOutcomeModel } from "@/lib/learning/outcome-model";
import { previewSyncAllowed, PREVIEW_CRON_LAST, retryableClaim, PREVIEW_RETRY_DELAY_MS } from "@/lib/preview-sync-policy";

import { coverageStatus, sourceCoverage, reportKey, canFreezeCoverage, shiftCalendarDate, type SyncReport } from "@/lib/sync-coverage";

import {chooseSettlementDates,settlementKey,LOOKBACK_DAYS,ELAPSED_GRACE_MS,type SettlementReport} from "@/lib/learning/settlement-policy";

const response=(body:unknown,options:{status?:number}={})=>({body,status:options.status??200});
/** Only invoked by an authenticated route or the isolated preview deployment seed. */
export async function runPreviewSync(trigger:"scheduled"|"build-catchup") {
  if(!previewSyncAllowed()||(trigger==="build-catchup"&&process.env.BETIQ_PREVIEW_INIT_SCHEMA!=="1"))return response({ok:false,error:"Not found"},{status:404});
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
    try {
      await db.modelState.create({data:{key,value:Date.now(),notes:"running"}});
      claimed = true;
    } catch (e) {
      if ((e as {code?:string}).code !== "P2002") throw e;
      const existing=await db.modelState.findUnique({where:{key}});
      const now=Date.now();
      if(!existing||!retryableClaim(existing.notes,existing.value,now)){
        // A daily fixture claim must not prevent newly configured agents from catching up.
        // Only run independently after the fixture pipeline finished (not while it is in flight).
        if(existing?.notes==="completed"){
          const cloud=await refreshPreviewCloud(date).catch(()=>[]);
          const tomorrowCloud=await refreshPreviewCloud(shiftCalendarDate(date,1)).catch(()=>[]);
          return response({ok:true,status:"already-claimed",date,cloud,tomorrowCloud});
        }
        return response({ok:true,status:"already-claimed",date});
      }
      const updated=await db.modelState.updateMany({where:{key,notes:existing.notes,value:{lte:now-PREVIEW_RETRY_DELAY_MS}},data:{notes:"running-retry",value:now}});
      if(updated.count!==1)return response({ok:true,status:"already-claimed",date});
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
    const learning=await trainPredictionLedger();
    const parlayHistory=await refreshParlayHistory().catch(()=>({status:"unavailable"}));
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
      stage="prediction-ledger";
      const ledger=await capturePredictionLedger(day);
      stage="parlay-generation";
      // Do not freeze daily groups on fallback-only coverage before the scheduled retry.
      if(canFreezeCoverage(status,attempt))await buildAndPersistParlays(day);
      stage="statistical-reviews";
      const statistical=canFreezeCoverage(status,attempt)?await refreshStatisticalReviews(day):null;
      stage="gemini-reviews";
      const gemini=await refreshPreviewGemini(day);
      stage="cloud-reviews";
      const cloud=await refreshPreviewCloud(day).catch(()=>[]);
      await saveReport({date:day,at:new Date().toISOString(),stage:"pipeline-complete",status,sources});
      details.push({date:day,fixtures:scraped.matchesStored,predictions:predicted.predictions,statistical,gemini,cloud,ledger,coverage:status,successfulSources:scraped.results.filter(x=>!x.error).map(x=>x.source)});
      report=null;
    }
    const result={status:needsRetry?"limited":"completed",trigger,at:new Date().toISOString(),attempt,settlement,learning,parlayHistory,details};
    await db.modelState.upsert({where:{key:PREVIEW_CRON_LAST},create:{key:PREVIEW_CRON_LAST,value:Date.now(),notes:JSON.stringify(result)},update:{value:Date.now(),notes:JSON.stringify(result)}});
    if(!needsRetry)await db.modelState.upsert({where:{key:"last_pipeline_run_date"},create:{key:"last_pipeline_run_date",value:Date.now(),notes:result.at},update:{value:Date.now(),notes:result.at}});
    await db.modelState.update({where:{key},data:{notes:needsRetry?(attempt===2?"failed-retry":"failed"):"completed"}});
    return response({ok:!needsRetry,...result},{status:needsRetry?503:200});
  } catch {
    if(claimed) {
      if(report){const previous=report as SyncReport;await saveReport({...previous,at:new Date().toISOString(),stage,status:"failed"}).catch(()=>{});}
      const result={status:"failed",trigger,at:new Date().toISOString(),attempt,stage};
      await db.modelState.upsert({where:{key:PREVIEW_CRON_LAST},create:{key:PREVIEW_CRON_LAST,value:Date.now(),notes:JSON.stringify(result)},update:{value:Date.now(),notes:JSON.stringify(result)}}).catch(()=>{});
      await db.modelState.update({where:{key},data:{notes:attempt===2?"failed-retry":"failed"}}).catch(()=>{});
    }
    return response({ok:false,error:"Preview synchronization failed"},{status:503});
  }
}
