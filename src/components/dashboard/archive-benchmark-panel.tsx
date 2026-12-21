"use client";
import {useState} from "react";
import report from "@/lib/learning/archive-benchmark-report.json";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";
import {BarChart,Bar,CartesianGrid,ResponsiveContainer,XAxis,YAxis,Tooltip,Legend} from "recharts";
type Score={n:number;accuracy:number|null;brier:number|null;logLoss:number|null};
type Metrics=Record<string,{model:Score;baseline:Score}>;
const labels:Record<string,string>={"1x2":"1X2",dnb:"DNB (no draws)",ou15:"O/U 1.5",ou25:"O/U 2.5",ou35:"O/U 3.5",btts:"BTTS",win_btts_outcome:"Win + BTTS (3 outcomes)",bet_builder:"BTTS + O2.5 (yes/no)",correct_score_bucket:"Score (0–6 or other)",htft:"HT/FT"};
const pct=(n:number|null)=>n===null?"N/A":(n*100).toFixed(1)+"%";
const decimal=(n:number|null)=>n===null?"N/A":n.toFixed(4);
export function ArchiveBenchmarkPanel(){
  const [league,setLeague]=useState("all");
  const selected=report.leagues.find(l=>l.code===league);
  const metrics=(selected?.metrics??report.metrics) as Metrics;
  const rows=Object.entries(metrics).map(([market,v])=>({market, label:labels[market]??market,...v}));
  const chart=rows.map(r=>({name:r.label,model:r.model.accuracy===null?null:100*r.model.accuracy,baseline:r.baseline.accuracy===null?null:100*r.baseline.accuracy}));
  return <Card>
    <CardHeader><CardTitle className="text-base">Historical statistical benchmark</CardTitle><p className="text-xs text-muted-foreground">2024/25 · prior dates only · venue goal model vs historical league frequencies. This is a fixed experiment, not the live engine, Gemini or actual parlay performance.</p></CardHeader>
    <CardContent className="space-y-4">
      <div className="flex flex-wrap gap-3 items-center justify-between"><div><div className="text-2xl font-bold tabular-nums">{(selected?.tested??report.tested).toLocaleString()}</div><div className="text-xs text-muted-foreground">Evaluated fixtures</div></div><label className="text-xs">Competition <select className="ml-2 bg-background border rounded px-2 py-1" value={league} onChange={e=>setLeague(e.target.value)}><option value="all">All nine leagues</option>{report.leagues.map(l=><option key={l.code} value={l.code}>{String(l.name)}</option>)}</select></label></div>
      <div className="h-72"><ResponsiveContainer width="100%" height="100%"><BarChart data={chart} layout="vertical" margin={{left:10,right:10}}><CartesianGrid strokeDasharray="3 3" horizontal={false}/><XAxis type="number" domain={[0,100]} tickFormatter={v=>v+"%"}/><YAxis type="category" dataKey="name" width={115} tick={{fontSize:10}}/><Tooltip formatter={v=>typeof v==="number"?v.toFixed(1)+"%":"N/A"}/><Legend/><Bar dataKey="model" name="Venue model" fill="#0d9488"/><Bar dataKey="baseline" name="League baseline" fill="#64748b"/></BarChart></ResponsiveContainer></div>
      <div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead><tr className="border-b"><th className="p-2">Market</th><th className="p-2">N</th><th className="p-2">Model accuracy</th><th className="p-2">Baseline accuracy</th><th className="p-2">Model Brier</th><th className="p-2">Baseline Brier</th></tr></thead><tbody>{rows.map(r=><tr key={r.market} className="border-b"><th className="p-2 font-medium">{r.label}</th><td className="p-2">{r.model.n}</td><td className="p-2">{pct(r.model.accuracy)}</td><td className="p-2">{pct(r.baseline.accuracy)}</td><td className="p-2">{decimal(r.model.brier)}</td><td className="p-2">{decimal(r.baseline.brier)}</td></tr>)}</tbody></table></div>
      <p className="text-xs text-muted-foreground">Brier = half the sum of squared probability errors (lower is better). Win + BTTS includes neither-side-win-with-BTTS as a third outcome; correct score groups scores outside 0–6 as other. No odds or ROI measured. Missing half-time data and draw-no-bet pushes are excluded.</p>
      <a className="text-xs underline" href={"https://github.com/"+report.source.repository+"/tree/"+report.source.commit+"/"+report.source.season} target="_blank" rel="noopener noreferrer">OpenFootball source snapshot (CC0)</a>
    </CardContent>
  </Card>;
}
