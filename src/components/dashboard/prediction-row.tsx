"use client";

import { cn } from "@/lib/utils";
import { confidenceColor, formatOdds, edgeColor, marketLabel, selectionLabel, formatKelly, formatClv, clvColor } from "@/lib/dashboard/format";

export interface PredictionView {
  id: string;
  market: string;
  selection: string;
  confidence: number;
  probability: number;
  fairOdds: number;
  bookOdds: number | null;
  edge: number | null;
  isTopPick: boolean;
  isValueBet: boolean;
  /** True when this is the lower-risk side of its market (prob >= 0.55 binary / >= 0.50 1X2). */
  isSafePick?: boolean;
  /**
   * True when this pick combines HIGHER ODDS (1.50–2.50) with ALL safety
   * precautions: multi-source consensus, strong edge, positive Kelly, safe
   * market. Investment-grade higher-odds picks.
   */
  isSafeHighOdds?: boolean;
  /** Number of distinct sources agreeing on this pick. */
  consensusSources?: number;
  /**
   * C2: Source disagreement — stdev of per-source probabilities for this pick.
   * Low (< 0.08) = sources agree (reliable), high (> 0.15) = sources disagree
   * ("lottery 62%" picks). Undefined when sources don't expose probabilities.
   */
  disagreement?: number | null;
  sourcesJson: string | null;
  /** Kelly criterion recommended stake (fraction of bankroll, 0-0.05). Null if not computed. */
  recommendedStake?: number | null;
  /** Closing Line Value — did our pick beat the closing line? Null if not computed. */
  clv?: number | null;
  /** Whether this prediction has been evaluated against actual result. */
  evaluated?: boolean;
  correct?: boolean | null;
  /** Coverage signal: "real" (scraper data), "inferred" (derived from 1X2), "stub" (synthesized). */
  coverage?: "real" | "inferred" | "stub";
  /** Bookmaker offering the best price for this pick (null when synthesized). */
  bestBook?: string | null;
  /** Where the shown odds come from (set by lib/odds/real-odds in the API). */
  oddsSource?: "bookmaker" | "from-1x2" | "estimated";
  /** Win probability after the self-learning correction (null = no correction for this market yet). */
  learnedProb?: number | null;
  /** Edge using the learned probability and the odds shown. */
  learnedEdge?: number | null;
  /** How far the learning model trusts this market, from its record on unseen results. */
  trust?: "high" | "medium" | "low" | "learning";
  /** Number of books compared to find this price. */
  booksShopped?: number;
  /** Edge gained vs the median-book price (line-shopping value, as a fraction). */
  shopSavingsPct?: number;
}

/**
 * C2: Render a small 3-dot indicator showing source disagreement.
 *   Green  (●●●) = stdev < 0.08 — sources agree (reliable)
 *   Amber (●●○) = stdev 0.08-0.15 — moderate disagreement
 *   Red    (●○○) = stdev > 0.15 — strong disagreement (lottery pick)
 */
function DisagreementIndicator({ disagreement }: { disagreement: number }) {
  const level = disagreement < 0.08 ? "agree" : disagreement < 0.15 ? "moderate" : "disagree";
  const color = level === "agree" ? "text-emerald-500" : level === "moderate" ? "text-amber-500" : "text-rose-500";
  const label = level === "agree" ? "Sources agree" : level === "moderate" ? "Sources differ" : "Sources disagree";
  return (
    <span
      className={`text-[9px] font-bold uppercase tracking-wider px-1 py-0.5 rounded border ${color} border-current/40`}
      title={`${label} (stdev ${(disagreement * 100).toFixed(1)}%)`}
    >
      {level === "agree" ? "AGREE" : level === "moderate" ? "MIXED" : "SPLIT"}
    </span>
  );
}

export function PredictionRow({ p, compact = false }: { p: PredictionView; compact?: boolean }) {
  const isValue = p.isValueBet;
  const isTop = p.isTopPick;
  const isSafe = p.isSafePick === true;
  const isSafeHighOdds = p.isSafeHighOdds === true;
  const hasKelly = p.recommendedStake !== undefined && p.recommendedStake !== null && p.recommendedStake > 0;
  const hasClv = p.clv !== undefined && p.clv !== null && p.clv !== 0;
  const consensus = p.consensusSources ?? 0;
  const hasDisagreement = p.disagreement !== undefined && p.disagreement !== null;
  // Coverage flag — stubs are dimmed to indicate low signal quality
  const isStub = p.coverage === "stub";
  const isInferred = p.coverage === "inferred";
  // Line-shopping metadata
  const hasBestBook = !!p.bestBook;
  const booksShopped = p.booksShopped ?? 0;
  const shopSavingsPct = p.shopSavingsPct ?? 0;
  // EV per €1 staked = (p × odds) − 1 (positive = +EV). Same number as edge,
  // just expressed in cents per €1 — shown only on lg+ to avoid duplicating
  // the Edge column on small screens.
  const evPerUnit = p.bookOdds && p.bookOdds > 1 ? p.probability * p.bookOdds - 1 : null;
  // Estimated = no real bookmaker price behind the odds shown.
  const estimated = p.oddsSource ? p.oddsSource === "estimated" : !p.bestBook;
  // Self-learning layer (lib/learning/outcome-model)
  const hasLearned = p.learnedProb !== undefined && p.learnedProb !== null;
  const trusted = p.trust === "high" || p.trust === "medium";
  const aiValue = hasLearned && trusted && !estimated && (p.learnedEdge ?? 0) >= 0.03;
  const aiCaution = hasLearned && p.learnedProb! < p.probability - 0.1;
  // Don't show badges that contradict the learned view (e.g. SAFE + AI CAUTION).
  const showSafe = isSafe && !aiCaution && !(hasLearned && p.learnedProb! < 0.6);
  const showValue = isValue && !aiCaution && !(p.learnedEdge !== null && p.learnedEdge !== undefined && p.learnedEdge < 0);
  // Price-source chip: only for a real bookmaker price, with a short name.
  const bookName = !p.bestBook ? null
    : /odds-api|best of/i.test(p.bestBook) ? "Best price"
    : /^espn$/i.test(p.bestBook) ? "ESPN"
    : p.bestBook;
  const showBook = hasBestBook && !isStub && p.oddsSource !== "from-1x2" && !/from 1x2/i.test(p.bestBook ?? "");
  return (
    <div
      className={cn(
        "flex items-center gap-2 px-2 rounded-md border border-border/50 transition-colors hover:bg-accent/30",
        compact ? "py-1" : "py-1.5",
        isSafeHighOdds && "bg-cyan-500/5 border-cyan-500/40 ring-1 ring-cyan-400/30",
        isValue && !isSafeHighOdds && "ring-1 ring-amber-400/40",
        isSafe && !isTop && !isSafeHighOdds && "bg-emerald-500/5 border-emerald-500/30",
        isStub && "opacity-50"
      )}
      title={isStub ? "Stub prediction — no scraper data. Treat with skepticism." : undefined}
    >
      <div className="flex-1 min-w-0">
        {/* Compact header: market + key badges on one line */}
        <div className="flex items-center gap-1 flex-wrap">
          <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide truncate">
            {marketLabel(p.market)}
          </span>
          {isStub && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-zinc-700 bg-zinc-300 px-1 py-0.5 rounded">
              STUB
            </span>
          )}
          {false && isInferred && !isStub && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-blue-950 bg-blue-200 px-1 py-0.5 rounded">
              INFERRED
            </span>
          )}
          {isSafeHighOdds && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-cyan-950 bg-cyan-400 px-1 py-0.5 rounded">
              SAFE HI-ODDS
            </span>
          )}
          {showSafe && !isSafeHighOdds && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-emerald-950 bg-emerald-400 px-1 py-0.5 rounded">
              SAFE
            </span>
          )}
          {showValue && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-amber-950 bg-amber-400 px-1 py-0.5 rounded">
              VALUE
            </span>
          )}
          {/* High-consensus badge: only when 3+ sources agree */}
          {consensus >= 3 && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-purple-950 bg-purple-300 px-1 py-0.5 rounded">
              {consensus}×
            </span>
          )}
          {hasDisagreement && <DisagreementIndicator disagreement={p.disagreement!} />}
          {hasKelly && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-blue-950 bg-blue-300 px-1 py-0.5 rounded">
              STAKE {formatKelly(p.recommendedStake)}
            </span>
          )}
          {showBook && (
            <span
              className="text-[9px] font-bold uppercase tracking-wider text-emerald-950 bg-emerald-300 px-1 py-0.5 rounded"
              title={`Real bookmaker price: ${p.bestBook}${booksShopped > 1 ? ` (best of ${booksShopped} books)` : ""}${shopSavingsPct > 0 ? ` · +${(shopSavingsPct * 100).toFixed(2)}% vs median` : ""}`}
            >
              ★ {bookName}{booksShopped > 1 ? ` ×${booksShopped}` : ""}
              {shopSavingsPct > 0.001 ? ` +${(shopSavingsPct * 100).toFixed(1)}%` : ""}
            </span>
          )}
          {aiValue && (
            <span
              className="text-[9px] font-bold uppercase tracking-wider text-violet-950 bg-violet-300 px-1 py-0.5 rounded"
              title={`After learning from past results this pick still shows +${((p.learnedEdge ?? 0) * 100).toFixed(1)}% value at the odds shown`}
            >
              AI VALUE
            </span>
          )}
          {aiCaution && (
            <span
              className="text-[9px] font-bold uppercase tracking-wider text-orange-950 bg-orange-300 px-1 py-0.5 rounded"
              title={`Past results show picks like this win less often than claimed: ${Math.round(p.probability * 100)}% claimed, about ${Math.round(p.learnedProb! * 100)}% in reality`}
            >
              AI CAUTION
            </span>
          )}
          {p.evaluated && p.correct !== null && p.correct !== undefined && (
            <span className={cn(
              "text-[9px] font-bold uppercase tracking-wider px-1 py-0.5 rounded",
              p.correct ? "bg-emerald-500 text-white" : "bg-rose-500 text-white"
            )}>
              {p.correct ? "WON" : "LOST"}
            </span>
          )}
        </div>
        <div className="text-xs sm:text-sm font-semibold mt-0.5 leading-snug break-words">
          {selectionLabel(p.market, p.selection)}
        </div>
      </div>
      {/* Right side — show only the most essential numbers on small screens,
          progressively revealing more on wider viewports.
          Default (mobile): Odds + Conf.
          sm+:                + Edge
          md+:                + CLV
          lg+:                + EV/€1
          xl+:                (Hold% dropped — it's a per-book metric that
                             wasn't actionable on a single-outcome view) */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {hasClv && (
          <div className="text-right hidden md:block w-10" title="Closing Line Value — did we beat the closing line?">
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground leading-none">CLV</div>
            <div className={cn("text-xs font-mono font-semibold tabular-nums", clvColor(p.clv))}>
              {formatClv(p.clv)}
            </div>
          </div>
        )}
        {evPerUnit !== null && Math.abs(evPerUnit) > 0.001 && (
          <div className="text-right hidden lg:block w-12" title="Expected value per €1 staked">
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground leading-none">EV/€1</div>
            <div className={cn(
              "text-xs font-mono font-semibold tabular-nums",
              evPerUnit > 0.01 ? "text-emerald-500" : evPerUnit < -0.01 ? "text-rose-500" : "text-muted-foreground"
            )}>
              {evPerUnit > 0 ? "+" : ""}{(evPerUnit * 100).toFixed(1)}c
            </div>
          </div>
        )}
        <div className="text-right">
          <div
            className="text-[9px] uppercase tracking-wider text-muted-foreground leading-none"
            title={
              estimated
                ? "No bookmaker price found — odds estimated from our probability"
                : p.oddsSource === "from-1x2"
                  ? "Priced from the real 1X2 bookmaker odds"
                  : `Bookmaker price${p.bestBook ? ` (${p.bestBook})` : ""}`
            }
          >
            {estimated ? "Est. odds" : "Odds"}
          </div>
          <div className={cn("text-xs sm:text-sm font-mono font-semibold tabular-nums", estimated && "text-muted-foreground")}>
            {formatOdds(p.bookOdds)}
            {p.oddsSource === "from-1x2" && <sup className="text-[8px] text-muted-foreground ml-0.5">1X2</sup>}
          </div>
        </div>
        <div className="text-right hidden sm:block w-10">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground leading-none">Edge</div>
          <div className={cn("text-xs font-mono font-semibold tabular-nums", edgeColor(p.edge))}>
            {p.edge !== null && p.edge !== undefined
              ? `${p.edge > 0 ? "+" : ""}${(p.edge * 100).toFixed(1)}%`
              : "—"}
          </div>
        </div>
        {hasLearned && (
          <div
            className="text-right w-9"
            title={`Win chance after the self-learning correction (engine said ${Math.round(p.probability * 100)}%). Trust in this market: ${p.trust ?? "learning"}.`}
          >
            <div className="text-[9px] uppercase tracking-wider text-violet-500 leading-none">AI</div>
            <div className={cn(
              "text-xs sm:text-sm font-bold tabular-nums leading-tight",
              p.learnedProb! >= 0.7 ? "text-emerald-500" : p.learnedProb! >= 0.5 ? "text-foreground" : "text-muted-foreground"
            )}>
              {Math.round(p.learnedProb! * 100)}%
            </div>
          </div>
        )}
        <div className="text-right w-9">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground leading-none">Conf.</div>
          <div className={cn("text-xs sm:text-sm font-bold tabular-nums leading-tight", confidenceColor(p.confidence))}>
            {p.confidence}%
          </div>
        </div>
      </div>
    </div>
  );
}
