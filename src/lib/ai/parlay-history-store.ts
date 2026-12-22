import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {frozenAudit,type FrozenAudit} from "./ensemble-performance";
import {auditKey,summarizeParlayHistory,type ParlayFit,type GroupRecord} from "./parlay-history";
const REPORT="parlay-history:v1:report:",FIT="parlay-history:v1:fit:",SETTLED="parlay-history:v1:settled:";
const PREFIXES=["ensemble:parlays:v1:","ensemble:stats-parlays:v1:","ensemble:worker-parlays:v1:","ensemble:competition:v1:"];
type Report={version:1;day:string;at:string;total:number;records:GroupRecord[];uniqueGradedLegs:number;activeMarkets:number};
function parse<T>(s:string|null):T|null{try{return s?JSON.parse(s) as T:null;}catch{return null;}}
async function readRows(prefixes:string[]){
 const rows:{key:string;notes:string|null}[]=[];let cursor:string|undefined;
 for(;;){
  const next=await db.modelState.findMany({where:{AND:[{OR:prefixes.map(p=>({key:{startsWith:p}}))},...(cursor?[{key:{gt:cursor}}]:[])]},orderBy:{key:"asc"},take:250,select:{key:true,notes:true}});
  rows.push(...next);if(next.length<250)break;cursor=next[next.length-1].key;
 }
 return rows;
}
/** Regrade all original snapshots before today's fixtures. Archive fully graded
 * outcomes first-write only, retain raw captures and use prior confirmed grades
 * even if a fixture is subsequently unavailable. No API/provider calls. */
export async function refreshParlayHistory(now=new Date()){
 if(!previewSyncAllowed())throw new Error("Parlay history refused outside preview");
 const day=brusselsDateString(now);
 const rows=await readRows(PREFIXES);
 const snapshots=rows.flatMap(row=>{const s=parse<{date:string;groups:{legs:{matchId:string}[]}[]}>(row.notes);return s&&s.date===row.key.slice(-10)&&s.date<day&&/^\d{4}-\d{2}-\d{2}$/.test(s.date)&&Array.isArray(s.groups)?[s]:[];});
 const ids=[...new Set(snapshots.flatMap(s=>s.groups.flatMap(g=>Array.isArray(g?.legs)?g.legs.flatMap(l=>typeof l?.matchId==="string"?[l.matchId]:[]):[])))];
 const select={id:true,matchDate:true,kickoffUtc:true,homeTeam:true,awayTeam:true,status:true,resultProcessed:true,homeScore:true,awayScore:true,htHomeScore:true,htAwayScore:true,corners:true,cards:true} as const;
 const matches:Awaited<ReturnType<typeof fetchMatches>>=[];
 async function fetchMatches(batch:string[]){return db.match.findMany({where:{id:{in:batch}},select});}
 for(let i=0;i<ids.length;i+=250)matches.push(...await fetchMatches(ids.slice(i,i+250)));
 const audits=frozenAudit(snapshots,matches,now);
 const archived=new Map<string,FrozenAudit>();
 for(const row of await readRows([SETTLED])){
  const g=parse<FrozenAudit>(row.notes);
  if(g?.date&&g.date<day&&g.integrity==="verified"&&["won","lost","void"].includes(g.grade)&&Array.isArray(g.legs)&&g.legs.length>=2&&g.legs.every(l=>["won","lost","void"].includes(l.grade))&&row.key===SETTLED+auditKey(g))archived.set(auditKey(g),g);
 }
 for(const g of audits){
  const key=auditKey(g);
  if(archived.has(key)||g.integrity!=="verified"||g.legs.some(l=>l.grade==="ungraded"))continue;
  try{await db.modelState.create({data:{key:SETTLED+key,value:+now,notes:JSON.stringify(g)}});archived.set(key,g);}
  catch(e){if((e as {code?:string}).code!=="P2002")throw e;const existing=await db.modelState.findUnique({where:{key:SETTLED+key}});const stored=parse<FrozenAudit>(existing?.notes??null);if(stored)archived.set(key,stored);}
 }
 const reviewed=new Map(audits.map(g=>[auditKey(g),g]));
 for(const [k,g] of archived)reviewed.set(k,g);
 const {fit,...counts}=summarizeParlayHistory([...reviewed.values()]);
 const report:Report={version:1,day,at:now.toISOString(),...counts};
 const data={value:+now,notes:JSON.stringify(report)};
 await db.modelState.upsert({where:{key:REPORT+day},create:{key:REPORT+day,...data},update:data});
 // Keep each day's selection-policy fit fixed. Later result corrections may update reports but not the historical choices.
 try{await db.modelState.create({data:{key:FIT+day,value:+now,notes:JSON.stringify({version:1,day,fit})}});}catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
 return {total:report.total,archived:archived.size,activeMarkets:report.activeMarkets,uniqueGradedLegs:report.uniqueGradedLegs};
}
export async function loadParlayHistory(day=brusselsDateString()){
 if(!previewSyncAllowed())return {report:null,fit:{} as ParlayFit};
 const [r,f]=await Promise.all([
  db.modelState.findFirst({where:{key:{startsWith:REPORT,lte:REPORT+day}},orderBy:{key:"desc"},select:{notes:true}}),
  db.modelState.findFirst({where:{key:{startsWith:FIT,lte:FIT+day}},orderBy:{key:"desc"},select:{notes:true}})
 ]);
 const report=parse<Report>(r?.notes??null),fit=parse<{version:number;day:string;fit:ParlayFit}>(f?.notes??null);
 return {report:report?.version===1&&report.day<=day&&Array.isArray(report.records)?report:null,fit:fit?.version===1&&fit.day<=day&&fit.fit?fit.fit:{} as ParlayFit};
}

export async function loadArchivedParlays(day:string){
 if(!previewSyncAllowed())return [];
 const rows=await readRows([SETTLED+day+":"]);
 return rows.flatMap(r=>{const g=parse<FrozenAudit>(r.notes);return g?.date===day&&g.integrity==="verified"&&Array.isArray(g.legs)&&g.legs.length>=2&&g.legs.every(l=>["won","lost","void"].includes(l.grade))&&r.key===SETTLED+auditKey(g)?[g]:[];});
}
