import { test } from "node:test";
import assert from "node:assert/strict";
import { compareEngines } from "../scripts/parity-report.mjs";
const pick = (market, selection, probability) => ({market, selection, probability, top:false, price:null, coverage:null});
test("distinguishes selection, probability and unavailable markets", () => {
  const report = compareEngines([{id:"a",picks:[pick("1x2","1",.5),pick("ou25","over",.6),pick("corners","over",.5)]}],
    [{id:"a",picks:[pick("1x2","1",.6),pick("ou25","under",.6),pick("btts","no",.5)]}]);
  assert.deepEqual(report.totals,{fixtures:1,shared:2,sameSelection:1,sameProbability:0,sameTopFlag:2,oldOnly:1,newOnly:1});
  assert.equal(report.perFixture[0].markets[1].probabilityDeltaPoints,null);
});
test("rejects duplicated markets, missing fixtures and nonfinite probabilities",()=>{
  assert.throws(()=>compareEngines([{id:"a",picks:[pick("x","1",.5),pick("x","1",.5)]}],[{id:"a",picks:[]}]));
  assert.throws(()=>compareEngines([{id:"a",picks:[]}],[{id:"b",picks:[]}]));
  assert.throws(()=>compareEngines([{id:"a",picks:[pick("x","1",NaN)]}],[{id:"a",picks:[]}]));
});
test("identical selections and probabilities are counted independently of top flags",()=>{
  const a=pick("1x2","1",.5);
  const report=compareEngines([{id:"a",picks:[a]}],[{id:"a",picks:[{...a,top:true}]}]);
  assert.equal(report.totals.sameProbability,1);
  assert.equal(report.totals.sameTopFlag,0);
});
