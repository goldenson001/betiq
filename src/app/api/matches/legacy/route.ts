import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { previewSyncAllowed } from "@/lib/preview-sync-policy";
import { compareCapturedMatch } from "@/lib/prediction/legacy/replay";
export const dynamic = "force-dynamic";
export async function GET(req:NextRequest){
 if(!previewSyncAllowed())return NextResponse.json({error:"Preview only"},{status:404});
 const id=req.nextUrl.searchParams.get("matchId");
 if(!id||id.length>100)return NextResponse.json({error:"Invalid match"},{status:400});
 try {
  const match=await db.match.findUnique({where:{id},select:{id:true,homeTeam:true,awayTeam:true,leagueId:true,kickoffUtc:true,
    rawPredictions:{where:{source:{name:"espn"}},orderBy:{createdAt:"desc"},take:3,select:{payloadJson:true}}}});
  if(!match)return NextResponse.json({error:"Match not found"},{status:404});
  const now=new Date();
  for(const raw of match.rawPredictions){
    const comparison=compareCapturedMatch(match,raw.payloadJson,now);
    if(comparison)return NextResponse.json({status:"available",...comparison},{headers:{"Cache-Control":"no-store"}});
  }
  return NextResponse.json({status:"unavailable",reason:"No verified pre-kickoff ESPN snapshot"},{headers:{"Cache-Control":"no-store"}});
 }catch{return NextResponse.json({error:"Comparison unavailable"},{status:503});}
}
