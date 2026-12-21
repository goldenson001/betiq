export type ProviderResult={externalId:string;homeTeam:string;awayTeam:string;kickoffUtc:string;status:string;homeScore:number|null;awayScore:number|null;htHomeScore:number|null;htAwayScore:number|null};
/** Identical repeated provider records are fine. Conflicting records are not sufficient evidence. */
export function confirmedResultIndex<T extends ProviderResult>(rows:readonly T[]):Map<string,T>{
 const map=new Map<string,T>(),conflicts=new Set<string>();
 const signature=(r:ProviderResult)=>JSON.stringify([r.homeTeam,r.awayTeam,+new Date(r.kickoffUtc),r.status,r.homeScore,r.awayScore,r.htHomeScore,r.htAwayScore]);
 for(const r of rows){
  if(!r.externalId||!r.homeTeam||!r.awayTeam||r.homeTeam===r.awayTeam||!Number.isFinite(+new Date(r.kickoffUtc)))continue;
  if(conflicts.has(r.externalId))continue;
  const previous=map.get(r.externalId);
  if(previous&&signature(previous)!==signature(r)){map.delete(r.externalId);conflicts.add(r.externalId);continue;}
  map.set(r.externalId,r);
 }
 return map;
}
export function resultForFixture<T extends ProviderResult>(index:Map<string,T>,fixture:{externalId:string;homeTeam:string;awayTeam:string;kickoffUtc:Date|string},now=new Date()):T|undefined{
 const r=index.get(fixture.externalId),kickoff=+new Date(fixture.kickoffUtc);
 if(!r||r.homeTeam!==fixture.homeTeam||r.awayTeam!==fixture.awayTeam||!Number.isFinite(kickoff)||kickoff!==+new Date(r.kickoffUtc))return undefined;
 if(!Number.isFinite(+now)||((r.status==="finished"||r.status==="live")&&kickoff>=+now))return undefined;
 return r;
}
