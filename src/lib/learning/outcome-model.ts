/**
 * Outcome model — self-learning layer on top of the prediction engine
 * ───────────────────────────────────────────────────────────────────
 * Learns from every settled pick how far the engine's probabilities can be
 * trusted, and corrects them. It does NOT change the engine, the stored
 * predictions or the existing feedback loop; it only reads graded picks and
 * produces a corrected ("learned") probability that the API adds next to
 * the engine's own number.
 *
 * Model (one per market: 1X2, double chance, O/U 2.5, BTTS, …)
 *   P(win) = σ( a + b·logit(model prob) + c·logit(bookmaker prob) + d·hasPrice + league offset )
 *   - fitted by ridge-regularised logistic regression (Newton), pulled
 *     towards "trust the engine as-is" (a=0, b=1, c=0, d=0) when data is thin
 *   - the bookmaker's margin-free probability is used when a real price
 *     exists (1X2, double chance, draw no bet, O/U 2.5)
 *   - per-league offsets with strong shrinkage learn leagues where the
 *     engine is systematically too optimistic or too cautious
 *   - recent results count more (half-life 90 days), so the model keeps
 *     adapting as the engine, sources and leagues change
 *
 * Honesty check (walk-forward): each market is first trained on older
 * results and scored on the most recent 20%. The correction is only switched
 * on ("active") for markets where it beat the raw engine on those unseen
 * picks. Everything is retrained daily after results come in, and at most
 * every 20 hours on demand.
 *
 * Stored in ModelState (key "outcome_model_v1", JSON in `notes`) — no schema change.
 */

import { db } from "@/lib/db";
import { impliedProb, oddsView } from "@/lib/odds/real-odds";

export const OUTCOME_MODEL_KEY = "outcome_model_v1";
const HALF_LIFE_DAYS = 90;
const LOOKBACK_DAYS = 365;
const MIN_MARKET_SAMPLES = 40;
const MAX_AGE_HOURS = 20;
const LAMBDA = 5; // ridge strength towards the engine's own probability
const LAMBDA_LEAGUE = 12; // ridge strength for per-league offsets

export type Trust = "high" | "medium" | "low" | "learning";

export type MarketModel = {
  market: string;
  n: number;
  hitRate: number;
  claimed: number;
  w: number[];
  league: Record<string, number>;
  brierRaw: number;
  brierLearned: number;
  holdoutN: number;
  active: boolean;
  trust: Trust;
  overconfident: { band: string; n: number; claimed: number; actual: number }[];
};

export type OutcomeModel = {
  version: 1;
  trainedAt: string;
  samples: number;
  skipped: number;
  halfLifeDays: number;
  markets: Record<string, MarketModel>;
};

type MatchLike = {
  homeTeam: string;
  awayTeam: string;
  oddsJson?: string | null;
  bestBookOddsJson?: string | null;
  leagueId?: string | null;
};

export type Sample = { y: number; x: number[]; wt: number; league: string | null; p: number; date: string };

const sig = (z: number) => 1 / (1 + Math.exp(-z));
const logit = (p: number) => {
  const c = Math.min(0.98, Math.max(0.02, p));
  return Math.log(c / (1 - c));
};
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export function features(probability: number, market: string, selection: string, m: MatchLike): number[] {
  const q = impliedProb(market, selection, m);
  return q === null ? [1, logit(probability), 0, 0] : [1, logit(probability), logit(q), 1];
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-9;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-9));
}

function fitWeights(samples: Sample[]): number[] {
  const w0 = [0, 1, 0, 0];
  let w = [...w0];
  for (let it = 0; it < 30; it++) {
    const g = w.map((wi, i) => LAMBDA * (wi - w0[i]));
    const H = w.map((_, i) => w.map((__, j) => (i === j ? LAMBDA : 0)));
    for (const s of samples) {
      const pr = sig(dot(w, s.x));
      const r = s.wt * (pr - s.y);
      const v = s.wt * pr * (1 - pr);
      for (let i = 0; i < 4; i++) {
        g[i] += r * s.x[i];
        for (let j = 0; j < 4; j++) H[i][j] += v * s.x[i] * s.x[j];
      }
    }
    const step = solve(H, g);
    w = w.map((wi, i) => wi - step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-6) break;
  }
  return w;
}

function fitLeagues(samples: Sample[], w: number[]): Record<string, number> {
  const by = new Map<string, Sample[]>();
  for (const s of samples) if (s.league) {
    if (!by.has(s.league)) by.set(s.league, []);
    by.get(s.league)!.push(s);
  }
  const out: Record<string, number> = {};
  for (const [league, ss] of by) {
    let b = 0;
    for (let it = 0; it < 15; it++) {
      let g = LAMBDA_LEAGUE * b, h = LAMBDA_LEAGUE;
      for (const s of ss) {
        const pr = sig(dot(w, s.x) + b);
        g += s.wt * (pr - s.y);
        h += s.wt * pr * (1 - pr);
      }
      b -= g / h;
    }
    if (Math.abs(b) > 0.02) out[league] = r4(b);
  }
  return out;
}

export const predict = (w: number[], league: Record<string, number>, s: { x: number[]; league: string | null }) =>
  sig(dot(w, s.x) + (s.league ? league[s.league] ?? 0 : 0));

const brier = (ss: Sample[], f: (s: Sample) => number) =>
  ss.length ? ss.reduce((a, s) => a + (f(s) - s.y) ** 2, 0) / ss.length : 0;

function overconfidence(ss: Sample[]) {
  const bands: [number, number][] = [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1.01]];
  const out: MarketModel["overconfident"] = [];
  for (const [lo, hi] of bands) {
    const b = ss.filter(s => s.p >= lo && s.p < hi);
    if (b.length < 20) continue;
    const claimed = b.reduce((a, s) => a + s.p, 0) / b.length;
    const actual = b.reduce((a, s) => a + s.y, 0) / b.length;
    if (claimed - actual >= 0.07) {
      out.push({ band: `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}%`, n: b.length, claimed: r4(claimed), actual: r4(actual) });
    }
  }
  return out;
}

export function trainMarket(market: string, all: Sample[]): MarketModel {
  const n = all.length;
  const hitRate = all.reduce((a, s) => a + s.y, 0) / n;
  const claimed = all.reduce((a, s) => a + s.p, 0) / n;
  const base: MarketModel = {
    market, n, hitRate: r4(hitRate), claimed: r4(claimed), w: [0, 1, 0, 0], league: {},
    brierRaw: r4(brier(all, s => s.p)), brierLearned: r4(brier(all, s => s.p)), holdoutN: 0,
    active: false, trust: "learning", overconfident: overconfidence(all),
  };
  if (n < MIN_MARKET_SAMPLES) return base;

  // Walk-forward check: train on older 80%, score on newest 20%.
  const sorted = [...all].sort((a, b) => a.date.localeCompare(b.date));
  const cut = Math.floor(n * 0.8);
  const train = sorted.slice(0, cut), test = sorted.slice(cut);
  const wT = fitWeights(train);
  const lT = fitLeagues(train, wT);
  const brierRaw = brier(test, s => s.p);
  const brierLearned = brier(test, s => predict(wT, lT, s));
  const trainRate = train.reduce((a, s) => a + s.y, 0) / train.length;
  const brierBase = brier(test, () => trainRate);
  const active = brierLearned < brierRaw - 0.0005;
  const best = Math.min(brierRaw, brierLearned);
  const skill = brierBase > 0 ? 1 - best / brierBase : 0;
  const trust: Trust = n >= 150 && skill >= 0.05 ? "high" : skill > 0 ? "medium" : "low";

  // Final model on everything.
  const w = fitWeights(all);
  const league = fitLeagues(all, w);
  return {
    ...base, w: w.map(r4), league, brierRaw: r4(brierRaw), brierLearned: r4(brierLearned),
    holdoutN: test.length, active, trust,
  };
}

/** Train from all graded picks (last 365 days). */
export async function trainOutcomeModel(): Promise<OutcomeModel> {
  const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
  const rows = await db.prediction.findMany({
    where: {
      evaluated: true,
      correct: { not: null },
      coverage: { not: "stub" },
      match: { matchDate: { gte: cutoff }, status: "finished" },
    },
    select: {
      market: true, selection: true, probability: true, correct: true,
      match: {
        select: {
          matchDate: true, leagueId: true, homeTeam: true, awayTeam: true,
          oddsJson: true, bestBookOddsJson: true, htHomeScore: true, corners: true, cards: true,
        },
      },
    },
    take: 50000,
  });

  const today = Date.now();
  const byMarket = new Map<string, Sample[]>();
  let skipped = 0;
  for (const r of rows) {
    const m = r.match;
    // Picks that could not really be settled (missing half-time score,
    // corners or cards) are ignored — they were recorded as losses.
    if ((r.market === "htft" && m.htHomeScore === null)
      || (r.market === "corners_ou" && m.corners === null)
      || (r.market === "cards_ou" && m.cards === null)
      || !(r.probability > 0 && r.probability < 1)) { skipped++; continue; }
    const days = Math.max(0, (today - new Date(`${m.matchDate}T12:00:00Z`).getTime()) / 86400000);
    const s: Sample = {
      y: r.correct ? 1 : 0,
      x: features(r.probability, r.market, r.selection, m),
      wt: Math.pow(0.5, days / HALF_LIFE_DAYS),
      league: m.leagueId,
      p: r.probability,
      date: m.matchDate,
    };
    if (!byMarket.has(r.market)) byMarket.set(r.market, []);
    byMarket.get(r.market)!.push(s);
  }

  const markets: Record<string, MarketModel> = {};
  for (const [market, ss] of byMarket) {
    // A market that never won over many picks means it can't be graded
    // (no data), not that the engine is always wrong — leave it out.
    if (ss.length >= 30 && ss.every(s => s.y === 0)) { skipped += ss.length; continue; }
    markets[market] = trainMarket(market, ss);
  }
  return {
    version: 1,
    trainedAt: new Date().toISOString(),
    samples: rows.length - skipped,
    skipped,
    halfLifeDays: HALF_LIFE_DAYS,
    markets,
  };
}

// ── Cache + persistence ─────────────────────────────────────────────────────
const g = globalThis as unknown as { __outcomeModel?: { model: OutcomeModel | null; at: number } };

async function save(model: OutcomeModel) {
  await db.modelState.upsert({
    where: { key: OUTCOME_MODEL_KEY },
    create: { key: OUTCOME_MODEL_KEY, value: model.samples, notes: JSON.stringify(model) },
    update: { value: model.samples, notes: JSON.stringify(model) },
  });
}

/**
 * The current learned model. Uses a 10-minute in-memory cache, then the DB
 * copy, and retrains when the stored copy is older than 20 hours (or when
 * `retrain` is set). Never throws — returns null if nothing is available,
 * in which case the site simply shows the engine's own numbers.
 */
export async function getOutcomeModel(opts?: { retrain?: boolean }): Promise<OutcomeModel | null> {
  const cached = g.__outcomeModel;
  if (!opts?.retrain && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.model;
  try {
    let model: OutcomeModel | null = null;
    if (!opts?.retrain) {
      const row = await db.modelState.findUnique({ where: { key: OUTCOME_MODEL_KEY } });
      if (row?.notes) {
        try { model = JSON.parse(row.notes) as OutcomeModel; } catch { model = null; }
      }
    }
    const stale = !model || Date.now() - new Date(model.trainedAt).getTime() > MAX_AGE_HOURS * 3600000;
    if (stale) {
      model = await trainOutcomeModel();
      await save(model);
    }
    g.__outcomeModel = { model, at: Date.now() };
    return model;
  } catch (err) {
    console.warn("[outcome-model] unavailable:", err);
    return cached?.model ?? null;
  }
}

/** Learned win probability for one pick, or null when the market's correction isn't active. */
export function learnedProbability(
  model: OutcomeModel | null | undefined,
  p: { market: string; selection: string; probability: number },
  m: MatchLike | null | undefined,
): number | null {
  const mm = model?.markets?.[p.market];
  if (!mm || !mm.active || !m || !(p.probability > 0 && p.probability < 1)) return null;
  const x = features(p.probability, p.market, p.selection, m);
  const z = dot(mm.w, x) + (m.leagueId ? mm.league[m.leagueId] ?? 0 : 0);
  return Math.min(0.99, Math.max(0.01, sig(z)));
}

/** Fields the API adds to a prediction: learned probability, learned edge, trust. */
export function learnView(
  p: { market: string; selection: string; probability: number },
  m: MatchLike | null | undefined,
  model: OutcomeModel | null | undefined,
  odds: number | null,
): { learnedProb: number | null; learnedEdge: number | null; trust: Trust } {
  const lp = learnedProbability(model, p, m);
  return {
    learnedProb: lp === null ? null : Math.round(lp * 1000) / 1000,
    learnedEdge: lp !== null && odds && odds > 1 ? Math.round((lp * odds - 1) * 1000) / 1000 : null,
    trust: model?.markets?.[p.market]?.trust ?? "learning",
  };
}

/** Real odds + learned probability for a prediction, ready to spread into an API response. */
export function predView<P extends { market: string; selection: string; probability: number; bookOdds: number | null; edge: number | null; bestBook?: string | null }>(
  p: P,
  m: MatchLike | null | undefined,
  model: OutcomeModel | null | undefined,
) {
  const o = oddsView(p, m);
  return { ...o, ...learnView(p, m, model, o.bookOdds) };
}
