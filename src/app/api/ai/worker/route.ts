import {refreshGeminiFromHeartbeat} from "@/lib/ai/preview-gemini-refresh";
import {NextRequest,NextResponse,after} from "next/server";
import {db} from "@/lib/db";
import {localModels} from "@/lib/ai/ensemble";
import {workerConfigured,workerAuthorized,workerDateAllowed,workerVotes,matchIdAllowed,WORKER_HEARTBEAT_KEY,heartbeatModels} from "@/lib/ai/preview-worker-policy";
import {workerEvidence} from "@/lib/ai/preview-worker-evidence";
import {brusselsDateString} from "@/lib/time/brussels";
import {dedupeForDisplay} from "@/lib/dedupe-view";
import {reviewKey,loadEnsemble} from "@/lib/ai/ensemble-store";
import {buildModelParlays,isCompetitionCategory} from "@/lib/ai/ensemble-parlays";
import {freezeCompetitionForDate} from "@/lib/ai/competition-store";
export const dynamic="force-dynamic";
export const maxDuration=60;
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
function gate(req:NextRequest){
 if(!workerConfigured())return json({error:"Preview worker not configured"},404);
 if(!workerAuthorized(req.headers.get("authorization")))return json({error:"Unauthorized"},401);
 return null;
}
const select={id:true,matchDate:true,kickoffUtc:true,kickoffBrussels:true,homeTeam:true,awayTeam:true,leagueId:true,status:true,
 homeScore:true,awayScore:true,oddsJson:true,bestBookOddsJson:true,h2hJson:true,createdAt:true,league:{select:{name:true}},
 predictions:{select:{market:true,selection:true,probability:true,coverage:true}},
 rawPredictions:{where:{source:{name:"espn"}},orderBy:{createdAt:"desc" as const},take:3,select:{payloadJson:true}}} as const;
async function fixtures(date:string,now:Date){
 return dedupeForDisplay(await db.match.findMany({where:{matchDate:date,status:"scheduled",kickoffUtc:{gt:now}},
  select,orderBy:{kickoffUtc:"asc"},take:250})).kept;
}
async function queue(date:string,now:Date){
 const matches=await fixtures(date,now);
 const models=localModels();
 const keys=matches.flatMap(m=>models.map(model=>reviewKey("ollama:"+model,m.id)));
 const stored=new Set((keys.length?await db.modelState.findMany({where:{key:{in:keys}},select:{key:true}}):[]).map(r=>r.key));
 const tasks=matches.flatMap(match=>{
  const task=workerEvidence(match,now);
  return task?models.filter(m=>!stored.has(reviewKey("ollama:"+m,match.id))).map(model=>({...task,model})):[];
 });
 return {tasks:tasks.slice(0,20),remaining:tasks.length,models,remainingByModel:Object.fromEntries(models.map(model=>[model,tasks.filter(t=>t.model===model).length]))};
}
export async function GET(req:NextRequest){
 const denied=gate(req);if(denied)return denied;
 const now=new Date(),date=req.nextUrl.searchParams.get("date")??brusselsDateString(now);
 if(!workerDateAllowed(date,now))return json({error:"Today or tomorrow only"},400);
 try{return json({ok:true,date,...await queue(date,now)});}catch{return json({error:"Worker queue unavailable"},503);}
}
async function limitedJson(req:NextRequest){
 if(Number(req.headers.get("content-length"))>8192||!req.body)return null;
 const reader=req.body.getReader(),decoder=new TextDecoder();
 let total=0,text="";
 try{
  while(true){const {done,value}=await reader.read();if(done)break;
   total+=value.byteLength;if(total>8192){await reader.cancel();return null;}
   text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode()) as unknown;
 }catch{return null;}
}
async function freeze(date:string,now:Date){
 if(date!==brusselsDateString(now))return json({error:"Only today's groups can be frozen"},400);
 const key="ensemble:worker-parlays:v1:"+date;
 const pending=await queue(date,now);
 // A failed or offline model must not prevent a completed independent model from competing.
 const ready=pending.models.filter(m=>pending.remainingByModel[m]===0).map(m=>"ollama:"+m);
 if(pending.remaining===0)ready.push("consensus");
 const competitionFrozen=ready.length?await freezeCompetitionForDate(date,"worker",ready):0;
 if(pending.remaining>0)return json({ok:true,status:"partial queue",competitionFrozen,remaining:pending.remaining});
 if(await db.modelState.findUnique({where:{key}}))return json({ok:true,status:"already frozen",competitionFrozen});
 const matches=await fixtures(date,now),ensemble=await loadEnsemble(matches);
 const capturedAt=new Date();
 const groups=buildModelParlays(matches,ensemble.models,ensemble.byMatch,capturedAt)
 .filter(g=>!isCompetitionCategory(g.category)&&g.legs.length>=2&&(g.model.startsWith("ollama:")||g.model==="consensus"));
 if(!groups.length)return json({ok:true,status:"no eligible groups",competitionFrozen});
 const ids=[...new Set(groups.flatMap(g=>g.legs.map(l=>l.matchId)))];
 const current=await db.match.findMany({where:{id:{in:ids}},select:{id:true,status:true,kickoffUtc:true}});
 if(current.length!==ids.length||current.some(m=>m.status!=="scheduled"||+m.kickoffUtc<=Date.now()))return json({error:"Fixture changed"},409);
 try{await db.modelState.create({data:{key,value:+capturedAt,notes:JSON.stringify({date,capturedAt:capturedAt.toISOString(),groups})}});}
 catch(e){if((e as {code?:string}).code==="P2002")return json({ok:true,status:"already frozen"});throw e;}
 return json({ok:true,status:"frozen",groups:groups.length,competitionFrozen});
}
export async function POST(req:NextRequest){
 const denied=gate(req);if(denied)return denied;
 const raw=await limitedJson(req);
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return json({error:"Invalid request"},400);
 const body=raw as Record<string,unknown>,now=new Date();
 if(typeof body.date!=="string"||!workerDateAllowed(body.date,now))return json({error:"Today or tomorrow only"},400);
 try{
  if(body.action==="heartbeat"){
   if(body.date!==brusselsDateString(now))return json({error:"Heartbeat requires today"},400);
   const models=heartbeatModels(body.models,localModels());if(!models)return json({error:"Invalid installed models"},400);
   const data={value:+now,notes:JSON.stringify(models)};
   await db.modelState.upsert({where:{key:WORKER_HEARTBEAT_KEY},create:{key:WORKER_HEARTBEAT_KEY,...data},update:data});
   after(async()=>{try{await refreshGeminiFromHeartbeat();}catch{console.warn("[preview-gemini] heartbeat refresh unavailable");}});
   return json({ok:true,status:"connected",models});
  }
  if(body.action==="freeze")return await freeze(body.date,now);
  if(body.action!=="review"||!matchIdAllowed(body.matchId)||typeof body.model!=="string"||!localModels().includes(body.model)||
     typeof body.evidenceHash!=="string"||!/^[0-9a-f]{64}$/.test(body.evidenceHash))return json({error:"Invalid review"},400);
  const match=await db.match.findUnique({where:{id:body.matchId},select});
  if(!match||match.matchDate!==body.date||match.status!=="scheduled"||+match.kickoffUtc<=+now)return json({error:"Fixture not eligible"},409);
  const model="ollama:"+body.model,key=reviewKey(model,match.id);
  if(await db.modelState.findUnique({where:{key}}))return json({ok:true,status:"cached"});
  const task=workerEvidence(match,now);
  if(!task||task.evidenceHash!==body.evidenceHash)return json({error:"Evidence changed; fetch a new task"},409);
  const picks=workerVotes(body.picks,task.options);
  if(!picks)return json({error:"Unsupported or duplicate selections"},400);
  const latest=await db.match.findUnique({where:{id:match.id},select:{status:true,kickoffUtc:true}});
  const generatedAt=new Date();
  if(!latest||latest.status!=="scheduled"||+latest.kickoffUtc!==+match.kickoffUtc||+latest.kickoffUtc<=+generatedAt)return json({error:"Fixture changed or started"},409);
  const review={model,generatedAt:generatedAt.toISOString(),picks,origin:"authorized-local-worker",evidenceHash:task.evidenceHash};
  try{await db.modelState.create({data:{key,value:+generatedAt,notes:JSON.stringify(review)}});}
  catch(e){if((e as {code?:string}).code==="P2002")return json({ok:true,status:"cached"});throw e;}
  return json({ok:true,status:"stored",picks:picks.length});
 }catch{return json({error:"Worker submission failed"},503);}
}
