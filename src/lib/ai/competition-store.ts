import {loadParlayHistory} from "./parlay-history-store";
import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {dedupeForDisplay} from "@/lib/dedupe-view";
import {loadEnsemble} from "./ensemble-store";
import {buildModelParlays,isCompetitionCategory} from "./ensemble-parlays";

export const COMPETITION_PREFIX="ensemble:competition:v1:";
export const competitionKey=(id:string,day:string)=>COMPETITION_PREFIX+id+":"+day;
/** One immutable pre-kickoff snapshot per model/tier/day. New agents may
 * qualify later without rewriting existing frozen combinations. */
export async function freezeCompetitionForDate(day:string,mode:"stats"|"gemini"|"worker"|"all",onlyModels?:readonly string[]){
 if(!previewSyncAllowed()||day!==brusselsDateString())return 0;
 const matches=dedupeForDisplay(await db.match.findMany({where:{matchDate:day,status:"scheduled",kickoffUtc:{gt:new Date()}},
  select:{id:true,matchDate:true,kickoffUtc:true,kickoffBrussels:true,homeTeam:true,awayTeam:true,status:true,homeScore:true,awayScore:true,oddsJson:true,bestBookOddsJson:true,h2hJson:true,createdAt:true,league:{select:{name:true}},predictions:{select:{market:true,selection:true,probability:true,coverage:true}}}})).kept;
 const ensemble=await loadEnsemble(matches);
 const capturedAt=new Date();
 const {fit}=await loadParlayHistory();
 const groups=buildModelParlays(matches,ensemble.models,ensemble.byMatch,capturedAt,fit).filter(g=>isCompetitionCategory(g.category)&&g.legs.length>=2&&(!onlyModels||onlyModels.includes(g.model))&&(
  mode==="all"||mode==="stats"&&(g.model.startsWith("stats:")||g.model==="stats-consensus")||
  mode==="gemini"&&(g.model.startsWith("gemini:")||g.model==="consensus")||
  mode==="worker"&&(g.model.startsWith("ollama:")||g.model==="consensus")));
 if(!groups.length)return 0;
 const keys=groups.map(g=>competitionKey(g.id,day));
 const existing=new Set((await db.modelState.findMany({where:{key:{in:keys}},select:{key:true}})).map(x=>x.key));
 let stored=0;
 for(const g of groups){
  const key=competitionKey(g.id,day);if(existing.has(key))continue;
  const ids=g.legs.map(l=>l.matchId);
  const current=await db.match.findMany({where:{id:{in:ids}},select:{id:true,status:true,kickoffUtc:true}});
  if(current.length!==ids.length||current.some(x=>x.status!=="scheduled"||+x.kickoffUtc<=Date.now()))continue;
  try{await db.modelState.create({data:{key,value:+capturedAt,notes:JSON.stringify({date:day,capturedAt:capturedAt.toISOString(),groups:[g]})}});stored++;}
  catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
 }
 return stored;
}
