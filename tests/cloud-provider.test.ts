import {test} from "node:test";
import assert from "node:assert/strict";
import {CLOUD_DAILY_LIMIT,CLOUD_PROVIDERS,cloudId,cloudRequestBody,cloudResponseModelMatches,configuredCloudProviders,parseCloudOutput} from "../src/lib/ai/cloud-provider-policy";
import {requestCloudReview,CloudReviewError} from "../src/lib/ai/cloud-provider-client";

const preview={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"betiq-v2",OPENROUTER_API_KEY:"test-router",GROQ_API_KEY:"test-groq"};
test("cloud providers require keys and the exact preview branch",()=>{
 assert.deepEqual(configuredCloudProviders(preview),["openrouter","groq"]);
 assert.deepEqual(configuredCloudProviders({...preview,VERCEL_ENV:"production"}),[]);
 assert.deepEqual(configuredCloudProviders({...preview,VERCEL_GIT_COMMIT_REF:"main"}),[]);
 assert.deepEqual(configuredCloudProviders({...preview,GROQ_API_KEY:""}),["openrouter"]);
 assert.equal(CLOUD_DAILY_LIMIT,6);
});
test("OpenRouter cannot select a paid model or route with nonzero pricing",()=>{
 const body=cloudRequestBody("openrouter","data");
 assert.match(body.model,/:free$/);
 assert.deepEqual(body.provider,{max_price:{prompt:0,completion:0,request:0,image:0},allow_fallbacks:false});
 assert.equal("tools" in body,false);
 assert.equal(cloudId("groq"),"groq:openai/gpt-oss-120b");
 assert.equal(cloudResponseModelMatches("openrouter","nvidia/nemotron-3.5-lightning"),true);
 assert.equal(cloudResponseModelMatches("openrouter","some/other-model"),false);
 assert.equal(cloudResponseModelMatches("groq","other-model"),false);
});
test("only bounded, structured review arrays accepted",()=>{
 assert.deepEqual(parseCloudOutput('{"reviews":[]}'),[]);
 assert.equal(parseCloudOutput("not JSON"),null);
 assert.equal(parseCloudOutput('{"picks":[]}'),null);
 assert.equal(parseCloudOutput(JSON.stringify({reviews:[1,2,3,4,5]})),null);
});
test("fixed HTTPS API endpoint, no redirects and no unexpected response model",async()=>{
 const fetcher:typeof fetch=async(input,init)=>{
  assert.equal(input,CLOUD_PROVIDERS.groq.url);
  assert.equal(init?.redirect,"error");
  assert.equal(JSON.parse(String(init?.body)).model,CLOUD_PROVIDERS.groq.model);
  return new Response(JSON.stringify({model:"unexpected",choices:[{message:{content:'{"reviews":[]}'}}]}));
 };
 await assert.rejects(requestCloudReview("groq","test","data",fetcher),(e:unknown)=>e instanceof CloudReviewError&&e.kind==="output");
});
test("valid output passes, provider failure does not retry or fall back",async()=>{
 let calls=0;
 const unavailable:typeof fetch=async()=>{calls++;return new Response("private provider error",{status:429});};
 await assert.rejects(requestCloudReview("openrouter","test","data",unavailable),(e:unknown)=>e instanceof CloudReviewError&&e.status===429&&e.message==="provider");
 assert.equal(calls,1);
 const success:typeof fetch=async()=>new Response(JSON.stringify({model:CLOUD_PROVIDERS.openrouter.model,choices:[{message:{content:'{"reviews":[{"matchId":"fixture","picks":[]}]}'}}]}));
 assert.deepEqual(await requestCloudReview("openrouter","test","data",success),[{matchId:"fixture",picks:[]}]);
});
