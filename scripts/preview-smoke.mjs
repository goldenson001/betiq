// Read-only checks on a manually verified BetIQ v2 preview URL.
const supplied=process.argv[2];
if(!supplied)throw Error("Usage: node scripts/preview-smoke.mjs https://YOUR-PREVIEW.vercel.app");
const url=new URL(supplied);
if(url.protocol!=="https:"||!url.hostname.endsWith(".vercel.app")||url.username||url.password||url.search||url.hash||url.pathname!=="/")throw Error("Supply only a verified HTTPS Vercel preview origin");
const checks=[
  {path:"/",status:200,json:false},
  {path:"/api/daily-parlays?date=invalid",status:400,json:true},
  {path:"/api/trigger?phase=all",status:401,json:true},
  {path:"/api/ai/daily",status:401,json:true},
  {path:"/api/ai/ensemble/snapshot",method:"POST",status:401,json:true}
];
let failures=0;
for(const check of checks){
  try{
    const response=await fetch(new URL(check.path,url),{method:check.method??"GET",redirect:"manual",signal:AbortSignal.timeout(20000)});
    const isJson=response.headers.get("content-type")?.includes("application/json")??false;
    const pass=response.status===check.status&&(!check.json||isJson);
    console.log((pass?"PASS":"FAIL")+" "+check.path+" — "+response.status+" (expected "+check.status+")");
    if(!pass)failures++;
  }catch{console.log("FAIL "+check.path+" — network error");failures++;}
}
if(failures){console.error("Preview not verified. Deployment protection may require authorized browser access; do not disable it merely to run this script.");process.exitCode=1;}
