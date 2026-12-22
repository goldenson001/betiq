import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {reserveFreeRequest} from "@/lib/free-provider-budget";
import {dedupeForDisplay} from "@/lib/dedupe-view";
import {brusselsDateString} from "@/lib/time/brussels";
import {workerEvidence} from "./preview-worker-evidence";
import {workerVotes,workerDateAllowed} from "./preview-worker-policy";
import {reviewKey} from "./ensemble-store";
import {freezeCompetitionForDate} from "./competition-store";
import {CLOUD_PROVIDERS,CLOUD_DAILY_LIMIT,CLOUD_COOLDOWN_MS,CLOUD_BATCH_LIMIT,cloudId,configuredCloudProviders,cloudAttemptKey,cloudReportKey,type CloudProvider} from "./cloud-provider-policy";
import {requestCloudReview,CloudReviewError} from "./cloud-provider-client";

async function claim(provider:CloudProvider,day:string,now:Date){
 const key=cloudAttemptKey(provider,day);
 try{await db.modelState.create({data:{key,value:+now,notes:"attempt"}});return true;}
 catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
 const result=await db.modelState.updateMany({where:{key,value:{lte:+now-CLOUD_COOLDOWN_MS}},data:{value:+now,notes:"attempt"}});
 return result.count===1;
}
async function refreshProvider(provider:CloudProvider,day:string){
 const model=cloudId(provider),reportKey=cloudReportKey(provider,day);
 const report=async(status:string,generated=0,httpStatus:number|null=null)=>{
  const data={value:Date.now(),notes:JSON.stringify({status,generated,httpStatus})};
  await db.modelState.upsert({where:{key:reportKey},create:{key:reportKey,...data},update:data});
  return {model,status,generated,httpStatus};
 };
 try{
  const now=new Date();
  const matches=dedupeForDisplay(await db.match.findMany({where:{matchDate:day,status:"scheduled",kickoffUtc:{gt:now}},
   select:{id:true,matchDate:true,kickoffUtc:true,kickoffBrussels:true,homeTeam:true,awayTeam:true,leagueId:true,status:true,
    homeScore:true,awayScore:true,oddsJson:true,bestBookOddsJson:true,h2hJson:true,createdAt:true,league:{select:{name:true}},
    predictions:{select:{market:true,selection:true,probability:true,coverage:true}},
    rawPredictions:{where:{source:{name:"espn"}},orderBy:{createdAt:"desc"},take:3,select:{payloadJson:true}}},
   orderBy:{kickoffUtc:"asc"},take:250})).kept;
  const keys=matches.map(m=>reviewKey(model,m.id));
  const stored=new Set((keys.length?await db.modelState.findMany({where:{key:{in:keys}},select:{key:true}}):[]).map(r=>r.key));
  const tasks=matches.filter(m=>!stored.has(reviewKey(model,m.id))).flatMap(m=>{const task=workerEvidence(m,now);return task?[task]:[];}).slice(0,CLOUD_BATCH_LIMIT);
  const prefix='Return {"reviews":[{"matchId":"exact supplied id","picks":[{"market":"exact option name","selection":"exact allowed selection"}]}]}. At most one pick per market; use only supplied options. Do not copy any other model. Fixtures: ';
  while(tasks.length&&prefix.length+JSON.stringify(tasks).length>12000)tasks.pop();
  if(!tasks.length)return await report("no-pending");
  if(!await claim(provider,day,now))return {model,status:"cooldown",generated:0};
  if(!await reserveFreeRequest(provider,now))return await report("budget-unavailable");
  const rows=await requestCloudReview(provider,process.env[CLOUD_PROVIDERS[provider].key]??"",prefix+JSON.stringify(tasks));
  const counts=new Map<string,number>();
  for(const row of rows){if(row&&typeof row==="object"&&"matchId" in row&&typeof row.matchId==="string")counts.set(row.matchId,(counts.get(row.matchId)??0)+1);}
  let generated=0;
  for(const row of rows){
   if(!row||typeof row!=="object"||!("matchId" in row)||typeof row.matchId!=="string"||!("picks" in row)||counts.get(row.matchId)!==1)continue;
   const task=tasks.find(t=>t.matchId===row.matchId);if(!task)continue;
   const picks=workerVotes(row.picks,task.options);if(!picks)continue;
   const latest=await db.match.findUnique({where:{id:task.matchId},select:{status:true,kickoffUtc:true,matchDate:true}});
   const generatedAt=new Date();
   if(!latest||latest.matchDate!==day||latest.status!=="scheduled"||latest.kickoffUtc.toISOString()!==task.kickoffUtc||+latest.kickoffUtc<=+generatedAt)continue;
   const key=reviewKey(model,task.matchId);
   try{await db.modelState.create({data:{key,value:+generatedAt,notes:JSON.stringify({model,generatedAt:generatedAt.toISOString(),picks,origin:"cloud-review",evidenceHash:task.evidenceHash})}});generated++;}
   catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
  }
  return await report(generated?"stored":"no-valid-output",generated);
 }catch(e){return await report(e instanceof CloudReviewError?e.kind:"unavailable",0,e instanceof CloudReviewError?e.status:null).catch(()=>({model,status:"unavailable",generated:0}));}
}
export async function refreshPreviewCloud(day:string){
 if(!previewSyncAllowed()||!workerDateAllowed(day,new Date()))return [];
 const providers=configuredCloudProviders();
 const result=await Promise.all(providers.map(p=>refreshProvider(p,day)));
 if(providers.length&&day===brusselsDateString()){
  try{await freezeCompetitionForDate(day,"all",[...providers.map(cloudId),...(providers.length>=2?["cloud-consensus"]:[])]);}catch{console.warn("[preview-cloud] competition freeze unavailable");}
 }
 return result;
}
export async function cloudIntegrationStatus(day:string,now=new Date()){
 if(!previewSyncAllowed())return [];
 return Promise.all(configuredCloudProviders().map(async p=>{
  const model=cloudId(p);
  const [budget,last,reviews]=await Promise.all([
   db.modelState.findUnique({where:{key:"previewProviderBudget:v1:"+p+":"+now.toISOString().slice(0,10)},select:{value:true}}),
   db.modelState.findUnique({where:{key:cloudReportKey(p,day)},select:{value:true,notes:true}}),
   db.modelState.count({where:{key:{startsWith:reviewKey(model,"")}}})
  ]);
  let status="never",httpStatus:number|null=null;
  try{const r=JSON.parse(last?.notes??"null");if(["stored","no-pending","no-valid-output","budget-unavailable","provider","transport","output","configuration","unavailable"].includes(r?.status))status=r.status;
   if(Number.isInteger(r?.httpStatus)&&r.httpStatus>=100&&r.httpStatus<=599)httpStatus=r.httpStatus;}catch{}
  return {model,configured:true,status,httpStatus,storedReviews:reviews,quotaUsed:budget?.value??0,quotaLimit:CLOUD_DAILY_LIMIT,lastAttempt:last&&Number.isFinite(last.value)?new Date(last.value).toISOString():null};
 }));
}
