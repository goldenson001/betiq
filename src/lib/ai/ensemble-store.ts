import {db} from "@/lib/db";
import {loadAnalyses} from "./analyses-store";
import {modelIds,validReview,type VotesByModel} from "./ensemble";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {ARCHIVE_MODEL} from "./archive-model";
import {STAT_MODELS} from "./statistical-models";
export const reviewKey=(model:string,id:string)=>"ensemble:v2:"+model+":"+id;
export async function loadEnsemble(matches:{id:string;kickoffUtc:Date|string;homeTeam:string;awayTeam:string}[]) {
  const models=[...modelIds(),...(previewSyncAllowed()?[...STAT_MODELS,ARCHIVE_MODEL]:[])], byMatch:Record<string,VotesByModel>={};
  if(!models.length||!matches.length)return {models,byMatch};
  const local=models.filter(m=>!m.startsWith("gemini:"));
  const keys=matches.flatMap(m=>local.flatMap(model=>[reviewKey(model,m.id),"ensemble:v1:"+model+":"+m.id]));
  const [rows,gemini]=await Promise.all([
    keys.length?db.modelState.findMany({where:{key:{in:keys}},select:{key:true,notes:true}}):[],
    models.some(m=>m.startsWith("gemini:"))?loadAnalyses(matches.map(m=>m.id)):new Map(),
  ]);
  const stored=new Map(rows.map(r=>[r.key,r.notes]));
  for(const match of matches) {
    const reviews:VotesByModel={};
    for(const model of models) {
      try {
        const g=gemini.get(match.id);
        const raw=model.startsWith("gemini:")?(g?{...g,model:"gemini:"+g.model}:null):JSON.parse(stored.get(reviewKey(model,match.id))??stored.get("ensemble:v1:"+model+":"+match.id)??"null");
        const review=validReview(raw,model,match.kickoffUtc,new Date(),match);
        if(review)reviews[model]=review;
      } catch { /* malformed or missing review */ }
    }
    byMatch[match.id]=reviews;
  }
  return {models,byMatch};
}
