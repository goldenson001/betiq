import {NextRequest,NextResponse} from "next/server";
import {db} from "@/lib/db";
import {requireJobAccess} from "@/lib/admin/job-access";
import {validDate} from "@/lib/admin/job-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {dedupeForDisplay} from "@/lib/dedupe-view";
import {loadEnsemble} from "@/lib/ai/ensemble-store";
import {buildModelParlays,isCompetitionCategory} from "@/lib/ai/ensemble-parlays";
import {freezeCompetitionForDate} from "@/lib/ai/competition-store";
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
  const denied=await requireJobAccess(req);if(denied)return denied;
  const date=req.nextUrl.searchParams.get("date")??brusselsDateString();
  if(!validDate(date)||date!==brusselsDateString())return NextResponse.json({error:"Can freeze today's upcoming games only"},{status:400});
  const key="ensemble:parlays:v1:"+date;
  const competitionFrozen=await freezeCompetitionForDate(date,"all");
  if(await db.modelState.findUnique({where:{key}}))return NextResponse.json({ok:true,status:"already frozen",competitionFrozen});
  const matches=dedupeForDisplay(await db.match.findMany({where:{matchDate:date,status:"scheduled",kickoffUtc:{gt:new Date()}},
    select:{id:true,matchDate:true,kickoffUtc:true,kickoffBrussels:true,homeTeam:true,awayTeam:true,status:true,homeScore:true,awayScore:true,oddsJson:true,bestBookOddsJson:true,h2hJson:true,createdAt:true,league:{select:{name:true}},predictions:{select:{market:true,selection:true,probability:true,coverage:true}}}})).kept;
  const ensemble=await loadEnsemble(matches);
  const capturedAt=new Date();
  const groups=buildModelParlays(matches,ensemble.models,ensemble.byMatch,capturedAt).filter(g=>!isCompetitionCategory(g.category)&&g.legs.length>=2);
  if(!groups.length)return NextResponse.json({ok:true,status:"no eligible groups",competitionFrozen});
  const ids=[...new Set(groups.flatMap(g=>g.legs.map(l=>l.matchId)))];
  const current=await db.match.findMany({where:{id:{in:ids}},select:{id:true,status:true,kickoffUtc:true}});
  if(current.length!==ids.length||current.some(m=>m.status!=="scheduled"||+m.kickoffUtc<=Date.now()))return NextResponse.json({error:"Fixture changed; retry"},{status:409});
  await db.modelState.upsert({where:{key},create:{key,value:+capturedAt,notes:JSON.stringify({date,capturedAt:capturedAt.toISOString(),groups})},update:{}});
  return NextResponse.json({ok:true,status:"frozen",groups:groups.length,competitionFrozen});
}
