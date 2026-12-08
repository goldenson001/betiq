"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ChevronRight, ChevronDown, Clock } from "lucide-react";
import { PredictionRow, type PredictionView } from "./prediction-row";
import { cn } from "@/lib/utils";
import { SPECIAL_MARKETS } from "@/lib/dashboard/format";

export interface MatchView {
  id: string;
  externalId: string;
  matchDate: string;
  kickoffBrussels: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  homeForm: string | null;
  awayForm: string | null;
  h2hJson: string | null;
  league: { id: string; name: string; country: string } | null;
  predictions: PredictionView[];
}

interface MatchCardProps {
  match: MatchView;
  onOpen: (match: MatchView) => void;
}

// Main markets first (real bookmaker prices / gradable), specials last.
const MARKET_ORDER = [
  "1x2",
  "double_chance",
  "dnb",
  "ou25",
  "ou15",
  "ou35",
  "btts",
  "asian_handicap",
  "htft",
  "correct_score",
  "win_btts",
  "corners_ou",
  "cards_ou",
  "corners_first",
  "bet_builder",
];

// How many secondary picks (besides the top pick) to show by default.
// The rest are hidden behind a "Show all N markets" toggle.
// 3 secondary + 1 top = 4 picks visible by default — enough to convey the
// model's view without overwhelming the user. The full list is one click away.
const VISIBLE_SECONDARY_PICKS = 3;

export function MatchCard({ match, onOpen }: MatchCardProps) {
  const [expanded, setExpanded] = useState(false);

  const top = match.predictions.find((p) => p.isTopPick);
  const sorted = [...match.predictions].sort(
    (a, b) => MARKET_ORDER.indexOf(a.market) - MARKET_ORDER.indexOf(b.market) || b.confidence - a.confidence
  );
  const hasResult = match.status === "finished" && match.homeScore !== null && match.awayScore !== null;
  const isLive = match.status === "live" && match.homeScore !== null && match.awayScore !== null;
  // Defensive: never render a score for scheduled / postponed / cancelled matches.
  const hasScore =
    match.homeScore !== null &&
    match.awayScore !== null &&
    (match.status === "live" || match.status === "finished");
  const avgConfidence =
    match.predictions.length > 0
      ? Math.round(match.predictions.reduce((s, p) => s + p.confidence, 0) / match.predictions.length)
      : 0;
  const valueBetsCount = match.predictions.filter((p) => p.isValueBet).length;

  // Secondary picks — prioritize safe-high-odds → safe → value, then by
  // confidence. This surfaces the model's strongest non-top calls without
  // flooding the card with all 15 markets.
  // Main markets come first (strongest first); specials (corners, cards,
  // correct score, HT/FT, combos — estimated odds only) always go last,
  // in a fixed order, so 1X2 / double chance / goals are never buried.
  const strength = (p: (typeof sorted)[number]) =>
    (p.isSafeHighOdds ? 1000 : 0) + (p.isSafePick ? 100 : 0) + (p.isValueBet ? 10 : 0) + p.confidence;
  const rest = sorted.filter((p) => !p.isTopPick);
  const mainPicks = rest.filter((p) => !SPECIAL_MARKETS.has(p.market)).sort((a, b) => strength(b) - strength(a));
  const specialPicks = rest.filter((p) => SPECIAL_MARKETS.has(p.market));
  const secondary = [...mainPicks, ...specialPicks];
  const firstSpecialId = specialPicks[0]?.id;
  const visibleSecondary = expanded ? secondary : secondary.slice(0, VISIBLE_SECONDARY_PICKS);
  const hiddenCount = secondary.length - VISIBLE_SECONDARY_PICKS;

  // Open match detail when clicking on the card body, but NOT when clicking
  // the expand toggle (which has its own onClick that stops propagation).
  const openMatch = () => onOpen(match);

  return (
    <Card
      className="overflow-hidden cursor-pointer hover:border-primary/40 hover:shadow-md transition-all"
      onClick={openMatch}
    >
      <CardHeader className="pb-2 pt-3 px-4 bg-muted/30">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Clock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span className="text-xs font-mono font-medium text-muted-foreground">
              {match.kickoffBrussels}
            </span>
            <span className="text-xs text-muted-foreground truncate">·</span>
            <span className="text-xs text-muted-foreground truncate">{match.league?.name ?? "—"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {valueBetsCount > 0 && (
              <Badge variant="outline" className="text-[10px] border-amber-400 text-amber-600 dark:text-amber-400 font-semibold">
                {valueBetsCount} VALUE
              </Badge>
            )}
            {hasResult && (
              <Badge variant="secondary" className="text-[10px] font-semibold">
                FT
              </Badge>
            )}
            {isLive && (
              <Badge
                variant="outline"
                className="text-[10px] font-semibold border-rose-400 text-rose-600 dark:text-rose-300 gap-1"
                title="Live — auto-refreshing"
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-rose-500"></span>
                </span>
                LIVE
              </Badge>
            )}
            {!hasResult && !isLive && (
              <Badge
                variant="outline"
                className="text-[10px] font-semibold text-muted-foreground border-muted-foreground/30"
                title="To be played — kickoff time shown on the left"
              >
                TBP
              </Badge>
            )}
            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
          </div>
        </div>
      </CardHeader>
      <CardContent className="px-4 py-3">
        {/* Teams row with form badges */}
        <div className="flex items-center justify-between mb-2 gap-2">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-bold truncate text-right">{match.homeTeam}</div>
            {match.homeForm && (
              <div className="flex gap-0.5 mt-1 justify-end">
                {match.homeForm.slice(0, 5).split("").map((c, i) => (
                  <span
                    key={i}
                    className={
                      "w-3.5 h-3.5 rounded text-[8px] font-bold flex items-center justify-center " +
                      (c === "W"
                        ? "bg-emerald-500 text-white"
                        : c === "D"
                          ? "bg-amber-500 text-white"
                          : c === "L"
                            ? "bg-rose-500 text-white"
                            : "bg-muted text-muted-foreground")
                    }
                  >
                    {c}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className={
            "text-[10px] uppercase tracking-wider text-muted-foreground px-1.5 py-0.5 rounded font-semibold shrink-0 " +
            (hasResult
              ? "bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
              : isLive
                ? "bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                : "bg-muted")
          }>
            {hasResult
              ? `${match.homeScore}-${match.awayScore}`
              : isLive
                ? `${match.homeScore}-${match.awayScore}`
                : "TBP"}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-bold truncate">{match.awayTeam}</div>
            {match.awayForm && (
              <div className="flex gap-0.5 mt-1">
                {match.awayForm.slice(0, 5).split("").map((c, i) => (
                  <span
                    key={i}
                    className={
                      "w-3.5 h-3.5 rounded text-[8px] font-bold flex items-center justify-center " +
                      (c === "W"
                        ? "bg-emerald-500 text-white"
                        : c === "D"
                          ? "bg-amber-500 text-white"
                          : c === "L"
                            ? "bg-rose-500 text-white"
                            : "bg-muted text-muted-foreground")
                    }
                  >
                    {c}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* H2H summary mini-row — made more prominent per user request
            ("clients prefer to have the h2h visible there"). The row now shows
            the win-distribution + total games AND a small visual endorsement
            chip so the user can see at a glance whether history favors the
            home team, the away team, or is balanced. */}
        {match.h2hJson && (() => {
          try {
            const h2h = JSON.parse(match.h2hJson);
            if (!h2h || !h2h.totalGames) return null;
            // Determine which side H2H favors (for the mini-chip)
            const max = Math.max(h2h.homeWins, h2h.awayWins, h2h.draws);
            const endorsement =
              max === h2h.homeWins
                ? { label: "H2H → Home", color: "text-emerald-600 dark:text-emerald-400" }
                : max === h2h.awayWins
                  ? { label: "H2H → Away", color: "text-blue-600 dark:text-blue-400" }
                  : { label: "H2H → Draws", color: "text-amber-600 dark:text-amber-400" };
            return (
              <div className="flex items-center justify-center gap-2 text-[10px] mb-2 px-2 py-1 rounded bg-muted/40">
                <span className="uppercase tracking-wider font-semibold text-muted-foreground">H2H</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{h2h.homeWins}H</span>
                <span className="text-amber-600 dark:text-amber-400 font-semibold">{h2h.draws}D</span>
                <span className="text-blue-600 dark:text-blue-400 font-semibold">{h2h.awayWins}A</span>
                <span className="text-muted-foreground">·</span>
                <span className="text-muted-foreground">{h2h.totalGames} games</span>
                <span className="text-muted-foreground">·</span>
                <span className={"font-semibold " + endorsement.color}>{endorsement.label}</span>
              </div>
            );
          } catch { return null; }
        })()}

        {/* Alignment indicator — replaces the old avg-confidence bar to save
            vertical space. The avg confidence was a weak signal anyway (an
            "average" of 15 markets isn't actionable). The alignment indicator
            tells the user whether the model's 1X2 / O-U / BTTS picks form a
            coherent story. */}
        {(() => {
          const pick1x2 = match.predictions.find((p) => p.market === "1x2");
          const pickOu25 = match.predictions.find((p) => p.market === "ou25");
          const pickBtts = match.predictions.find((p) => p.market === "btts");
          if (!pick1x2 || !pickOu25 || !pickBtts) return null;
          const sel1x2 = pick1x2.selection;
          const selOu = pickOu25.selection;
          const selBtts = pickBtts.selection;
          const aggressive = selOu === "over" && selBtts === "yes";
          const defensive = selOu === "under" && selBtts === "no";
          const aligned = aggressive || defensive;
          const sideLabel = sel1x2 === "1" ? "Home" : sel1x2 === "2" ? "Away" : "Draw";
          if (!aligned) {
            return (
              <div className="flex items-center gap-1.5 mb-2 text-[10px] text-amber-700 dark:text-amber-300">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500" />
                <span className="uppercase tracking-wider font-semibold">
                  Mixed signals · {sideLabel} + {selOu} + BTTS {selBtts}
                </span>
                <span className="text-muted-foreground ml-auto">{match.predictions.length} mkts</span>
              </div>
            );
          }
          return (
            <div className="flex items-center gap-1.5 mb-2 text-[10px] text-emerald-700 dark:text-emerald-300">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span className="uppercase tracking-wider font-semibold">
                Aligned · {defensive ? "defensive" : "high-scoring"} {sideLabel.toLowerCase()}
              </span>
              <span className="text-muted-foreground ml-auto">{match.predictions.length} mkts</span>
            </div>
          );
        })()}

        {/* HERO top pick — visually distinct from secondary picks */}
        {top && (
          <div
            className="mb-2 rounded-md border border-primary/40 bg-primary/5 px-2.5 py-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[9px] uppercase tracking-wider text-primary font-bold mb-1 flex items-center gap-1">
              <span className="inline-block w-1 h-1 rounded-full bg-primary" />
              Top Pick
            </div>
            <PredictionRow p={top} />
          </div>
        )}

        {/* Secondary picks — limited to VISIBLE_SECONDARY_PICKS by default */}
        <div className="space-y-1" onClick={(e) => e.stopPropagation()}>
          {visibleSecondary.map((p) => (
            <div key={p.id}>
              {p.id === firstSpecialId && (
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground pt-2 pb-1">
                  Specials — estimated odds, for fun only
                </div>
              )}
              <PredictionRow p={p} compact />
            </div>
          ))}
        </div>

        {/* Expand / collapse toggle for the remaining markets */}
        {!expanded && hiddenCount > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(true);
            }}
            className="mt-2 w-full text-[10px] uppercase tracking-wider font-semibold text-muted-foreground hover:text-foreground hover:bg-accent/30 rounded py-1.5 flex items-center justify-center gap-1 transition-colors"
          >
            <ChevronDown className="h-3 w-3" />
            Show {hiddenCount} more market{hiddenCount === 1 ? "" : "s"}
          </button>
        )}
        {expanded && secondary.length > VISIBLE_SECONDARY_PICKS && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(false);
            }}
            className="mt-2 w-full text-[10px] uppercase tracking-wider font-semibold text-muted-foreground hover:text-foreground hover:bg-accent/30 rounded py-1.5 flex items-center justify-center gap-1 transition-colors"
          >
            <ChevronDown className="h-3 w-3 rotate-180" />
            Show less
          </button>
        )}

      </CardContent>
    </Card>
  );
}
