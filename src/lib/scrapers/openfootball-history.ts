import { normalizeTeam } from "./normalize";
import { summarizeHistory, type FixtureIdentity, type HistoricalMatch } from "../prediction/match-history";

// Explicit country + competition identity. Never match a league by name alone.
const LEAGUES: Record<string,string> = {
  "England|Premier League":"en.1", "England|Championship":"en.2", "England|League One":"en.3", "England|League Two":"en.4",
  "Germany|Bundesliga":"de.1", "Germany|2. Bundesliga":"de.2",
  "Spain|La Liga":"es.1", "Spain|Segunda Division":"es.2", "Italy|Serie A":"it.1", "Italy|Serie B":"it.2",
  "France|Ligue 1":"fr.1", "France|Ligue 2":"fr.2", "Belgium|First Division A":"be.1",
  "Austria|Austrian Bundesliga":"at.1", "Greece|Super League Greece":"gr.1", "Netherlands|Eredivisie":"nl.1",
  "Portugal|Primeira Liga":"pt.1", "Scotland|Scottish Premiership":"sco.1", "Turkey|Süper Lig":"tr.1",
};
export function archiveLeague(league: {name:string;country:string}|null): string|undefined {
  return league ? LEAGUES[league.country+"|"+league.name] : undefined;
}
export function archiveSeasons(date: Date): string[] {
  const start = date.getUTCFullYear() - (date.getUTCMonth()<7 ? 1:0);
  return Array.from({length:4},(_,i)=>{const y=start-i;return y+"-"+String((y+1)%100).padStart(2,"0");});
}
type ArchiveMatch = HistoricalMatch & {htHome:number|null;htAway:number|null};
function pair(value: unknown): value is [number,number] {
  return Array.isArray(value) && value.length===2 && value.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=99);
}
function obj(value: unknown): Record<string,unknown> {
  return value!==null && typeof value==="object"&&!Array.isArray(value) ? value as Record<string,unknown> : {};
}
function key(name:string) { return normalizeTeam(name).toLowerCase(); }
export function parseArchive(data:unknown,fixture:FixtureIdentity,now=new Date()): ArchiveMatch[] {
  const matches=obj(data).matches;
  if (!fixture.leagueId || !Array.isArray(matches)) return [];
  const cutoff=[fixture.kickoffUtc.toISOString().slice(0,10),now.toISOString().slice(0,10)].sort()[0];
  const home=key(fixture.homeTeam),away=key(fixture.awayTeam);
  if (!home||!away||home===away) return [];
  const rows:ArchiveMatch[]=[];
  for(const entry of matches) {
    const m=obj(entry), date=m.date;
    if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>=cutoff) continue;
    const day=new Date(date+"T00:00:00Z");
    if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==date) continue;
    if(typeof m.team1!=="string"||typeof m.team2!=="string") continue;
    const a=key(m.team1),b=key(m.team2);
    if(!a||!b||a===b||![a,b].some(t=>t===home||t===away)) continue;
    const score=obj(m.score), ft=Array.isArray(m.score)?m.score:score.ft;
    if(!pair(ft)) continue;
    const ht=pair(score.ht)&&score.ht[0]<=ft[0]&&score.ht[1]<=ft[1]?score.ht:null;
    const label=(t:string,raw:string)=>t===home?fixture.homeTeam:t===away?fixture.awayTeam:normalizeTeam(raw);
    rows.push({id:"openfootball:"+date+":"+a+":"+b,leagueId:fixture.leagueId,kickoffUtc:day,
      homeTeam:label(a,m.team1),awayTeam:label(b,m.team2),homeScore:ft[0],awayScore:ft[1],
      htHome:ht?.[0]??null,htAway:ht?.[1]??null,corners:null,cards:null});
  }
  return rows;
}
export function summarizeArchive(rows:ArchiveMatch[],fixture:FixtureIdentity) {
  // Conflicting records are excluded instead of selecting the most convenient score.
  const unique=new Map<string,ArchiveMatch>(), conflicts=new Set<string>();
  for(const row of rows) {
    const old=unique.get(row.id);
    if(old&&(old.homeScore!==row.homeScore||old.awayScore!==row.awayScore||
      (old.htHome!==null&&row.htHome!==null&&(old.htHome!==row.htHome||old.htAway!==row.htAway)))) conflicts.add(row.id);
    if(!old||old.htHome===null) unique.set(row.id,row);
  }
  const clean=[...unique.values()].filter(r=>!conflicts.has(r.id));
  const result=summarizeHistory(clean,fixture);
  const meetings=result.meetings.map(m=> {
    const row=clean.find(r=>r.kickoffUtc.toISOString()===m.date&&r.homeTeam===m.homeTeam&&r.awayTeam===m.awayTeam);
    return {...m,htHome:row?.htHome??null,htAway:row?.htAway??null};
  });
  const n=meetings.length;
  const ht=meetings.filter(m=>m.htHome!==null&&m.htAway!==null);
  return {...result,meetings,extra:{
    over15:meetings.filter(m=>m.homeScore!+m.awayScore!>1.5).length,
    over35:meetings.filter(m=>m.homeScore!+m.awayScore!>3.5).length,
    bttsOver25:meetings.filter(m=>m.homeScore!>0&&m.awayScore!>0&&m.homeScore!+m.awayScore!>2.5).length,
    homeWinBtts:meetings.filter(m=>m.homeScore!>0&&m.awayScore!>0&&(m.homeTeam===fixture.homeTeam?m.homeScore!>m.awayScore!:m.awayScore!>m.homeScore!)).length,
    n,htN:ht.length,htOver05:ht.filter(m=>m.htHome!+m.htAway!>0.5).length,htOver15:ht.filter(m=>m.htHome!+m.htAway!>1.5).length,
  }};
}
// Coalesce archive reads for multiple fixtures in the same league during a refresh.
const archiveCache=new Map<string,{expires:number;data:Promise<unknown|null>}>();
function archiveFile(season:string,code:string):Promise<unknown|null>{
 const k=season+"/"+code,known=archiveCache.get(k);
 if(known&&known.expires>Date.now())return known.data;
 if(archiveCache.size>=64)archiveCache.delete(archiveCache.keys().next().value!);
 const data=(async()=>{
  try{
   const url="https://raw.githubusercontent.com/openfootball/football.json/master/"+season+"/"+code+".json";
   const r=await fetch(url,{signal:AbortSignal.timeout(4500),next:{revalidate:86400},headers:{Accept:"application/json"}});
   if(!r.ok)return null;
   const raw:unknown=await r.json();return Array.isArray(obj(raw).matches)?raw:null;
  }catch{return null;}
 })();
 archiveCache.set(k,{expires:Date.now()+300000,data});return data;
}
export async function loadOpenFootballHistory(fixture:FixtureIdentity,league:{name:string;country:string}|null) {
  const code=archiveLeague(league);
  if(!code) return {status:"unsupported" as const};
  const seasons=archiveSeasons(fixture.kickoffUtc);
  const responses=await Promise.all(seasons.map(async season=>{
    const data=await archiveFile(season,code);
    return data===null?null:{season,rows:parseArchive(data,fixture)};
  }));
  const files=responses.filter(r=>r!==null);
  if(!files.length)return {status:"unavailable" as const};
  return {status:"available" as const,seasons:files.map(r=>r.season),...summarizeArchive(files.flatMap(r=>r.rows),fixture)};
}
