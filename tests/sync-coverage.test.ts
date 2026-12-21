import {test,expect} from "bun:test";
import {coverageStatus,sourceCoverage,readReport,reportForDisplay,canFreezeCoverage,validCalendarDate,shiftCalendarDate} from "../src/lib/sync-coverage";
const date="2026-12-22";
const fixture={match:{matchDate:date}};
test("no fabricated global coverage from empty fallback",()=>{
 expect(coverageStatus(sourceCoverage([{source:"espn",matches:[],error:"offline"},{source:"openfootball",matches:[]}],date))).toBe("unconfirmed");
});
test("fallback fixtures are useful but limited, and errors cannot count",()=>{
 const r=sourceCoverage([{source:"espn",matches:[fixture],error:"failed"},{source:"openfootball",matches:[fixture,{match:{matchDate:"2026-12-21"}}]}],date);
 expect(r[0].fixtures).toBe(0);expect(r[1].fixtures).toBe(1);expect(coverageStatus(r)).toBe("limited");
});
test("ESPN fixture evidence opens ready but not complete coverage",()=>{
 expect(coverageStatus(sourceCoverage([{source:"espn",matches:[fixture]}],date))).toBe("ready");
 expect(coverageStatus([])).toBe("failed");
});
test("calendar dates round trip and shift across daylight saving dates",()=>{
 expect(validCalendarDate("2026-02-30")).toBe(false);expect(validCalendarDate("2026-02-28")).toBe(true);
 expect(shiftCalendarDate("2026-03-29",1)).toBe("2026-03-30");expect(shiftCalendarDate("2026-12-31",1)).toBe("2027-01-01");
});
test("reports are date scoped, validated and expose only known safe fields",()=>{
 const r={date,at:"2026-12-22T04:00:00Z",stage:"pipeline-complete",status:"ready",sources:[{source:"espn",status:"available",fixtures:4,secret:"hidden"}],secret:"hidden"};
 const parsed=readReport(JSON.stringify(r),date);expect(parsed?.sources[0]).toEqual({source:"espn",status:"available",fixtures:4});
 expect(readReport(JSON.stringify(r),"2026-12-23")).toBeNull();expect(readReport("bad",date)).toBeNull();
 expect(readReport(JSON.stringify({...r,sources:[{source:"unknown",status:"available",fixtures:4}]}),date)).toBeNull();
});
test("interrupted run is not displayed as still active after timeout",()=>{
 const r={date,at:"2026-12-22T04:00:00Z",stage:"fixture-ingestion",status:"running" as const,sources:[]};
 expect(reportForDisplay(r,Date.parse("2026-12-22T04:05:00Z"))?.status).toBe("running");
 expect(reportForDisplay(r,Date.parse("2026-12-22T04:11:00Z"))?.status).toBe("failed");
});
test("do not freeze fallback groups before retry or when coverage is unconfirmed",()=>{
 expect(canFreezeCoverage("limited",1)).toBe(false);expect(canFreezeCoverage("limited",2)).toBe(true);
 expect(canFreezeCoverage("unconfirmed",2)).toBe(false);expect(canFreezeCoverage("ready",1)).toBe(true);
});
