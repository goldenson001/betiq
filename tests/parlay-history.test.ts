import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeParlayHistory,historyAdjusted,countLegs} from "../src/lib/ai/parlay-history";
import type {FrozenAudit,Grade} from "../src/lib/ai/ensemble-performance";
function group(i:number,grade:Grade="won",id="model:tier",integrity:FrozenAudit["integrity"]="verified"):FrozenAudit {
 return {id,name:id,model:"model",date:"2026-12-01",capturedAt:new Date(Date.UTC(2026,11,1,0,i)).toISOString(),combinedOdds:4,grade,integrity,
 legs:[0,1].map(n=>({matchId:"fixture-"+i+"-"+n,match:"A v B",market:"1x2",selection:"1",odds:2,book:"test",grade,score:null,marketProbability:0.5}))};
}
test("W/L counts individual legs independently of overall parlay grade",()=>{
 assert.deepEqual(countLegs(["won","won","lost","ungraded","void"].map(grade=>({grade:grade as Grade}))),{won:2,lost:1,void:1,ungraded:1});
});
test("duplicate groups and repeat legs across tiers never inflate samples",()=>{
 const a=group(0),b={...a,id:"model:other"},c=group(1,"lost");c.date="2026-12-02";
 const report=summarizeParlayHistory([a,a,b,c]);
 assert.equal(report.total,3);
 assert.equal(report.uniqueGradedLegs,4);
 assert.equal(report.records.find(r=>r.id===a.id)?.won,1);
 assert.equal(report.records.find(r=>r.id===a.id)?.lost,1);
 assert.equal(report.fit.model["1x2"].bias,0);
});
test("void, missing and unverified evidence cannot train a model",()=>{
 const rows=[group(0,"void"),group(1,"ungraded","another"),group(2,"won","unverified","unverified")];
 const report=summarizeParlayHistory(rows);
 assert.equal(report.uniqueGradedLegs,0);
 assert.equal(report.records.find(r=>r.id==="unverified")?.ungraded,1);
 assert.equal(report.activeMarkets,0);
});
test("daily selection adjustment is bounded and requires 20 unique graded legs",()=>{
 const rows=Array.from({length:10},(_,i)=>group(i,"lost","tier-"+i));
 const fit=summarizeParlayHistory(rows).fit.model["1x2"];
 assert.deepEqual(fit,{n:20,bias:-0.05});
 assert.ok(Math.abs(historyAdjusted(0.7,fit)-0.65)<1e-10);
 assert.equal(historyAdjusted(0.7,{n:19,bias:-0.05}),0.7);
 assert.equal(historyAdjusted(0.98,{n:20,bias:10}),1);
});
