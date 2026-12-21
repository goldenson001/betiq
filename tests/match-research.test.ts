import { describe,expect,test } from "bun:test";
import { observedTotal, summarizeHistory, type HistoricalMatch } from "../src/lib/prediction/match-history";
import { MATCH_MARKET_ORDER } from "../src/lib/dashboard/match-markets";
import { MARKETS } from "../src/lib/types";
import { windrawwinLinks } from "../src/lib/dashboard/windrawwin-links";
const fixture={id:"target",leagueId:"league",homeTeam:"Home",awayTeam:"Away",kickoffUtc:new Date("2026-12-21T18:00Z")};
const row=(id:string,day:number,homeTeam:string,awayTeam:string,corners:number|null=12):HistoricalMatch=>({id,leagueId:"league",homeTeam,awayTeam,kickoffUtc:new Date(Date.UTC(2026,11,day,18)),homeScore:2,awayScore:1,corners,cards:null});
describe("match parity and evidence",()=>{
  test("all original markets appear in the detail menu once",()=>{expect(MATCH_MARKET_ORDER.length).toBe(15);expect([...MATCH_MARKET_ORDER].sort()).toEqual([...MARKETS].sort());});
  test("future observations, duplicate games and other leagues excluded",()=>{
    const h=row("old",10,"Home","Away");
    const result=summarizeHistory([h,{...h,id:"duplicate"},row("future",22,"Home","Away"),{...row("other",11,"Home","Away"),leagueId:"other"}],fixture);
    expect(result.h2h.n).toBe(1);expect(result.h2h.btts).toBe(1);expect(result.home.cards.average).toBeNull();
  });
  test("corner estimates need both venue samples; missing counts do not equal zero",()=>{
    const rows=Array.from({length:8},(_,i)=>[row("h"+i,i+1,"Home","Other"),row("a"+i,i+1,"Other","Away")]).flat();
    expect(observedTotal(rows.slice(0,4),fixture,"corners",9.5)).toBeNull();
    expect(observedTotal(rows,fixture,"cards",4.5)).toBeNull();
    expect(observedTotal(rows,fixture,"corners",9.5)?.pOver).toBeCloseTo(0.9);
  });
  test("source link is constrained to provider search and verified public pages",()=>{
    const links=windrawwinLinks("A & B","C","2026-12-21");
    expect(new URL(links[0].url).searchParams.get("q")).toContain("site:windrawwin.com/tips/");
    expect(links.slice(1).every(l=>new URL(l.url).hostname==="www.windrawwin.com")).toBe(true);
  });
});
