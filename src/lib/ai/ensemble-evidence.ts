import {expandedOptions,type Teams} from "./ensemble";
import {priorMatches,venueSample,summarizeHistory,type HistoricalMatch,type FixtureIdentity} from "../prediction/match-history";
type Row=HistoricalMatch&{htHomeScore:number|null;htAwayScore:number|null};
const count=(n:unknown):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=0;
export function reviewEvidence(rows:Row[],fixture:FixtureIdentity,now=new Date()) {
  // Date-only conservative cutoff: do not use any match played on today's UTC date.
  const day=now.toISOString().slice(0,10);
  const prior=priorMatches(rows.filter(r=>r.kickoffUtc.toISOString().slice(0,10)<day),fixture);
  const byId=new Map(rows.map(r=>[r.id,r]));
  const home=venueSample(prior,fixture,"home"),away=venueSample(prior,fixture,"away");
  const summarize=(sample:HistoricalMatch[])=>{
    const half=sample.map(r=>byId.get(r.id)).filter((r):r is Row=>!!r&&count(r.htHomeScore)&&count(r.htAwayScore)&&r.htHomeScore<=r.homeScore!&&r.htAwayScore<=r.awayScore!);
    return {n:sample.length,htN:half.length,cornersN:sample.filter(r=>count(r.corners)).length,cardsN:sample.filter(r=>count(r.cards)).length,
      recent:sample.map(r=>({date:r.kickoffUtc.toISOString().slice(0,10),home:r.homeTeam,away:r.awayTeam,ft:[r.homeScore,r.awayScore],ht:half.some(h=>h.id===r.id)?[byId.get(r.id)?.htHomeScore,byId.get(r.id)?.htAwayScore]:null,corners:r.corners,cards:r.cards}))};
  };
  return {home:summarize(home),away:summarize(away),h2h:summarizeHistory(prior,fixture).meetings};
}
export function evidenceOptions(teams:Teams,evidence:ReturnType<typeof reviewEvidence>) {
  const options=expandedOptions(teams), {home,away}=evidence;
  if(home.n<3||away.n<3){for(const key of ["correct_score","win_btts","bet_builder"])delete options[key];}
  if(home.htN<3||away.htN<3)delete options.htft;
  if(home.cornersN<8||away.cornersN<8)delete options.corners_ou;
  if(home.cardsN<8||away.cardsN<8)delete options.cards_ou;
  return options;
}
