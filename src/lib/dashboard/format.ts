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
    double_chance: "Double chance",
    dnb: "Draw no bet",
    ou15: "Goals over/under 1.5",
    ou25: "Goals over/under 2.5",
    ou35: "Goals over/under 3.5",
    btts: "Both teams to score",
    asian_handicap: "Asian handicap",
    htft: "Half-time / Full-time",
    correct_score: "Correct score",
    win_btts: "Win + both teams score",
    corners_ou: "Corners over/under",
    corners_first: "First to N corners",
    cards_ou: "Cards over/under",
    bet_builder: "Bet builder (combo)",
  };
  return labels[market] ?? market;
}

/** Markets with no bookmaker price and no reliable grading — shown last, as "specials". */
export const SPECIAL_MARKETS = new Set(["htft", "correct_score", "win_btts", "corners_ou", "corners_first", "cards_ou", "bet_builder"]);

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const SIDE: Record<string, string> = { "1": "home", X: "draw", "2": "away" };

/** Plain-language meaning of an Asian handicap line, e.g. -1.5 → "must win by 2+". */
function handicapHint(line: number): string | null {
  if (!Number.isFinite(line) || Math.abs(line * 2) % 2 !== 1) return null; // only half-goal lines
  const n = Math.floor(Math.abs(line)); // -1.5 → 1, +0.5 → 0
  if (line < 0) return n === 0 ? "must win" : `must win by ${n + 1}+`;
  return n === 0 ? "win or draw" : `win, draw or lose by ${n}`;
}

export function selectionLabel(market: string, selection: string): string {
  const sel = (selection ?? "").trim();
  if (market === "1x2") {
    if (sel === "1") return "1 (Home win)";
    if (sel === "X") return "X (Draw)";
    if (sel === "2") return "2 (Away win)";
  }
  if (market === "double_chance") {
    if (sel === "1X") return "1X (Home or draw)";
    if (sel === "X2") return "X2 (Draw or away)";
    if (sel === "12") return "12 (Home or away)";
  }
  const ouLine: Record<string, string> = { ou15: "1.5", ou25: "2.5", ou35: "3.5" };
  if (ouLine[market] && /^(over|under)$/i.test(sel)) {
    return `${sel.toLowerCase() === "over" ? "Over" : "Under"} ${ouLine[market]} goals`;
  }
  if (market === "btts") {
    return /^yes$/i.test(sel) ? "Yes — both teams score" : "No — at least one team fails to score";
  }
  if (market === "win_btts") {
    if (/^no$/i.test(sel)) return "No — neither team wins with both scoring";
    return cap(sel.replace(/\s*\+\s*BTTS$/i, " & both teams score"));
  }
  if (market === "dnb") {
    return `${sel.replace(/\s*DNB\s*$/i, "")} to win (draw = stake back)`;
  }
  if (market === "htft") {
    const m = sel.match(/^([1X2])\/([1X2])$/i);
    if (m) return `${sel.toUpperCase()} (${SIDE[m[1].toUpperCase()]} at half-time, ${SIDE[m[2].toUpperCase()]} at full-time)`;
  }
  if (market === "correct_score") {
    const m = sel.match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (m) return `${m[1]}-${m[2]} (home ${m[1]}, away ${m[2]})`;
  }
  if (market === "asian_handicap") {
    const m = sel.match(/^(.*?)\s*([+-]\d+(?:\.\d+)?)$/);
    if (m) {
      const hint = handicapHint(parseFloat(m[2]));
      return `${m[1]} ${m[2]}${hint ? ` (${hint})` : ""}`;
    }
  }
  if (market === "corners_ou" || market === "cards_ou") {
    const m = sel.match(/^(over|under)\s+(\d+(?:\.\d+)?)$/i);
    if (m) return `${cap(m[1].toLowerCase())} ${m[2]} ${market === "corners_ou" ? "corners" : "cards"}`;
  }
  if (market === "bet_builder") {
    // "ou15: over + corners_first: Arsenal first to 5 corners + ou35: under"
    return sel.split(/\s+\+\s+/).map(part => {
      const m = part.match(/^([a-z0-9_]+):\s*(.*)$/i);
      return m ? selectionLabel(m[1], m[2]) : part;
    }).join(" + ");
  }
  return cap(sel);
}
