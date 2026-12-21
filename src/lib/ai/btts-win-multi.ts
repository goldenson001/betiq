/**
 * Gemini "BTTS + Win" multi — one daily parlay of 4–6 legs mixing
 * both-teams-to-score picks and match-winner picks.
 *
 * A leg needs ALL of:
 *   - Gemini's own pick in that market (BTTS yes/no, or home/away win), with a
 *     final probability of at least 60% (BTTS) / 55% (win);
 *   - support from the prediction sites Gemini found (FootyStats, Forebet,
 *     OLBG, Soccer Stats Hub): at least 2 sites, and the sites agreeing with the
 *     pick must outweigh the others when each site is weighted by its own
 *     graded track record (lib/ai/gemini-learning → siteReliability);
 *   - for win legs, Gemini's probability not below the bookmaker's.
 * Legs are ranked by 0.6 × Gemini probability + 0.4 × weighted site support.
 * One leg per match; the 4–6 strongest legs are used (a 5th/6th leg is only
 * added when it is as strong as the 4th's threshold).
 *
 * Win legs use the real bookmaker price; BTTS has no real price in our data,
 * so its odds are ESTIMATED from Gemini's probability (marked "est.").
 * Frozen analyses → past days are rebuilt for an honest 14-day record.
 */

import type { DPMatch } from "@/lib/daily-parlays/builder";
import type { MatchAnalysis } from "./match-analysis";
import { siteReliability, type GeminiModel } from "./gemini-learning";
import { impliedProb } from "@/lib/odds/real-odds";

export type MultiLeg = {
  matchId: string;
  match: string;
  league: string;
  kickoff: string;
  market: "btts" | "1x2";
  selection: string;
  label: string;
  odds: number;
  estimated: boolean;
  winChance: number;
  marketProb?: number;
  support: string;
  score: number;
  result: "won" | "lost" | "pending";
  scoreLine: string | null;
};
export type MultiParlay = {
  id: string; name: string; description: string; legs: MultiLeg[];
  combinedOdds: number; winChance: number; status: "won" | "lost" | "pending"; estimatedOdds: boolean;
};

const parse = (s: string | null | undefined): any => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } };
const r2 = (x: number) => Math.round(x * 100) / 100;

function legResult(market: string, sel: string, m: DPMatch): "won" | "lost" | "pending" {
  if (m.status !== "finished" || m.homeScore === null || m.awayScore === null) return "pending";
  if (market === "btts") return ((m.homeScore > 0 && m.awayScore > 0) === (sel === "yes")) ? "won" : "lost";
  const res = m.homeScore > m.awayScore ? "1" : m.homeScore < m.awayScore ? "2" : "X";
  return res === sel ? "won" : "lost";
}

function winPrice(m: DPMatch, sel: "1" | "2"): number | null {
  const best = parse(m.bestBookOddsJson), odds = parse(m.oddsJson);
  const k = sel === "1" ? "home" : "away";
  const b = Number(best?.[k]?.price);
  if (b > 1) return b;
  const o = Number(odds?.[k]);
  return o > 1 ? o : null;
}

export function buildBttsWinMulti(
  date: string,
  matches: DPMatch[],
  analyses: Map<string, MatchAnalysis>,
  model?: GeminiModel | null,
): { parlay: MultiParlay | null; candidates: number; note: string | null } {
  const legs: MultiLeg[] = [];
  for (const m of matches) {
    const a = analyses.get(m.id);
    if (!a) continue;
    // No verified external source feed under the free-tier policy.
    const sites: NonNullable<MatchAnalysis["sites"]> = [];
    const base = { matchId: m.id, match: `${m.homeTeam} v ${m.awayTeam}`, league: m.league?.name ?? "", kickoff: m.kickoffBrussels };
    const scoreLine = m.homeScore !== null && m.awayScore !== null ? `${m.homeScore}-${m.awayScore}` : null;
    const options: MultiLeg[] = [];

    const support = (kind: "btts" | "winner", sel: string) => {
      const voters = sites.filter(s => (kind === "btts" ? s.btts : s.winner) !== null);
      if (voters.length < 2) return null;
      let agree = 0, total = 0;
      const marks: string[] = [];
      for (const s of voters) {
        const w = siteReliability(model, s.site, kind);
        const yes = (kind === "btts" ? s.btts : s.winner) === sel;
        total += w; if (yes) agree += w;
        marks.push(`${s.site} ${yes ? "✓" : "✗"}`);
      }
      return { share: agree / total, text: marks.join(" · ") };
    };

    const pb = a.picks.find(p => p.market === "btts");
    if (pb && pb.probability >= 0.6) {
      const s = support("btts", pb.selection);
      if (s && s.share > 0.5) {
        options.push({
          ...base, market: "btts", selection: pb.selection,
          label: pb.selection === "yes" ? "Both teams to score: Yes" : "Both teams to score: No",
          odds: r2(0.95 / pb.probability), estimated: true, winChance: pb.probability,
          support: s.text, score: 0.6 * pb.probability + 0.4 * s.share,
          result: legResult("btts", pb.selection, m), scoreLine,
        });
      }
    }
    const pw = a.picks.find(p => p.market === "1x2" && (p.selection === "1" || p.selection === "2"));
    if (pw && pw.probability >= 0.55) {
      const price = winPrice(m, pw.selection as "1" | "2");
      const bq = impliedProb("1x2", pw.selection, m);
      const s = support("winner", pw.selection);
      if (price && price >= 1.15 && s && s.share > 0.5 && (bq === null || pw.probability >= bq - 0.02)) {
        const team = pw.selection === "1" ? m.homeTeam : m.awayTeam;
        options.push({
          ...base, market: "1x2", selection: pw.selection, label: `${pw.selection} (${team} win)`,
          odds: r2(price), estimated: false, winChance: pw.probability, marketProb: bq ?? undefined,
          support: s.text, score: 0.6 * pw.probability + 0.4 * s.share,
          result: legResult("1x2", pw.selection, m), scoreLine,
        });
      }
    }
    if (options.length) legs.push(options.sort((x, y) => y.score - x.score)[0]);
  }

  const ranked = legs.sort((x, y) => y.score - x.score);
  if (ranked.length < 4) {
    return { parlay: null, candidates: ranked.length, note: "Verified external prediction-site votes are unavailable. This legacy combination is disabled; use the observed-price multi-model groups." };
  }
  const cut = ranked[3].score - 0.02;
  const chosen = ranked.slice(0, 6).filter((l, i) => i < 4 || l.score >= cut);
  const combinedOdds = r2(chosen.reduce((o, l) => o * l.odds, 1));
  const winChance = Math.round(chosen.reduce((p, l) => p * l.winChance, 1) * 1000) / 1000;
  const status = chosen.some(l => l.result === "lost") ? "lost" : chosen.every(l => l.result === "won") ? "won" : "pending";
  return {
    parlay: {
      id: `gm-${date.replace(/-/g, "")}-bttswin`,
      name: "Gemini BTTS + Win Multi",
      description: `${chosen.length} picks (both teams to score and match winners) backed by Gemini and the prediction sites with the best records.`,
      legs: chosen, combinedOdds, winChance, status, estimatedOdds: chosen.some(l => l.estimated),
    },
    candidates: ranked.length,
    note: null,
  };
}
