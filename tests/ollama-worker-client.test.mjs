import test from "node:test";
import assert from "node:assert/strict";
import {createWorkerClient,brusselsDay,localModelNames,validatePicks,picksSchema,PREVIEW,LOCAL} from "../scripts/ollama-worker-client.mjs";
const token="a".repeat(64),bypass="example-secret";
const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{"content-type":"application/json"}});
test("authentication stays on fixed preview and never goes to Ollama; redirects manual",async()=>{
 const calls=[];const api=createWorkerClient({token,bypass,fetcher:async(url,opts)=>{calls.push([url,opts]);return json({ok:true});}});
 await api.queue("2026-12-22");await api.submit("2026-12-22",{action:"heartbeat",models:[]});await api.tags();await api.chat({},30000);
 for(const [url,opts] of calls.slice(0,2)){assert.ok(url.startsWith(PREVIEW));assert.equal(opts.headers.authorization,"Bearer "+token);assert.equal(opts.headers["x-vercel-protection-bypass"],bypass);assert.equal(opts.redirect,"manual");}
 for(const [url,opts] of calls.slice(2)){assert.ok(url.startsWith(LOCAL));assert.equal(opts.headers?.authorization,undefined);assert.equal(opts.headers?.["x-vercel-protection-bypass"],undefined);}
});
test("distinguish Vercel redirect and BetIQ authentication errors without leaking credentials",async()=>{
 const redirect=createWorkerClient({token,bypass,fetcher:async()=>new Response("",{status:302,headers:{location:"https://vercel.com/login"}})});
 await assert.rejects(redirect.queue("2026-12-22"),/Vercel login redirect/);
 const auth=createWorkerClient({token,bypass,fetcher:async()=>json({error:"Unauthorized"},401)});
 await assert.rejects(auth.queue("2026-12-22"),/BetIQ worker token rejected/);
 assert.throws(()=>createWorkerClient({token,bypass:""}),/automation secret/);
});
test("strict structured outputs, local model allowlist and Brussels dates",()=>{
 const opts={"1x2":["1","X","2"],"btts":["yes","no"]};
 assert.deepEqual(validatePicks({picks:[{market:"1x2",selection:"1"}]},opts),[{market:"1x2",selection:"1"}]);
 assert.throws(()=>validatePicks({picks:[{market:"1x2",selection:"yes"}]},opts),/Invalid/);
 assert.throws(()=>validatePicks({picks:[{market:"1x2",selection:"1"},{market:"1x2",selection:"2"}]},opts),/Invalid/);
 assert.equal(picksSchema(opts).properties.picks.maxItems,2);
 assert.deepEqual([...localModelNames({models:[{name:"qwen2.5:14b",size:9},{name:"model:cloud",size:9},{name:"remote",size:9,remote_host:"remote"}]})],["qwen2.5:14b"]);
 assert.equal(brusselsDay(new Date("2026-12-31T23:30:00Z")),"2027-01-01");
 assert.equal(brusselsDay(new Date("2026-12-31T23:30:00Z"),1),"2027-01-02");
});
