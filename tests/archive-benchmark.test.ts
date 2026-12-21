import {describe,expect,test} from "bun:test";
import {archiveBenchmark,readArchive} from "../src/lib/learning/archive-benchmark";
const row=(date:string,h=2,a=1,team1="A",team2="B")=>({date,team1,team2,score:{ft:[h,a],ht:[0,0]}});
const warmup=Array.from({length:40},(_,i)=>row(new Date(Date.UTC(2024,6,i+1)).toISOString().slice(0,10)));
describe("walk-forward archive benchmark",()=>{
  test("invalid results and conflicting duplicates never become results",()=>{
    const r=readArchive({matches:[row("2024-07-01"),row("2024-07-01",3,1),row("2024-07-02"),row("2024-07-02"),row("2024-02-30")]});
    expect(r.games.length).toBe(1);expect(r.conflicts).toBe(1);expect(r.invalid).toBe(1);
  });
  test("same-day data not used for warmup",()=>{
    const matches=Array.from({length:50},(_,i)=>row("2024-07-15",2,1,"A"+i,"B"+i));
    expect(archiveBenchmark([{code:"test",data:{matches}}]).tested).toBe(0);
  });
  test("future observations cannot influence earlier evaluations",()=>{
    const matches=[...warmup,row("2024-10-01")];
    const a=archiveBenchmark([{code:"test",data:{matches}}],"2024-10-01","2024-10-02");
    const b=archiveBenchmark([{code:"test",data:{matches:[...matches,row("2024-10-03",0,15)]}}],"2024-10-01","2024-10-02");
    expect(a.tested).toBe(1);expect(a.metrics).toEqual(b.metrics);
    expect(a.metrics["1x2"].model.n).toBe(1);
    expect(a.metrics["1x2"].baseline.n).toBe(1);
  });
  test("missing halftime is excluded, draws omitted for DNB",()=>{
    const report=archiveBenchmark([{code:"test",data:{matches:[...warmup,{...row("2024-10-01",0,0),score:{ft:[0,0]}}]}}],"2024-10-01","2024-10-02");
    expect(report.tested).toBe(1);expect(report.metrics.dnb).toBeUndefined();expect(report.metrics.htft).toBeUndefined();
  });
});
