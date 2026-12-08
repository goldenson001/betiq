"use client";

import { HelpCircle } from "lucide-react";

/** Short legend explaining how to read a pick. Collapsed by default. */
export function PickGuide() {
  const rows: [string, string][] = [
    ["1 / X / 2", "Match result: 1 = home team wins, X = draw, 2 = away team wins."],
    ["1X / X2 / 12", "Double chance (two results win): 1X = home or draw, X2 = draw or away, 12 = home or away (no draw)."],
    ["DNB", "Draw no bet: your team must win; a draw returns your stake."],
    ["Over / Under 2.5", "Total goals in the match: Over 2.5 = 3 or more, Under 2.5 = 2 or fewer."],
    ["BTTS Yes / No", "Both teams to score: Yes = each team scores at least once."],
    ["Odds", "Real bookmaker price (best across bookmakers when known). A small 1X2 tag means it is priced from the real 1X2 odds (double chance, draw no bet). \"Est. odds\" = no bookmaker price exists, so it is estimated from our probability."],
    ["Conf.", "Our model's estimated chance that the pick wins."],
    ["SAFE / VALUE", "SAFE = the lower-risk side of its market. VALUE = our chance is higher than the bookmaker's price suggests."],
    ["INFERRED", "Derived from another market (e.g. double chance from the 1X2 odds), not priced directly."],
  ];
  return (
    <details className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs group">
      <summary className="cursor-pointer select-none flex items-center gap-1.5 font-medium">
        <HelpCircle className="h-3.5 w-3.5 text-muted-foreground" />
        How to read the picks (1 X 2, double chance, odds…)
      </summary>
      <dl className="mt-2 grid sm:grid-cols-2 gap-x-4 gap-y-1.5">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-2">
            <dt className="font-mono font-semibold shrink-0 w-28">{k}</dt>
            <dd className="text-muted-foreground">{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
