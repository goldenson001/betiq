/**
 * Cross-check for parlay legs — every leg must be backed by the evidence.
 *
 *   1. Head-to-head (ESPN, last ~10 meetings). Counted from the actual games
 *      by team name (the stored win counts are not reliable). With 3+
 *      meetings the H2H must not contradict the pick; if it clearly
 *      SUPPORTS it, that is enough.
 *   2. No (or inconclusive) H2H → team strength (recent form, points per
 *      game, with home advantage) and the latest news (Gemini's analysis,
 *      which checks injuries, suspensions and line-ups) must back the pick,
 *      and strength must not point the other way.
 *   3. News that contradicts the pick always rules it out.
 *
 * Result per leg: ok + a short summary shown on the parlay card.
 */

import { sameTeam } from "@/lib/dedupe-view";

export type Signal = "supports" | "against" | "neutral" | "none";
export type LegCheck = { ok: boolean; h2h: Signal; strength: Signal; news: Signal; summary: string };

type MatchInfo = {
  homeTeam: string;
  awayTeam: string;
  h2hJson?: string | null;
  homeForm?: string | null;
  awayForm?: string | null;
};
export type NewsPicks = { picks: { market: string; selection: string; probability: number }[] } | null | undefined;

/** Outcomes (H = home win, D = draw, A = away win) in which a 1X2 / double-chance pick wins. */
const WIN_SET: Record<string, string[]> = { "1": ["H"], "2": ["A"], X: ["D"], "1X": ["H", "D"], X2: ["D", "A"], "12": ["H", "A"] };

function h2hTally(m: MatchInfo) {
  if (!m.h2hJson) return null;
  let parsed: { lastMatches?: { homeTeam: string; awayTeam: string; homeScore: number; awayScore: number }[] };
  try { parsed = JSON.parse(m.h2hJson); } catch { return null; }
  const games = (parsed?.lastMatches ?? []).slice(0, 10);
  let H = 0, D = 0, A = 0, over = 0, n = 0;
  for (const g of games) {
    if (typeof g.homeScore !== "number" || typeof g.awayScore !== "number") continue;
    const homeWasHome = sameTeam(g.homeTeam, m.homeTeam) && sameTeam(g.awayTeam, m.awayTeam);
    const homeWasAway = sameTeam(g.homeTeam, m.awayTeam) && sameTeam(g.awayTeam, m.homeTeam);
    if (!homeWasHome && !homeWasAway) continue;
    n++;
    if (g.homeScore + g.awayScore > 2.5) over++;
    if (g.homeScore === g.awayScore) { D++; continue; }
    const winnerIsHomeSide = g.homeScore > g.awayScore;
    // "H" = the team that is at home in the upcoming match won.
    if (winnerIsHomeSide === homeWasHome) H++; else A++;
  }
  return n ? { n, H, D, A, over } : null;
}

const ppg = (form?: string | null) => {
  const f = (form ?? "").toUpperCase().replace(/[^WDL]/g, "").slice(0, 5);
  if (f.length < 3) return null;
  return [...f].reduce((s, c) => s + (c === "W" ? 3 : c === "D" ? 1 : 0), 0) / f.length;
};

function h2hSignal(market: string, selection: string, t: ReturnType<typeof h2hTally>): Signal {
  if (!t || t.n < 3) return "none";
  if (market === "ou25") {
    const r = t.over / t.n;
    const rate = selection === "over" ? r : 1 - r;
    return rate >= 0.55 ? "supports" : rate <= 0.35 ? "against" : "neutral";
  }
  const set = WIN_SET[selection];
  if (!set) return "none";
  const rate = set.reduce((s, k) => s + (k === "H" ? t.H : k === "D" ? t.D : t.A), 0) / t.n;
  const single = set.length === 1;
  if (rate >= (single ? 0.5 : 0.6)) return "supports";
  if (rate < (single ? 0.34 : 0.5)) return "against";
  return "neutral";
}

function strengthSignal(market: string, selection: string, m: MatchInfo): { s: Signal; text: string } {
  const h = ppg(m.homeForm), a = ppg(m.awayForm);
  if (h === null || a === null || market === "ou25") return { s: "none", text: "" };
  const diff = h + 0.3 - a; // + home advantage
  const text = `form ${h.toFixed(1)} v ${a.toFixed(1)} pts/game`;
  let s: Signal = "neutral";
  switch (selection) {
    case "1": s = diff >= 0.5 ? "supports" : diff <= -0.2 ? "against" : "neutral"; break;
    case "2": s = diff <= -0.3 ? "supports" : diff >= 0.4 ? "against" : "neutral"; break;
    case "1X": s = diff >= 0 ? "supports" : diff <= -0.8 ? "against" : "neutral"; break;
    case "X2": s = diff <= 0.3 ? "supports" : diff >= 1.1 ? "against" : "neutral"; break;
    case "12": s = Math.abs(diff) >= 0.8 ? "supports" : "neutral"; break;
  }
  return { s, text };
}

function newsSignal(market: string, selection: string, news: NewsPicks): Signal {
  if (!news?.picks?.length) return "none";
  const same = news.picks.find(p => p.market === market);
  if (same) {
    if (same.selection === selection) return same.probability >= 0.5 ? "supports" : "neutral";
    // Over vs under, or a different double chance / result → contradiction.
    return "against";
  }
  // No pick in this market: check against Gemini's match-result view.
  const r = news.picks.find(p => p.market === "1x2");
  const set = WIN_SET[selection];
  if (r && set && r.probability >= 0.5) {
    const k = r.selection === "1" ? "H" : r.selection === "2" ? "A" : "D";
    return set.includes(k) ? "supports" : "against";
  }
  return "neutral";
}

const mark = (s: Signal) => (s === "supports" ? "✓" : s === "against" ? "✗" : "·");

export function crossCheck(leg: { market: string; selection: string }, m: MatchInfo, news?: NewsPicks): LegCheck {
  const t = h2hTally(m);
  const h2h = h2hSignal(leg.market, leg.selection, t);
  const st = strengthSignal(leg.market, leg.selection, m);
  const nw = newsSignal(leg.market, leg.selection, news);

  let ok: boolean;
  if (nw === "against" || h2h === "against") ok = false;
  else if (h2h === "supports") ok = true;
  else ok = st.s !== "against" && (st.s === "supports" || nw === "supports");

  const parts: string[] = [];
  if (t && t.n >= 3) {
    parts.push(leg.market === "ou25"
      ? `${mark(h2h)} H2H ${t.over}/${t.n} over 2.5`
      : `${mark(h2h)} H2H ${t.H}W-${t.D}D-${t.A}L`);
  } else parts.push(`· H2H ${t ? `only ${t.n}` : "none"}`);
  if (st.s !== "none") parts.push(`${mark(st.s)} ${st.text}`);
  if (nw !== "none") parts.push(`${mark(nw)} AI opinion${nw === "supports" ? " backs it" : nw === "against" ? " against" : ""}`);
  return { ok, h2h, strength: st.s, news: nw, summary: parts.join(" · ") };
}
