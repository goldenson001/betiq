/** Date-specific evidence of the scheduled ingestion, not a guarantee of complete league coverage. */
export type SourceCoverage = {source:string; status:"available"|"empty"|"failed"; fixtures:number};
export type SyncReport = {date:string; at:string; stage:string; status:"running"|"ready"|"limited"|"unconfirmed"|"failed"; sources:SourceCoverage[]};
export function validCalendarDate(date:string) {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
 const d=new Date(date+"T12:00:00Z");
 return Number.isFinite(+d)&&d.toISOString().slice(0,10)===date;
}
export function shiftCalendarDate(date:string,days:number){
 const d=new Date(date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}
export function sourceCoverage(results:ReadonlyArray<{source:string;error?:string|null;matches:ReadonlyArray<{match:{matchDate:string}}> }>,date:string):SourceCoverage[]{
 return results.map(r=>{
  const fixtures=r.error?0:r.matches.filter(m=>m.match.matchDate===date).length;
  return {source:r.source,status:r.error?"failed":fixtures?"available":"empty",fixtures};
 });
}
export function coverageStatus(sources:SourceCoverage[]):"ready"|"limited"|"unconfirmed"|"failed"{
 if(sources.some(s=>s.source==="espn"&&s.status==="available"))return "ready";
 if(sources.some(s=>s.status==="available"))return "limited";
 if(sources.some(s=>s.status==="empty"))return "unconfirmed";
 return "failed";
}
export const reportKey=(date:string)=>"previewCron:coverage:v1:"+date;
export function readReport(notes:string|null|undefined,date:string):SyncReport|null{
 if(!notes)return null;
 try{
  const v=JSON.parse(notes) as SyncReport;
  if(v.date!==date||!Number.isFinite(Date.parse(v.at))||!["running","ready","limited","unconfirmed","failed"].includes(v.status)||typeof v.stage!=="string"||!Array.isArray(v.sources))return null;
  if(!v.sources.every(s=>["espn","openfootball","openligadb","the_odds_api","football_data"].includes(s.source)&&["available","empty","failed"].includes(s.status)&&Number.isSafeInteger(s.fixtures)&&s.fixtures>=0))return null;
  return {date:v.date,at:v.at,stage:v.stage,status:v.status,sources:v.sources.map(s=>({source:s.source,status:s.status,fixtures:s.fixtures}))};
 }catch{return null;}
}

/** A 300-second feature timeout can leave the last progress marker behind. */
export function reportForDisplay(report:SyncReport|null,now=Date.now()):SyncReport|null{
 if(report?.status==="running"&&now-Date.parse(report.at)>10*60*1000)return {...report,status:"failed",stage:"progress-expired"};
 return report;
}
export function canFreezeCoverage(status:ReturnType<typeof coverageStatus>,attempt:number){
 return status==="ready"||(status==="limited"&&attempt===2);
}
