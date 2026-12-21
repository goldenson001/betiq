"use client";
import { useEffect, useState } from "react";
import { LegacyComparison } from "./legacy-comparison";
import { windrawwinLinks } from "@/lib/dashboard/windrawwin-links";
import type { summarizeHistory } from "@/lib/prediction/match-history";
import type { loadOpenFootballHistory } from "@/lib/scrapers/openfootball-history";
import type {VotesByModel} from "@/lib/ai/ensemble";
type History = ReturnType<typeof summarizeHistory> & {source:string;ensemble?:{models:string[];reviews:VotesByModel};archive?:Awaited<ReturnType<typeof loadOpenFootballHistory>>};
export function MatchResearch({id,home,away,date}:{id:string;home:string;away:string;date:string}) {
  const [history,setHistory] = useState<History|null>(null);
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    fetch("/api/matches/research?matchId="+encodeURIComponent(id),{signal:controller.signal})
      .then(r=>{if(!r.ok)throw Error("Research unavailable");return r.json();})
      .then(data=>{if(!controller.signal.aborted)setHistory(data);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[id]);
  return <section className="rounded-md border border-border/50 p-3 space-y-3">
    <h3 className="text-sm font-semibold">Match research &amp; statistics</h3>
    <div className="text-xs text-muted-foreground">BetIQ stored completed matches before kickoff · same competition only. Sample counts are shown; no data is not zero.</div>
    {history ? <>
      <div className="grid gap-2 sm:grid-cols-3">
        {[[home+" at home",history.home],[away+" away",history.away],["Stored H2H ("+home+")",history.h2h]].map(([label,raw])=>{
          const stat=raw as History["home"];
          return <div key={String(label)} className="rounded border p-2 text-xs space-y-1">
            <div className="font-medium">{String(label)}</div>
            <div>{stat.n} matches</div>
            {stat.n>0 ? <><div>W {stat.wins} · D {stat.draws} · L {stat.losses}</div><div>BTTS {stat.btts}/{stat.n} · O2.5 {stat.over25}/{stat.n}</div><div>Avg goals {stat.averageGoals?.toFixed(2)}</div><div>Corners {stat.corners.average?.toFixed(2)??"N/A"} (n={stat.corners.n})</div><div>Cards {stat.cards.average?.toFixed(2)??"N/A"} (n={stat.cards.n})</div></> : <div className="text-muted-foreground">No recorded history</div>}
          </div>;
        })}
      </div>
      {history.meetings.length>0 && <div className="space-y-1"><h4 className="text-xs font-medium">Previous meetings in BetIQ</h4>{history.meetings.map(m=><div key={m.date+m.homeTeam+m.awayTeam} className="grid grid-cols-[auto_1fr_auto_1fr] gap-2 text-xs items-center"><span className="text-muted-foreground">{m.date.slice(0,10)}</span><span className="text-right">{m.homeTeam}</span><strong>{m.homeScore}–{m.awayScore}</strong><span>{m.awayTeam}</span></div>)}</div>}
    </> : <div className="text-xs text-muted-foreground">{failed?"Stored history unavailable":"Loading stored history…"}</div>}
    {history?.ensemble && <div className="border-t pt-3 space-y-2"><h4 className="text-xs font-semibold">Model selections</h4><p className="text-xs text-muted-foreground">Separate statistical methods and optional external AI reviews. Statistical methods share the free match data; missing votes do not count as agreement. Original stored predictions remain unchanged.</p>{history.ensemble.models.length ? history.ensemble.models.map(model=><div key={model} className="rounded border p-2 text-xs"><strong>{model}</strong><div>{history.ensemble?.reviews[model]?.picks.map(p=>p.market+": "+p.selection).join(" · ")||"No recorded selections"}</div></div>):<p className="text-xs text-muted-foreground">No model reviews configured.</p>}</div>}
    {history?.archive && <div className="border-t pt-3 space-y-2">
      <h4 className="text-xs font-semibold">OpenFootball · historical results</h4>
      <p className="text-xs text-muted-foreground">Separate archive sample, same competition before match day. Not used to change predictions. Corners and cards are not provided by this archive.</p>
      {history.archive.status==="available" ? <>
        <p className="text-xs text-muted-foreground">Loaded seasons: {history.archive.seasons.join(", ")}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {[[home+" at home",history.archive.home],[away+" away",history.archive.away],["H2H ("+home+")",history.archive.h2h]].map(([label,raw])=>{
            const stat=raw as History["home"];
            return <div key={String(label)} className="rounded border p-2 text-xs space-y-1">
              <div className="font-medium">{String(label)}</div>
              <div>{stat.n} matches</div>
              {stat.n>0 ? <><div>W {stat.wins} · D {stat.draws} · L {stat.losses}</div><div>BTTS {stat.btts}/{stat.n} · O2.5 {stat.over25}/{stat.n}</div><div>Avg goals {stat.averageGoals?.toFixed(2)}</div></> : <div className="text-muted-foreground">No matching archive results</div>}
            </div>;
          })}
        </div>
        {history.archive.extra.n>0 && <div className="text-xs space-y-1">
          <div>H2H O1.5 {history.archive.extra.over15}/{history.archive.extra.n} · O3.5 {history.archive.extra.over35}/{history.archive.extra.n}</div>
          <div>BTTS + O2.5 {history.archive.extra.bttsOver25}/{history.archive.extra.n} · {home} win + BTTS {history.archive.extra.homeWinBtts}/{history.archive.extra.n}</div>
          <div>HT O0.5 {history.archive.extra.htN?history.archive.extra.htOver05+"/"+history.archive.extra.htN:"N/A"} · HT O1.5 {history.archive.extra.htN?history.archive.extra.htOver15+"/"+history.archive.extra.htN:"N/A"}</div>
          {history.archive.meetings.map(m=><div key={m.date+m.homeTeam+m.awayTeam} className="rounded border p-2">{m.date.slice(0,10)} · {m.homeTeam} {m.homeScore}–{m.awayScore} {m.awayTeam} {m.htHome!==null&&m.htAway!==null?"(HT "+m.htHome+"–"+m.htAway+")":""}</div>)}
        </div>}
      </> : <p className="text-xs text-muted-foreground">{history.archive.status==="unsupported"?"No mapped archive league; other research sources remain available.":"Archive temporarily unavailable."}</p>}
      <a href="https://github.com/openfootball/football.json" target="_blank" rel="noopener noreferrer" className="text-xs underline">Source: OpenFootball (CC0)</a>
    </div>}
    <LegacyComparison key={id} id={id}/>
    <div className="border-t pt-3 space-y-2">
      <h4 className="text-xs font-semibold">WinDrawWin · external research</h4>
      <p className="text-xs text-muted-foreground">Open the provider's original match preview and statistics. The fixture search may return several dates; confirm the correct fixture. External stats and tips are not imported into BetIQ's prediction model.</p>
      <div className="flex flex-wrap gap-2">{windrawwinLinks(home,away,date).map(link=><a key={link.label} href={link.url} target="_blank" rel="noopener noreferrer" className="rounded border px-2 py-1 text-xs hover:bg-muted">{link.label} ↗</a>)}</div>
    </div>
  </section>;
}
