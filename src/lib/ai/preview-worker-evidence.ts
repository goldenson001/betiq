import {replayInput} from "../prediction/legacy/replay-input";
import {expandedOptions,type MarketOptions} from "./ensemble";
import {evidenceDigest} from "./preview-worker-policy";
type Fixture={id:string;homeTeam:string;awayTeam:string;kickoffUtc:Date;leagueId:string|null;status:string;matchDate:string;rawPredictions:{payloadJson:string}[]};
/** Captured source evidence only, not current mutable team metadata or a model's invented research. */
export function workerEvidence(match:Fixture,now:Date){
 if(match.status!=="scheduled"||+match.kickoffUtc<=+now)return null;
 const replay=match.rawPredictions.map(r=>replayInput(match,r.payloadJson,now)).find(Boolean);
 if(!replay)return null;
 const {ctx,h2hCount,formAvailable,capturedAt}=replay;
 const options:MarketOptions=expandedOptions(match);
 // This worker receives no HT, corner or card event history. Withhold those markets.
 for(const k of ["htft","corners_ou","cards_ou"])delete options[k];
 // Form can support result markets; historical scoring evidence supports goal markets.
 if(!formAvailable&&h2hCount<3){
  for(const k of ["1x2","double_chance","dnb","asian_handicap"])delete options[k];
 }
 if(h2hCount<3){
  for(const k of ["ou15","ou35","btts","win_btts","bet_builder","correct_score"])delete options[k];
  if(!ctx.marketOdds?.over25||!ctx.marketOdds?.under25)delete options.ou25;
 }
 if(h2hCount<5)delete options.correct_score;
 if(!Object.keys(options).length)return null;
 const evidence={source:"ESPN saved pre-kickoff snapshot",capturedAt,home:match.homeTeam,away:match.awayTeam,
  homeForm:ctx.homeForm??null,awayForm:ctx.awayForm??null,h2h:ctx.h2hJson?JSON.parse(ctx.h2hJson).lastMatches:[],
  observedTotal25:ctx.marketOdds?.over25&&ctx.marketOdds?.under25?{over:ctx.marketOdds.over25,under:ctx.marketOdds.under25}:null};
 const data={matchId:match.id,kickoffUtc:match.kickoffUtc.toISOString(),options,evidence};
 return {...data,evidenceHash:evidenceDigest(data)};
}
