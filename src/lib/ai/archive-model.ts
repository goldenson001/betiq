import type {Vote} from "./ensemble";

export const ARCHIVE_MODEL = "stats:archive";
type Sample = {n:number;wins:number;draws:number;losses:number;btts:number;over25:number};
export type ArchiveEvidence = {home:Sample;away:Sample;h2h:Sample;extra:{n:number;over15:number;over35:number}};
const count=(x:number,n:number)=>Number.isInteger(x)&&x>=0&&x<=n;
function valid(s:Sample,min:number){return Number.isInteger(s.n)&&s.n>=min&&[s.wins,s.draws,s.losses,s.btts,s.over25].every(x=>count(x,s.n))&&s.wins+s.draws+s.losses===s.n;}
const rate=(x:number,n:number,k=2)=>(x+1)/(n+k);
function binary(market:string,p:number,yes:string,no:string):Vote[]{
 return p>=0.60?[{market,selection:yes}]:p<=0.40?[{market,selection:no}]:[];
}
/** Historical frequency signals only: neither calibrated probabilities nor independent evidence. */
export function archiveVotes({home:h,away:a,h2h:m,extra:e}:ArchiveEvidence):Vote[]{
 if(!valid(h,8)||!valid(a,8))return [];
 const useH2H=valid(m,3), w=useH2H?0.2:0;
 const blend=(x:number,y:number,z:number,k=2)=>(1-w)*(rate(x,h.n,k)+rate(y,a.n,k))/2+(useH2H?w*rate(z,m.n,k):0);
 const ranked=[{selection:"1",p:blend(h.wins,a.losses,m.wins,3)},{selection:"X",p:blend(h.draws,a.draws,m.draws,3)},{selection:"2",p:blend(h.losses,a.wins,m.losses,3)}].sort((a,b)=>b.p-a.p);
 const picks:Vote[]=ranked[0].p-ranked[1].p>=0.08?[{market:"1x2",selection:ranked[0].selection}]:[];
 picks.push(...binary("btts",blend(h.btts,a.btts,m.btts),"yes","no"),...binary("ou25",blend(h.over25,a.over25,m.over25),"over","under"));
 if(valid(m,5)&&e.n===m.n&&count(e.over15,e.n)&&count(e.over35,e.n)&&e.over35<=m.over25&&m.over25<=e.over15){
  picks.push(...binary("ou15",rate(e.over15,e.n),"over","under"),...binary("ou35",rate(e.over35,e.n),"over","under"));
 }
 return picks;
}
