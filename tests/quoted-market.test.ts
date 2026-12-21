import { expect,test } from "bun:test";
import { quotedMarket } from "../src/lib/daily-parlays/quoted-market";
const now=new Date("2026-12-21T11:00:00Z");
const meta={__observedOddsV2:true,__source:"espn",__capturedAt:"2026-12-21T10:00:00Z"};
const fixture={kickoffUtc:"2026-12-21T20:00:00Z",oddsJson:JSON.stringify({...meta,home:2.05,draw:3.75,away:3.4,over25:1.9,under25:1.95}),bestBookOddsJson:null as string|null};
const keys=["home","draw","away"] as const;
test("accept coherent free bookmaker moneyline and totals",()=>{
 expect(quotedMarket(fixture,keys,false,now)?.draw).toEqual({price:3.75,book:"espn"});
 expect(quotedMarket(fixture,["over25","under25"],false,now)?.over25.price).toBe(1.9);
 expect(quotedMarket(fixture,keys,true,now)).toBeNull();
});
test("reject unmarked, incomplete, after-kickoff, future and unrealistic prices",()=>{
 for(const oddsJson of [JSON.stringify({home:2.05,draw:3.75,away:3.4}),JSON.stringify({...meta,home:2.05,away:3.4}),JSON.stringify({...meta,__capturedAt:"2026-12-21T21:00:00Z",home:2.05,draw:3.75,away:3.4}),JSON.stringify({...meta,__capturedAt:"2026-12-21T12:00:00Z",home:2.05,draw:3.75,away:3.4}),JSON.stringify({...meta,home:2,draw:2,away:2}),JSON.stringify({...meta,home:"2.05",draw:3.75,away:3.4})])
  expect(quotedMarket({...fixture,oddsJson},keys,false,now)).toBeNull();
});
test("never combine an incomplete multi-book snapshot with an incomplete single source",()=>{
 expect(quotedMarket({...fixture,oddsJson:JSON.stringify({...meta,away:3.4,draw:3.75}),bestBookOddsJson:JSON.stringify({...meta,home:{price:2.05,book:"odds-api"}})},keys,false,now)).toBeNull();
});
