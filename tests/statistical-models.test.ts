import {test,expect} from "bun:test";
import {statisticalReviews} from "../src/lib/ai/statistical-models";
const now=new Date("2026-12-21T11:00Z");
const capturedAt="2026-12-21T10:00Z";
const m={homeTeam:"Chelsea",awayTeam:"Newcastle United",status:"scheduled",kickoffUtc:new Date("2026-12-21T20:00Z"),oddsJson:JSON.stringify({__observedOddsV2:true,__source:"espn",__capturedAt:capturedAt,home:1.55,draw:4.2,away:5.8,over25:1.65,under25:2.3}),bestBookOddsJson:null};
const games=[{date:"2026-01-03",homeTeam:"Chelsea",awayTeam:"Newcastle United",homeScore:2,awayScore:1},{date:"2026-02-04",homeTeam:"Newcastle United",awayTeam:"Chelsea",homeScore:1,awayScore:3},{date:"2026-03-05",homeTeam:"Chelsea",awayTeam:"Newcastle United",homeScore:2,awayScore:0}];
const raw={source:"espn",espnStatus:"pre",capturedAt,homeRaw:"Chelsea",awayRaw:"Newcastle United",homeForm:"WWWWW",awayForm:"LLLLL",h2h:{lastMatches:games}};
const payload=(v:unknown)=>JSON.stringify({raw:v});
test("market form and H2H are separate and use only their own inputs",()=>{
 const r=statisticalReviews(m,payload(raw),now);
 expect(r.map(x=>x.model)).toEqual(["stats:market","stats:form","stats:h2h"]);
 expect(r.every(x=>x.generatedAt===now.toISOString()&&x.picks.some(p=>p.market==="1x2"&&p.selection==="1"))).toBe(true);
 expect(r[1].picks.length).toBe(1);
 expect(r[2].picks.some(p=>p.market==="ou25"&&p.selection==="over")).toBe(true);
});
test("untrusted form or insufficient H2H abstain; market does not require the raw prediction",()=>{
 const r=statisticalReviews(m,payload({...raw,awayForm:"WL",h2h:{lastMatches:[games[0],games[0],{...games[1],date:"2026-12-21"}]}}),now);
 expect(r.map(x=>x.model)).toEqual(["stats:market"]);
 expect(statisticalReviews(m,payload({...raw,capturedAt:"2026-12-21T12:00Z"}),now).map(x=>x.model)).toEqual(["stats:market"]);
 expect(statisticalReviews(m,payload({...raw,awayRaw:"Arsenal"}),now).map(x=>x.model)).toEqual(["stats:market"]);
});
test("started matches and missing evidence never get a statistical review",()=>{
 expect(statisticalReviews({...m,kickoffUtc:now},payload(raw),now)).toEqual([]);
 expect(statisticalReviews({...m,status:"finished"},payload(raw),now)).toEqual([]);
 expect(statisticalReviews({...m,oddsJson:null},null,now)).toEqual([]);
});
