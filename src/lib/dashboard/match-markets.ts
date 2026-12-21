/** The complete original BetIQ per-match market menu. */
export const MATCH_MARKET_ORDER = ["1x2","double_chance","dnb","ou25","ou15","ou35","btts","asian_handicap","htft","correct_score","win_btts","corners_ou","cards_ou","corners_first","bet_builder"] as const;
export const unavailableMarketReason = (market: string): string => {
  if (market === "corners_first") return "No verified corner-event order available.";
  if (market === "corners_ou" || market === "cards_ou") return "Insufficient recorded venue-specific match totals.";
  return "No stored prediction for this match.";
};
