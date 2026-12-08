/**
 * Display helpers for the dashboard.
 */

export function confidenceColor(c: number): string {
  if (c >= 75) return "text-emerald-500 dark:text-emerald-400";
  if (c >= 60) return "text-lime-500 dark:text-lime-400";
  if (c >= 45) return "text-amber-500 dark:text-amber-400";
  return "text-rose-500 dark:text-rose-400";
}

export function confidenceBg(c: number): string {
  if (c >= 75) return "bg-emerald-500 dark:bg-emerald-400";
  if (c >= 60) return "bg-lime-500 dark:bg-lime-400";
  if (c >= 45) return "bg-amber-500 dark:bg-amber-400";
  return "bg-rose-500 dark:bg-rose-400";
}

export function edgeColor(edge?: number | null): string {
  if (edge === undefined || edge === null) return "text-muted-foreground";
  if (edge > 0.1) return "text-emerald-500 dark:text-emerald-400";
  if (edge > 0.03) return "text-lime-500 dark:text-lime-400";
  if (edge > 0) return "text-amber-500 dark:text-amber-400";
  return "text-rose-500 dark:text-rose-400";
}

export function formatOdds(o?: number | null): string {
  if (o === undefined || o === null) return "—";
  return o.toFixed(2);
}

export function formatPercent(p: number, digits: number = 0): string {
  return `${(p * 100).toFixed(digits)}%`;
}

/**
 * Format a Kelly stake (fraction of bankroll) for display.
 * Returns "—" for null/0, "<0.1%" for tiny stakes, otherwise "X.XX%".
 */
export function formatKelly(stake: number | null | undefined): string {
  if (stake === null || stake === undefined || stake <= 0) return "—";
  if (stake < 0.001) return "<0.1%";
  return `${(stake * 100).toFixed(2)}%`;
}

/**
 * Format a CLV (closing line value) for display.
 * Positive = good (beat the closing line), negative = bad.
 */
export function formatClv(clv: number | null | undefined): string {
  if (clv === null || clv === undefined) return "—";
  const pct = (clv * 100).toFixed(1);
  return `${clv > 0 ? "+" : ""}${pct}%`;
}

/**
 * Color for a CLV value — green if positive, red if negative.
 */
export function clvColor(clv: number | null | undefined): string {
  if (clv === null || clv === undefined) return "text-muted-foreground";
  if (clv > 0.01) return "text-emerald-500 dark:text-emerald-400";
  if (clv > 0) return "text-lime-500 dark:text-lime-400";
  if (clv > -0.01) return "text-amber-500 dark:text-amber-400";
  return "text-rose-500 dark:text-rose-400";
}

export function marketLabel(market: string): string {
  const labels: Record<string, string> = {
    "1x2": "1X2 — Match result",
    htft: "Half-time / Full-time",
    btts: "Both Teams to Score",
    win_btts: "Win + BTTS",
    ou15: "Goals O/U 1.5",
    ou25: "Goals O/U 2.5",
    ou35: "Goals O/U 3.5",
    asian_handicap: "Asian Handicap",
    corners_ou: "Corners Over/Under",
    corners_first: "First to N Corners",
    cards_ou: "Cards Over/Under",
    correct_score: "Correct Score",
    bet_builder: "Bet Builder",
    double_chance: "Double chance (1X / X2 / 12)",
    dnb: "Draw No Bet",
  };
  return labels[market] ?? market;
}

export function selectionLabel(market: string, selection: string): string {
  if (market === "1x2") {
    if (selection === "1") return "1 (Home win)";
    if (selection === "X") return "X (Draw)";
    if (selection === "2") return "2 (Away win)";
  }
  if (market === "btts") {
    return selection === "yes" ? "Yes — Both Score" : "No — Not Both";
  }
  if (market === "win_btts") {
    if (selection === "no") return "No — Neither Combo Hits";
    // Selections like "Arsenal win + BTTS" pass through
    return selection;
  }
  if (market === "double_chance") {
    if (selection === "1X") return "1X (Home or draw)";
    if (selection === "X2") return "X2 (Draw or away)";
    if (selection === "12") return "12 (Home or away)";
  }
  // Over/Under: the market title no longer says "Over", so spell out the side
  // and line ("under" → "Under 2.5") — previously it read "Over 2.5 Goals: under".
  const ouLine: Record<string, string> = { ou15: "1.5", ou25: "2.5", ou35: "3.5" };
  if (ouLine[market] && /^(over|under)$/i.test(selection)) {
    const side = selection.toLowerCase() === "over" ? "Over" : "Under";
    return `${side} ${ouLine[market]}`;
  }
  // DNB selections pass through with their team name (e.g. "Arsenal DNB")
  // btts / etc. pass through unchanged
  return selection;
}
