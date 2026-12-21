import {describe,expect,test} from "bun:test";
import {archiveLeague,archiveSeasons,parseArchive,summarizeArchive} from "../src/lib/scrapers/openfootball-history";
const fixture={id:"target",leagueId:"eng",homeTeam:"Liverpool",awayTeam:"Newcastle United",kickoffUtc:new Date("2026-12-21T18:00Z")};
const now=new Date("2026-12-21T13:00Z");
const match=(date:string,score:unknown,team1="Liverpool FC",team2="Newcastle United FC")=>({date,team1,team2,score});
describe("public-domain archive research",()=>{
 test("strict league and season mapping",()=>{
  expect(archiveLeague({name:"Premier League",country:"England"})).toBe("en.1");
  expect(archiveLeague({name:"Premier League",country:"Nigeria"})).toBeUndefined();
  expect(archiveSeasons(new Date("2026-03-01"))).toEqual(["2025-26","2024-25","2023-24","2022-23"]);
 });
 test("both real score formats, reverse venues, same-day/future and invalid data",()=>{
  const rows=parseArchive({matches:[match("2025-08-15",{ft:[4,2],ht:[1,0]}),match("2026-01-02",[0,0],"Newcastle United FC","Liverpool FC"),match("2026-12-21",[8,0]),match("2027-01-01",[8,0]),match("2026-02-30",[1,0]),match("2026-10-01",{}),match("2026-10-02",{ft:[1,-1]}),match("2026-10-03",{ft:[2,1],ht:[3,0]})]},fixture,now);
  expect(rows.length).toBe(3);
  const summary=summarizeArchive(rows,fixture);
  expect(summary.h2h.n).toBe(3);expect(summary.h2h.wins).toBe(2);expect(summary.extra.htN).toBe(1);
  expect(summary.extra.homeWinBtts).toBe(2);expect(summary.extra.bttsOver25).toBe(2);
  expect(summary.h2h.corners.average).toBeNull();
 });
 test("conflicts excluded and duplicate records not counted",()=>{
  const data={matches:[match("2025-08-15",[3,2]),match("2025-08-15",[3,2]),match("2025-09-10",[2,0]),match("2025-09-10",[5,0])]};
  expect(summarizeArchive(parseArchive(data,fixture,now),fixture).h2h.n).toBe(1);
 });
 test("future fixture still cannot see today or future scores",()=>{
  expect(parseArchive({matches:[match("2026-12-22",[1,0])]}, {...fixture,kickoffUtc:new Date("2026-12-25")},now)).toEqual([]);
 });
});
