import {test,expect} from "bun:test";
import {createCapture,settleCapture,samplesFrom,fitLedger,type Sample} from "../src/lib/learning/prediction-ledger";
const kickoff=new Date("2026-12-22T18:00Z"),now=new Date("2026-12-22T12:00Z");
const fixture={id:"a",matchDate:"2026-12-22",homeTeam:"Home",awayTeam:"Away",kickoffUtc:kickoff,status:"scheduled",predictions:[{market:"1x2",selection:"1",probability:0.6,coverage:"real",createdAt:now},{market:"btts",selection:"yes",probability:0.8,coverage:"stub",createdAt:now},{market:"ou25",selection:"over",probability:0.5,coverage:"real",createdAt:new Date("2026-12-22T19:00Z")}]};
test("pre-match snapshots exclude stub and future-created picks",()=>{
 const c=createCapture(fixture,now,null)!;expect(c.picks.length).toBe(1);expect(createCapture(fixture,kickoff,null)).toBeNull();
 const final={id:"a",homeTeam:"Home",awayTeam:"Away",status:"finished",resultProcessed:true,homeScore:2,awayScore:1};
 expect(settleCapture(c,{...final,resultProcessed:false},new Date("2026-12-23"))).toBeNull();
 const s=settleCapture(c,final,new Date("2026-12-23"))!;expect(s.grades).toEqual(["won"]);expect(samplesFrom(c,s)[0].y).toBe(1);
});
test("whole-day holdout gates activation and excludes current day",()=>{
 const rows:Sample[]=Array.from({length:100},(_,i)=>({date:"2026-12-"+String(1+Math.floor(i/10)).padStart(2,"0"),matchId:String(i),market:"1x2",p:0.9,y:i%2===0?1:0}));
 expect(fitLedger(rows.slice(0,10),"2026-12-22",now).markets[0].active).toBe(false);
 const fit=fitLedger([...rows,{date:"2026-12-22",matchId:"future",market:"1x2",p:.99,y:1}],"2026-12-22",now).markets[0];
 expect(fit.trainMatches+fit.holdoutMatches).toBe(100);expect(fit.active).toBe(true);expect(fit.candidateBrier!).toBeLessThan(fit.rawBrier!);
});
