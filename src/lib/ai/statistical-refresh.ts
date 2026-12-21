import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {statisticalReviews,STAT_MODELS} from "./statistical-models";
import {reviewKey,loadEnsemble} from "./ensemble-store";
import {buildModelParlays} from "./ensemble-parlays";
import {dedupeForDisplay} from "@/lib/dedupe-view";

/** Writes only in the isolated preview, from pre-match source data, once per model per match. */
export async function refreshStatisticalReviews(day:string){
 if(!previewSyncAllowed())throw new Error("Statistical refresh refused outside preview");
 const now=new Date();
 const matches=dedupeForDisplay(await db.match.findMany({where:{matchDate:day,status:"scheduled",kickoffUtc:{gt:now}},
  select:{id:true,matchDate:true,kickoffUtc:true,kickoffBrussels:true,homeTeam:true,awayTeam:true,status:true,homeScore:true,awayScore:true,
   oddsJson:true,bestBookOddsJson:true,h2hJson:true,createdAt:true,league:{select:{name:true}},
   predictions:{select:{market:true,selection:true,probability:true,coverage:true}},
   rawPredictions:{where:{source:{name:"espn"}},orderBy:{createdAt:"asc"},select:{payloadJson:true},take:1}}})).kept;
 const keys=matches.flatMap(m=>STAT_MODELS.map(model=>reviewKey(model,m.id)));
 const existing=new Set((keys.length?await db.modelState.findMany({where:{key:{in:keys}},select:{key:true}}):[]).map(row=>row.key));
 let stored=0;
 for(const match of matches){
  for(const review of statisticalReviews(match,match.rawPredictions[0]?.payloadJson??null,new Date())){
   if(+match.kickoffUtc<=Date.now())continue;
   const key=reviewKey(review.model,match.id);
   if(existing.has(key))continue;
   try{await db.modelState.create({data:{key,value:Date.parse(review.generatedAt),notes:JSON.stringify(review)}});existing.add(key);stored++;}
   catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
  }
 }
 // Freeze today only, separately from any future external-AI snapshots.
 let frozen=0;
 if(day===brusselsDateString()){
  const key="ensemble:stats-parlays:v1:"+day;
  if(!await db.modelState.findUnique({where:{key}})){
   const ensemble=await loadEnsemble(matches);
   const capturedAt=new Date();
   const groups=buildModelParlays(matches,[...STAT_MODELS],ensemble.byMatch,capturedAt)
      .filter(g=>g.legs.length>=2&&(g.model.startsWith("stats:")||g.model==="stats-consensus"));
   if(groups.length){
    const ids=[...new Set(groups.flatMap(g=>g.legs.map(l=>l.matchId)))];
    const current=await db.match.findMany({where:{id:{in:ids}},select:{id:true,status:true,kickoffUtc:true}});
    if(current.length===ids.length&&current.every(m=>m.status==="scheduled"&&+m.kickoffUtc>Date.now())){
     try{await db.modelState.create({data:{key,value:+capturedAt,notes:JSON.stringify({date:day,capturedAt:capturedAt.toISOString(),groups})}});frozen=groups.length;}
     catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
    }
   }
  }
 }
 return {matches:matches.length,stored,frozen};
}
