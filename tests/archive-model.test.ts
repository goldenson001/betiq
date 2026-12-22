import {describe,expect,test} from "bun:test";
import {archiveVotes,type ArchiveEvidence} from "../src/lib/ai/archive-model";
const evidence:ArchiveEvidence={home:{n:12,wins:10,draws:1,losses:1,btts:9,over25:9},away:{n:12,wins:1,draws:1,losses:10,btts:9,over25:9},h2h:{n:6,wins:5,draws:0,losses:1,btts:5,over25:5},extra:{n:6,over15:6,over35:1}};
describe("archive model",()=>{
 test("uses venue history and bounded H2H",()=>{
  expect(archiveVotes(evidence)).toEqual(expect.arrayContaining([{market:"1x2",selection:"1"},{market:"btts",selection:"yes"},{market:"ou25",selection:"over"},{market:"ou15",selection:"over"},{market:"ou35",selection:"under"}]));
 });
 test("abstains with insufficient and malformed sample",()=>{
  expect(archiveVotes({...evidence,home:{...evidence.home,n:7}})).toEqual([]);
  expect(archiveVotes({...evidence,away:{...evidence.away,btts:99}})).toEqual([]);
 });
 test("uses venue history without H2H and never fabricates extra markets",()=>{
  const picks=archiveVotes({...evidence,h2h:{n:0,wins:0,draws:0,losses:0,btts:0,over25:0},extra:{n:0,over15:0,over35:0}});
  expect(picks).toEqual(expect.arrayContaining([{market:"1x2",selection:"1"},{market:"btts",selection:"yes"}]));
  expect(picks.some(p=>p.market==="ou15"||p.market==="ou35")).toBe(false);
 });
});
