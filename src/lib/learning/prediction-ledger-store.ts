import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {shiftCalendarDate} from "@/lib/sync-coverage";
import {dedupeForDisplay} from "@/lib/dedupe-view";
import {createCapture,settleCapture,samplesFrom,fitLedger,validCapture,type Capture,type Settlement,type LearningFit} from "./prediction-ledger";
const CAP="prediction-ledger:v1:capture:",SET="prediction-ledger:v1:result:",FIT="prediction-ledger:v1:fit:";
const LIMIT=5000;
function parse<T>(notes:string|null):T|null{try{return notes?JSON.parse(notes) as T:null;}catch{return null;}}
async function insert(key:string,data:unknown){try{await db.modelState.create({data:{key,value:Date.now(),notes:JSON.stringify(data)}});return true;}catch(e){if((e as {code?:string}).code!=="P2002")throw e;return false;}}
const scope=()=>{if(!previewSyncAllowed())throw new Error("Ledger refused outside preview");};
async function captures(from:string,to:string){
 const rows=await db.modelState.findMany({where:{key:{gte:CAP+from+":",lte:CAP+to+":\uffff"}},take:LIMIT+1,orderBy:{key:"asc"}});
 if(rows.length>LIMIT)throw new Error("Ledger window too large");
 return rows.flatMap(r=>{const c=parse<Capture>(r.notes);return c&&validCapture(c)?[c]:[];});
}
async function resultsFor(cs:Capture[]){
 const output=new Map<string,Settlement>();
 for(let i=0;i<cs.length;i+=100){
  const rows=await db.modelState.findMany({where:{key:{in:cs.slice(i,i+100).map(c=>SET+c.date+":"+c.matchId)}}});
  for(const row of rows){const s=parse<Settlement>(row.notes);if(s?.version===1)output.set(s.date+":"+s.matchId,s);}
 }
 return output;
}
export async function trainPredictionLedger(now=new Date()){
 scope();const date=brusselsDateString(now),from=shiftCalendarDate(date,-30),cs=await captures(from,shiftCalendarDate(date,-1)),stored=await resultsFor(cs);
 let settled=0;
 const todo=cs.filter(c=>!stored.has(c.date+":"+c.matchId));
 for(let i=0;i<todo.length;i+=100){
  const batch=todo.slice(i,i+100),ms=await db.match.findMany({where:{id:{in:batch.map(c=>c.matchId)},status:"finished",resultProcessed:true},select:{id:true,homeTeam:true,awayTeam:true,status:true,resultProcessed:true,homeScore:true,awayScore:true,htHomeScore:true,htAwayScore:true,corners:true,cards:true}});
  const map=new Map(ms.map(m=>[m.id,m]));
  for(const c of batch){const m=map.get(c.matchId);if(!m)continue;const s=settleCapture(c,m,now);if(s&&await insert(SET+c.date+":"+c.matchId,s)){stored.set(c.date+":"+c.matchId,s);settled++;}}
 }
 const samples=cs.flatMap(c=>{const s=stored.get(c.date+":"+c.matchId);return s?samplesFrom(c,s):[];});
 const fit=fitLedger(samples,date,now);
 // Frozen first fit for each day, retry or redeploy cannot alter the historical policy.
 await insert(FIT+date,fit);
 return {settled,samples:samples.length,markets:fit.markets.length,active:fit.markets.filter(m=>m.active).length};
}
export async function capturePredictionLedger(day:string){
 scope();const now=new Date(),date=brusselsDateString(now);
 const row=await db.modelState.findUnique({where:{key:FIT+date}}),fit=parse<LearningFit>(row?.notes??null);
 const matches=dedupeForDisplay(await db.match.findMany({where:{matchDate:day,status:"scheduled",kickoffUtc:{gt:now}},select:{id:true,matchDate:true,kickoffUtc:true,homeTeam:true,awayTeam:true,status:true,createdAt:true,bestBookOddsJson:true,h2hJson:true,leagueId:true,predictions:{select:{market:true,selection:true,probability:true,coverage:true,createdAt:true}}}})).kept;
 let stored=0,picks=0;
 for(const m of matches){const c=createCapture(m,new Date(),fit?.version===1?fit:null);if(c&&await insert(CAP+day+":"+m.id,c)){stored++;picks+=c.picks.length;}}
 return {matches:matches.length,stored,picks};
}
export async function readPredictionLedger(day:string){
 scope();const cs=await captures(day,day),results=await resultsFor(cs),row=await db.modelState.findUnique({where:{key:FIT+day}});
 const fit=parse<LearningFit>(row?.notes??null);
 const entries=cs.map(c=>({capture:c,settlement:results.get(c.date+":"+c.matchId)??null}));
 const picks=cs.reduce((n,c)=>n+c.picks.length,0),samples=entries.flatMap(x=>x.settlement?samplesFrom(x.capture,x.settlement):[]);
 const scored=entries.flatMap(x=>x.settlement?x.capture.picks.flatMap((p,i)=>p.challenger!==null&&["won","lost"].includes(x.settlement!.grades[i])?[{raw:(p.probability-(x.settlement!.grades[i]==="won"?1:0))**2,learned:(p.challenger-(x.settlement!.grades[i]==="won"?1:0))**2}]:[]):[]);
 return {day,fixtures:cs.length,picks,graded:samples.length,settled:entries.filter(e=>e.settlement).length,fit,comparison:{n:scored.length,rawBrier:scored.length?scored.reduce((n,p)=>n+p.raw,0)/scored.length:null,challengerBrier:scored.length?scored.reduce((n,p)=>n+p.learned,0)/scored.length:null},entries};
}
