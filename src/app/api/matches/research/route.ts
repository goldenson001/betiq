import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { summarizeHistory } from "@/lib/prediction/match-history";
import {loadEnsemble} from "@/lib/ai/ensemble-store";
import { loadOpenFootballHistory } from "@/lib/scrapers/openfootball-history";
// The matchId query is request-time; only public archive files use fetch revalidation.
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("matchId");
  if (!id || id.length > 100) return NextResponse.json({error:"Invalid match"}, {status:400});
  try {
    const fixture = await db.match.findUnique({where:{id},select:{id:true,kickoffUtc:true,leagueId:true,homeTeam:true,awayTeam:true,league:{select:{name:true,country:true}}}});
    if (!fixture) return NextResponse.json({error:"Match not found"}, {status:404});
    const select = { id:true, kickoffUtc:true, leagueId:true, homeTeam:true, awayTeam:true, homeScore:true, awayScore:true, corners:true, cards:true } as const;
    const where = { leagueId:fixture.leagueId, kickoffUtc:{lt:fixture.kickoffUtc},status:"finished",homeScore:{not:null},awayScore:{not:null} };
    const [home,away,meetings] = fixture.leagueId ? await Promise.all([
      db.match.findMany({where:{...where,homeTeam:fixture.homeTeam},select,orderBy:{kickoffUtc:"desc"},take:24}),
      db.match.findMany({where:{...where,awayTeam:fixture.awayTeam},select,orderBy:{kickoffUtc:"desc"},take:24}),
      db.match.findMany({where:{...where,OR:[{homeTeam:fixture.homeTeam,awayTeam:fixture.awayTeam},{homeTeam:fixture.awayTeam,awayTeam:fixture.homeTeam}]},select,orderBy:{kickoffUtc:"desc"},take:20})
    ]) : [[],[],[]];
    const [archive,ensemble] = await Promise.all([loadOpenFootballHistory(fixture,fixture.league),loadEnsemble([fixture])]);
    return NextResponse.json({archive,ensemble:{models:ensemble.models,reviews:ensemble.byMatch[fixture.id]??{}},source:"BetIQ stored match results (same league only)",...summarizeHistory([...home,...away,...meetings],fixture)});
  } catch {return NextResponse.json({error:"Research history unavailable"},{status:503});}
}
