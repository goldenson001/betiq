/** Run from the local BetIQ installation with its server and Ollama running. */
import {db} from "../src/lib/db";
import {localModels} from "../src/lib/ai/ensemble";
import {brusselsDateString} from "../src/lib/time/brussels";
import {validDate} from "../src/lib/admin/job-policy";
async function main(){
  const date=process.argv[2]??brusselsDateString(),secret=process.env.CRON_SECRET;
  const models=localModels();
  if(!validDate(date)||!secret||secret.length<32||!models.length||process.env.ENABLE_LOCAL_ENSEMBLE!=="1"||process.env.VERCEL)throw Error("Configure local worker, models and CRON_SECRET first.");
  const matches=await db.match.findMany({where:{matchDate:date,status:"scheduled",kickoffUtc:{gt:new Date()}},select:{id:true},orderBy:{kickoffUtc:"asc"}});
  let done=0,failed=0;
  for(const match of matches)for(const model of models){
    try{
      const response=await fetch("http://127.0.0.1:3000/api/ai/ensemble",{method:"POST",redirect:"error",signal:AbortSignal.timeout(60000),headers:{"content-type":"application/json",authorization:"Bearer "+secret},body:JSON.stringify({matchId:match.id,model})});
      if(response.ok)done++;else failed++;
    }catch{failed++;}
  }
  console.log("Local review requests completed:",done,"not completed:",failed);
  if(failed){process.exitCode=1;return;}
  const snapshot=await fetch("http://127.0.0.1:3000/api/ai/ensemble/snapshot?date="+encodeURIComponent(date),{method:"POST",redirect:"error",signal:AbortSignal.timeout(60000),headers:{authorization:"Bearer "+secret}});
  console.log("Parlay freeze:",snapshot.status,await snapshot.text());
  if(!snapshot.ok)process.exitCode=1;
}
main().catch(e=>{console.error(e instanceof Error?e.message:"Worker failed");process.exitCode=1;}).finally(()=>db.$disconnect());
