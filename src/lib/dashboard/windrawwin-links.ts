/** Link-only public research integration. No republishing tips or bypassing access controls. */
const base = "https://www.windrawwin.com";
export function windrawwinLinks(home: string, away: string, date: string) {
  // WDW fixture URLs contain a provider-generated numeric ID; never guess one.
  const query = `site:windrawwin.com/tips/ "${home.replace(/"/g,"")}" "${away.replace(/"/g,"")}" ${date}`;
  return [
    {label:"Find this match on WinDrawWin",url:"https://www.google.com/search?q="+encodeURIComponent(query)},
    {label:"Today's fixtures",url:base+"/predictions/today/"},
    {label:"All leagues and form",url:base+"/predictions/"},
    {label:"BTTS statistics",url:base+"/statistics/both-teams-to-score/"},
    {label:"Over/under 2.5",url:base+"/statistics/over-under-25-goals/"},
    {label:"BTTS + win",url:base+"/statistics/both-teams-to-score-and-win/"},
    {label:"Corners statistics",url:base+"/statistics/corners/"},
    {label:"HT/FT statistics",url:base+"/statistics/htft/most-win-win-games/"},
  ];
}
