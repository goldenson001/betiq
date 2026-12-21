import { describe, expect, test } from "bun:test";
import { dixonColesTau, fitGoalModel, goalModel1X2, goalModelBtts, goalModelCorrectScore, goalModelOverUnder, goalModelHtFt, goalModelWinBtts, goalModelBttsOver25, noVigOver, poissonPmf } from "../src/lib/prediction/poisson";
import { observedEnvelope } from "../src/lib/odds/provenance";
import { oddsView } from "../src/lib/odds/real-odds";
const fit = {lambdaHome: 1.65, lambdaAway: 1.05, confidence: 0};
describe("one coherent score distribution", () => {
  test("normalization and Dixon-Coles low-score mass conservation", () => {
    let mass = 0;
    for (let h=0;h<=1;h++) for (let a=0;a<=1;a++) mass += poissonPmf(h,fit.lambdaHome)*poissonPmf(a,fit.lambdaAway)*(dixonColesTau(h,a,fit.lambdaHome,fit.lambdaAway)-1);
    expect(mass).toBeCloseTo(0, 10);
    const v = goalModel1X2(fit);
    expect(v.pHome+v.pDraw+v.pAway).toBeCloseTo(1,10);
    const scores = goalModelCorrectScore(fit,20);
    expect([...scores.values()].reduce((a,b)=>a+b,0)).toBeCloseTo(1,10);
    expect([...goalModelCorrectScore(fit,2).values()].reduce((a,b)=>a+b,0)).toBeLessThan(1);
    expect(goalModelBtts(fit).pYes).toBeCloseTo([...scores].filter(([k])=>k.split("-").every(x=>Number(x)>0)).reduce((a,[,p])=>a+p,0),10);
  });
  test("totals monotonic; combined outcomes never exceed their marginals; HTFT sums to FT", () => {
    const v = goalModel1X2(fit), ht = goalModelHtFt(fit);
    expect(goalModelOverUnder(fit,1.5).pOver).toBeGreaterThan(goalModelOverUnder(fit,2.5).pOver);
    expect(goalModelOverUnder(fit,2.5).pOver).toBeGreaterThan(goalModelOverUnder(fit,3.5).pOver);
    expect(goalModelWinBtts(fit).home).toBeLessThan(v.pHome);
    expect(goalModelBttsOver25(fit)).toBeLessThan(goalModelBtts(fit).pYes);
    expect(goalModelBttsOver25(fit)).toBeLessThan(goalModelOverUnder(fit,2.5).pOver);
    expect([...ht.values()].reduce((a,b)=>a+b,0)).toBeCloseTo(1,10);
    expect([...ht].filter(([k])=>k.endsWith("/1")).reduce((a,[,p])=>a+p,0)).toBeCloseTo(v.pHome,10);
  });
  test("goal fit permits away favourites; bookmaker total requires both sides", () => {
    const other = fitGoalModel({pHome:0.19,pDraw:0.22,pAway:0.59,pOver25:0.55});
    expect(other.lambdaAway).toBeGreaterThan(other.lambdaHome);
    expect(noVigOver(1.9,1.9)).toBeCloseTo(0.5);
    expect(noVigOver(1.9,null)).toBeUndefined();
    expect(poissonPmf(0,0)).toBe(1);
  });
});
describe("price provenance", () => {
  const pred = {market:"ou25",selection:"over",probability:0.6,bookOdds:2,edge:0.2,bestBook:"old"};
  test("legacy estimates cannot be displayed as observed odds", () => {
    expect(observedEnvelope('{"over25":2}')).toBeNull();
    expect(oddsView(pred,{homeTeam:"A",awayTeam:"B",oddsJson:'{"over25":2}'}).bookOdds).toBeNull();
    expect(oddsView(pred,{homeTeam:"A",awayTeam:"B",oddsJson:'{"over25":2}'}).edge).toBeNull();
  });
  test("verified prices remain exact and do not receive a consensus bonus", () => {
    const v = oddsView(pred,{homeTeam:"A",awayTeam:"B",oddsJson:'{"over25":2,"under25":1.8,"__observedOddsV2":true,"__source":"espn"}'});
    expect(v.bookOdds).toBe(2);
    expect(v.edge).toBeCloseTo(0.2);
    expect(v.oddsSource).toBe("bookmaker");
  });
});
