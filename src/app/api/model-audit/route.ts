import {NextRequest,NextResponse} from "next/server";
import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {shiftCalendarDate} from "@/lib/sync-coverage";
import {dedupeForDisplay} from "@/lib/dedupe-view";
import {loadEnsemble} from "@/lib/ai/ensemble-store";
import {modelPerformance,frozenPerformance,frozenAudit} from "@/lib/ai/ensemble-performance";
import type {VotesByModel} from "@/lib/ai/ensemble";
export const dynamic="force-dynamic";
export const maxDuration=60;
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});
const LIMIT=5000;
export async function GET(req:NextRequest){
 if(!previewSyncAllowed())return json({error:"Not found"},404);
 const requested=req.nextUrl.searchParams.get("days")??"14";
 if(!["7","14","30"].includes(requested))return json({error:"Select a 7, 14 or 30 day window"},400);
 const days=Number(requested),now=new Date(),today=brusselsDateString(now),from=shiftCalendarDate(today,1-days);
 try{
  const all=await db.match.findMany({where:{matchDate:{gte:from,lte:today}},
   select:{id:true,matchDate:true,kickoffUtc:true,homeTeam:true,awayTeam:true,leagueId:true,status:true,resultProcessed:true,
    homeScore:true,awayScore:true,htHomeScore:true,htAwayScore:true,corners:true,cards:true,createdAt:true,
    bestBookOddsJson:true,h2hJson:true,predictions:{select:{id:true}}},
   orderBy:{kickoffUtc:"asc"},take:LIMIT+1});
  if(all.length>LIMIT)return json({error:"Too many fixture records for this window; use a shorter window"},413);
  const kept=dedupeForDisplay(all).kept;
  const reviews:Record<string,VotesByModel>={},models=new Set<string>();
  // Bound DB query size even when multiple external models are configured.
  for(let i=0;i<Math.max(1,kept.length);i+=100){
   const part=await loadEnsemble(kept.slice(i,i+100));
   for(const name of part.models)models.add(name);
   Object.assign(reviews,part.byMatch);
  }
  const dates=Array.from({length:days},(_,i)=>shiftCalendarDate(from,i));
  const rows=await db.modelState.findMany({where:{key:{in:dates.flatMap(d=>["ensemble:parlays:v1:"+d,"ensemble:stats-parlays:v1:"+d,"ensemble:worker-parlays:v1:"+d])}},select:{key:true,notes:true}});
  const snapshots=rows.flatMap(r=>{try{
   const data=r.notes?JSON.parse(r.notes):null;return data?.date===r.key.slice(-10)?[data]:[];
  }catch{return [];}});
  const audits=frozenAudit(snapshots,all,now);
  const frozen=frozenPerformance(snapshots,all);
  return json({ok:true,days,from,to:today,asOf:now.toISOString(),fixtures:kept.length,processed:kept.filter(m=>m.status==="finished"&&m.resultProcessed).length,
    models:modelPerformance(kept,[...models],reviews,now),frozen,integrity:{snapshotRows:rows.length,parsedSnapshots:snapshots.length,verified:audits.filter(x=>x.integrity==="verified").length,unverified:audits.filter(x=>x.integrity==="unverified").length}});
 }catch{return json({error:"Model audit unavailable"},503);}
}
