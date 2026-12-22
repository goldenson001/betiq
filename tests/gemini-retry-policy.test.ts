import test from "node:test";
import assert from "node:assert/strict";
import {geminiAttemptAllowed,dailyGeminiBudgetKey,GEMINI_RETRY_INTERVAL_MS} from "../src/lib/ai/gemini-retry-policy";
const now=Date.parse("2026-12-22T18:00:00Z");
test("budget and cooldown are independent and fail closed",()=>{
 assert.equal(geminiAttemptAllowed(now,0,null),true);
 assert.equal(geminiAttemptAllowed(now,3,null),true);
 assert.equal(geminiAttemptAllowed(now,4,null),false);
 assert.equal(geminiAttemptAllowed(now,3,now-GEMINI_RETRY_INTERVAL_MS+1),false);
 assert.equal(geminiAttemptAllowed(now,3,now-GEMINI_RETRY_INTERVAL_MS),true);
 assert.equal(geminiAttemptAllowed(now,3,now+1),false);
 assert.equal(geminiAttemptAllowed(now,NaN,null),false);
 assert.equal(geminiAttemptAllowed(now,-1,null),false);
});
test("daily reservations roll over only at UTC date boundary",()=>{
 assert.equal(dailyGeminiBudgetKey(new Date("2026-12-22T23:59:59Z")),"previewProviderBudget:v1:gemini:2026-12-22");
 assert.equal(dailyGeminiBudgetKey(new Date("2026-12-23T00:00:00Z")),"previewProviderBudget:v1:gemini:2026-12-23");
});
