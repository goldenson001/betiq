import {test,expect} from "bun:test";
import {workerConfigured,workerAuthorized,workerDateAllowed,workerVotes,evidenceDigest,matchIdAllowed,heartbeatModels,readWorkerHeartbeat} from "../src/lib/ai/preview-worker-policy";
import {workerEvidence} from "../src/lib/ai/preview-worker-evidence";
import {tokenDigest} from "../src/lib/preview-sync-policy";
const token="a".repeat(64),env={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"betiq-v2",BETIQ_PREVIEW_DATABASE_URL:"postgresql://u:p@preview.test/db?schema=betiq",DATABASE_URL:"postgresql://u:p@other.test/db",ENABLE_PREVIEW_OLLAMA_WORKER:"1",BETIQ_PREVIEW_WORKER_TOKEN_HASH:tokenDigest(token),ENSEMBLE_OLLAMA_MODELS:"one:3b,two:3b"};
test("worker fails closed outside dedicated preview and without opt-in",()=>{
 expect(workerConfigured(env)).toBe(true);
 for(const change of [{VERCEL_ENV:"production"},{VERCEL_GIT_COMMIT_REF:"main"},{ENABLE_PREVIEW_OLLAMA_WORKER:"0"},{BETIQ_PREVIEW_WORKER_TOKEN_HASH:""},{ENSEMBLE_OLLAMA_MODELS:"model:cloud"},{BETIQ_PREVIEW_DATABASE_URL:env.DATABASE_URL}])expect(workerConfigured({...env,...change})).toBe(false);
 expect(workerAuthorized("Bearer "+token,env)).toBe(true);
 expect(workerAuthorized("Bearer "+"b".repeat(64),env)).toBe(false);
 expect(workerAuthorized(null,env)).toBe(false);
});
test("date and input boundaries",()=>{
 const now=new Date("2026-12-21T23:30:00Z");
 expect(workerDateAllowed("2026-12-22",now)).toBe(true);
 expect(workerDateAllowed("2026-12-23",now)).toBe(true);
 expect(workerDateAllowed("2026-12-21",now)).toBe(false);
 expect(workerDateAllowed("2026-12-24",now)).toBe(false);
 expect(matchIdAllowed("match-1")).toBe(true);expect(matchIdAllowed("../secret")).toBe(false);
});
test("only exact supported choices or explicit abstention; no duplicates",()=>{
 const options={"1x2":["1","X","2"],"ou25":["over","under"]};
 expect(workerVotes([{market:"1x2",selection:"1"}],options)).toEqual([{market:"1x2",selection:"1"}]);
 expect(workerVotes([],options)).toEqual([]);
 expect(workerVotes([{market:"corners_ou",selection:"over 9.5"}],options)).toBeNull();
 expect(workerVotes([{market:"1x2",selection:"1"},{market:"1x2",selection:"1"}],options)).toBeNull();
 expect(workerVotes([{market:"1x2",selection:"1"},{market:"1x2",selection:"2"}],options)).toBeNull();
 expect(workerVotes(null,options)).toBeNull();
});
const now=new Date("2026-12-21T16:00:00Z");
const base={"1x2":"1",probabilities:{home:.5,draw:.25,away:.25},raw:{source:"espn",capturedAt:"2026-12-21T15:00:00Z",espnStatus:"pre",homeRaw:"Sample Home",awayRaw:"Sample Away",homeForm:"WDLWW",awayForm:"LDDWL"}};
const fixture={id:"m1",homeTeam:"Sample Home",awayTeam:"Sample Away",kickoffUtc:new Date("2026-12-21T20:00:00Z"),matchDate:"2026-12-21",leagueId:null,status:"scheduled",rawPredictions:[{payloadJson:JSON.stringify(base)}]};
test("worker evidence is validated, stable and limits unsupported markets",()=>{
 const a=workerEvidence(fixture,now)!;
 expect(a.options["1x2"]).toEqual(["1","X","2"]);
 expect(a.options.htft).toBeUndefined();expect(a.options.corners_ou).toBeUndefined();expect(a.options.btts).toBeUndefined();
 expect(a.evidenceHash).toBe(workerEvidence(fixture,new Date(+now+1000))!.evidenceHash);
 expect(a.evidenceHash===evidenceDigest({fake:true})).toBe(false);
 expect(workerEvidence({...fixture,status:"finished"},now)).toBeNull();
 expect(workerEvidence(fixture,fixture.kickoffUtc)).toBeNull();
 expect(workerEvidence({...fixture,homeTeam:"Other Home"},now)).toBeNull();
});
test("H2H evidence opens goal markets but never invents corners or HT/FT",()=>{
 const games=[18,17,16].map(d=>({date:"2026-12-"+d,homeTeam:"Sample Home",awayTeam:"Sample Away",homeScore:2,awayScore:1}));
 const raw={...base,raw:{...base.raw,h2h:{lastMatches:games}}};
 const a=workerEvidence({...fixture,rawPredictions:[{payloadJson:JSON.stringify(raw)}]},now)!;
 expect(a.options.btts).toEqual(["yes","no"]);expect(a.options.htft).toBeUndefined();
 expect(a.options.correct_score).toBeUndefined();
});

test("heartbeat allows configured distinct local models only",()=>{
 expect(heartbeatModels(["one:3b"],["one:3b","two:3b"])).toEqual(["one:3b"]);
 expect(heartbeatModels(["unknown"],["one:3b"])).toBeNull();
 expect(heartbeatModels(["one:3b","one:3b"],["one:3b","two:3b"])).toBeNull();
 expect(readWorkerHeartbeat({value:Date.now()-1,notes:'["one:3b"]'},["one:3b"])?.models).toEqual(["one:3b"]);
});
