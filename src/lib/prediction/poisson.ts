/** Dixon–Coles adjusted independent Poisson model, normalized on one score grid. */
import { ENGINE_CONFIG } from "@/lib/config";
const GRID_MAX = 20;
export interface GoalModelFit {
  lambdaHome: number;
  lambdaAway: number;
  /** In-sample fit quality, not forecast accuracy. */
  confidence: number;
}
export function poissonPmf(k: number, lambda: number): number {
  if (!Number.isInteger(k) || k < 0 || !Number.isFinite(lambda) || lambda < 0) return 0;
  if (lambda === 0) return k === 0 ? 1 : 0;
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}
export function poissonCdf(k: number, lambda: number): number {
  if (!Number.isFinite(k)) return k === Infinity ? 1 : 0;
  let sum = 0;
  for (let i = 0; i <= k; i++) sum += poissonPmf(i, lambda);
  return Math.min(1, sum);
}
/** Standard Dixon–Coles factors; constrain rho so every factor stays nonnegative. */
export function dixonColesTau(h: number, a: number, lh: number, la: number): number {
  const lower = Math.max(-1 / lh, -1 / la);
  const upper = Math.min(1, 1 / (lh * la));
  const rho = Math.min(upper, Math.max(lower, ENGINE_CONFIG.DC_RHO));
  if (h === 0 && a === 0) return 1 - lh * la * rho;
  if (h === 0 && a === 1) return 1 + lh * rho;
  if (h === 1 && a === 0) return 1 + la * rho;
  if (h === 1 && a === 1) return 1 - rho;
  return 1;
}
type Score = { h: number; a: number; p: number };
function grid(fit: GoalModelFit, max = GRID_MAX): Score[] {
  const {lambdaHome: lh, lambdaAway: la} = fit;
  if (!Number.isFinite(lh) || !Number.isFinite(la) || lh <= 0 || la <= 0 || lh > 10 || la > 10) throw new RangeError("Invalid goal rates");
  const home = [Math.exp(-lh)], away = [Math.exp(-la)];
  for (let i = 1; i <= max; i++) {
    home.push(home[i - 1] * lh / i);
    away.push(away[i - 1] * la / i);
  }
  const scores: Score[] = [];
  let total = 0;
  for (let h = 0; h <= max; h++) for (let a = 0; a <= max; a++) {
    const p = home[h] * away[a] * Math.max(0, dixonColesTau(h, a, lh, la));
    scores.push({h, a, p}); total += p;
  }
  return scores.map(s => ({ ...s, p: s.p / total }));
}
const sum = (scores: Score[], predicate: (s: Score) => boolean): number =>
  scores.reduce((p, s) => p + (predicate(s) ? s.p : 0), 0);
const validProb = (p: unknown): p is number => typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1;
export function noVigOver(over: unknown, under: unknown): number | undefined {
  if (typeof over !== "number" || typeof under !== "number" || !Number.isFinite(over) || !Number.isFinite(under) || over <= 1 || under <= 1) return undefined;
  return (1 / over) / (1 / over + 1 / under);
}
export function fitGoalModel(target: { pHome?: number; pDraw?: number; pAway?: number; pOver25?: number }): GoalModelFit {
  const keys = ["pHome", "pDraw", "pAway", "pOver25"] as const;
  const usable = keys.filter(k => validProb(target[k]));
  let best: GoalModelFit = { lambdaHome: 1.45, lambdaAway: 1.15, confidence: 0 };
  if (!usable.length) return best;
  let error = Infinity;
  // Integer loop counters avoid floating point endpoint drift.
  for (let total = 5; total <= 60; total++) for (let share = 10; share <= 90; share += 2) {
    const candidate = { lambdaHome: total / 10 * share / 100, lambdaAway: total / 10 * (100 - share) / 100, confidence: 0 };
    const lh = candidate.lambdaHome, la = candidate.lambdaAway;
    const home = [Math.exp(-lh)], away = [Math.exp(-la)];
    for (let k = 1; k <= 12; k++) { home.push(home[k-1] * lh / k); away.push(away[k-1] * la / k); }
    let pHome = 0, pDraw = 0, pAway = 0, pOver25 = 0;
    for (let h=0; h<=12; h++) for (let a=0; a<=12; a++) {
      const p = home[h] * away[a] * (h <= 1 && a <= 1 ? Math.max(0,dixonColesTau(h,a,lh,la)) : 1);
      if (h > a) pHome += p;
      else if (h === a) pDraw += p;
      else pAway += p;
      if (h + a > 2.5) pOver25 += p;
    }
    const mass = pHome + pDraw + pAway;
    pHome /= mass; pDraw /= mass; pAway /= mass; pOver25 /= mass;
    const model = {pHome, pDraw, pAway, pOver25};
    const mse = usable.reduce((n, k) => n + (model[k] - target[k]!) ** 2, 0) / usable.length;
    if (mse < error) {
      error = mse;
      best = { ...candidate, confidence: Math.max(0, 1 - 5 * Math.sqrt(mse)) };
    }
  }
  return best;
}
export function goalModel1X2(fit: GoalModelFit) {
  const g = grid(fit);
  return { pHome: sum(g, s => s.h > s.a), pDraw: sum(g, s => s.h === s.a), pAway: sum(g, s => s.h < s.a) };
}
export function goalModelOverUnder(fit: GoalModelFit, line: number) {
  const pUnder = sum(grid(fit), s => s.h + s.a < line);
  return { pOver: 1 - pUnder, pUnder };
}
export function goalModelBtts(fit: GoalModelFit) {
  const pYes = sum(grid(fit), s => s.h > 0 && s.a > 0);
  return { pYes, pNo: 1 - pYes };
}
export function goalModelCorrectScore(fit: GoalModelFit, maxGoals = 6): Map<string, number> {
  // Subset, not distribution conditional on staying inside the displayed score range.
  return new Map(grid(fit).filter(s => s.h <= maxGoals && s.a <= maxGoals).map(s => [`${s.h}-${s.a}`, s.p]));
}
export function goalModelMostLikelyScore(fit: GoalModelFit) {
  let score = "0-0", probability = 0;
  for (const [k,p] of goalModelCorrectScore(fit, GRID_MAX)) if (p > probability) { score = k; probability = p; }
  return { score, probability };
}
export function goalModelWinBtts(fit: GoalModelFit) {
  const g = grid(fit);
  return { home: sum(g, s => s.h > s.a && s.a > 0), away: sum(g, s => s.a > s.h && s.h > 0) };
}
export function goalModelBttsOver25(fit: GoalModelFit): number {
  return sum(grid(fit), s => s.h > 0 && s.a > 0 && s.h + s.a > 2.5);
}
const outcome = (h: number, a: number) => h > a ? "1" : h < a ? "2" : "X";
function binomial(n: number, share: number): number[] {
  const p = [(1 - share) ** n];
  for (let k = 1; k <= n; k++) p.push(p[k - 1] * (n - k + 1) / k * share / (1 - share));
  return p;
}
/** Conditional split of each team's full-time total into first/second half.
 * 45% first-half intensity is an explicit uncalibrated assumption. */
export function goalModelHtFt(fit: GoalModelFit, firstHalfShare = 0.45): Map<string, number> {
  if (!(firstHalfShare > 0 && firstHalfShare < 1)) throw new RangeError("Invalid first-half share");
  const bins = Array.from({length: GRID_MAX + 1}, (_, n) => binomial(n, firstHalfShare));
  const result = new Map<string, number>();
  for (const h of ["1","X","2"]) for (const a of ["1","X","2"]) result.set(h + "/" + a, 0);
  for (const {h,a,p} of grid(fit)) for (let hh = 0; hh <= h; hh++) for (let ha = 0; ha <= a; ha++) {
    const key = outcome(hh,ha) + "/" + outcome(h,a);
    result.set(key, result.get(key)! + p * bins[h][hh] * bins[a][ha]);
  }
  return result;
}
