import { expect,test } from "bun:test";
import { recoverEspnMoneyline } from "../src/lib/scrapers/recover-espn-moneyline";
const now=new Date("2026-12-21T11:00:00Z");
const capturedAt="2026-12-21T10:00:00.000Z";
const match={homeTeam:"Chelsea",awayTeam:"Newcastle United",status:"scheduled",kickoffUtc:new Date("2026-12-21T20:00:00Z"),oddsJson:null as string|null};
const raw={source:"espn",eventId:"example",homeRaw:"Chelsea",awayRaw:"Newcastle United",espnStatus:"pre",capturedAt,espnOdds:{provider:"DraftKings",homeMl:105,drawMl:{moneyLine:275},awayMl:240}};
const payload=(r:Record<string,unknown>=raw)=>JSON.stringify({raw:r,"1x2":"1"});
test("recover original quoted moneyline at same capture time",()=>{
 const value=JSON.parse(recoverEspnMoneyline(match,payload(),now)!);
 expect(value).toMatchObject({home:2.05,draw:3.75,away:3.4,__source:"espn",__capturedAt:capturedAt,__observedOddsV2:true});
});
test("preserve existing totals only when captured with the same source and time",()=>{
 const original=JSON.stringify({over25:1.9,under25:1.95,__observedOddsV2:true,__source:"espn",__capturedAt:capturedAt});
 expect(JSON.parse(recoverEspnMoneyline({...match,oddsJson:original},payload(),now)!).over25).toBe(1.9);
 for(const oddsJson of [original.replace(capturedAt,"2026-12-21T10:30:00Z"),original.replace('"espn"','"other"'),JSON.stringify({home:2}),JSON.stringify({...JSON.parse(original),home:2})])
  expect(recoverEspnMoneyline({...match,oddsJson},payload(),now)).toBeNull();
});
test("reject mismatches, missing provenance, invalid prices and live games",()=>{
 for(const r of [{...raw,awayRaw:"Arsenal"},{...raw,espnStatus:"in"},{...raw,capturedAt:"2026-12-21T12:00:00Z"},{...raw,espnOdds:{...raw.espnOdds,drawMl:0}},{...raw,espnOdds:{...raw.espnOdds,drawMl:105,homeMl:105,awayMl:105}},{...raw,espnOdds:{...raw.espnOdds,provider:""}}])
  expect(recoverEspnMoneyline(match,payload(r),now)).toBeNull();
 expect(recoverEspnMoneyline({...match,status:"finished"},payload(),now)).toBeNull();
 expect(recoverEspnMoneyline({...match,kickoffUtc:now},payload(),now)).toBeNull();
 expect(recoverEspnMoneyline(match,"invalid",now)).toBeNull();
});
