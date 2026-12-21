import { db } from "@/lib/db";
import { recoverEspnMoneyline } from "@/lib/scrapers/recover-espn-moneyline";
import { previewSyncAllowed } from "@/lib/preview-sync-policy";

/** Bound to the preview schema, upcoming matches and immutable source evidence. */
export async function recoverPreviewPrices(days:string[]) {
  if(!previewSyncAllowed()||process.env.BETIQ_PREVIEW_INIT_SCHEMA!=="1") throw new Error("Preview price repair refused");
  const now=new Date();
  const matches=await db.match.findMany({
    where:{matchDate:{in:days},status:"scheduled",kickoffUtc:{gt:now}},
    select:{id:true,homeTeam:true,awayTeam:true,status:true,kickoffUtc:true,oddsJson:true,
      rawPredictions:{where:{source:{name:"espn"}},orderBy:{createdAt:"asc"},select:{payloadJson:true},take:1}},
  });
  let recovered=0;
  for(const match of matches){
    const raw=match.rawPredictions[0];
    if(!raw)continue;
    const oddsJson=recoverEspnMoneyline(match,raw.payloadJson,now);
    if(!oddsJson)continue;
    const updated=await db.match.updateMany({where:{id:match.id,status:"scheduled",kickoffUtc:{gt:new Date()},oddsJson:match.oddsJson},data:{oddsJson}});
    recovered+=updated.count;
  }
  console.log("[preview-price-recovery]",{checked:matches.length,recovered});
}
