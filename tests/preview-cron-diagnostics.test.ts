import {test,expect} from "bun:test";
import {shouldBuildCatchup,readCronDiagnostics,classifyDelivery,readDeliveryStatus} from "../src/lib/preview-cron-diagnostics";
test("catch-up waits after scheduled time and never starts tomorrow early",()=>{
 expect(shouldBuildCatchup(new Date("2026-12-22T03:20:00Z"),null)).toBe(false);
 expect(shouldBuildCatchup(new Date("2026-12-22T03:31:00Z"),null)).toBe(true);
 expect(shouldBuildCatchup(new Date("2026-12-22T23:10:00Z"),null)).toBe(false);
});
test("completed and active claims are not repeated; stale retry only after second slot",()=>{
 const now=new Date("2026-12-22T13:00Z");
 expect(shouldBuildCatchup(now,{notes:"completed",value:1})).toBe(false);
 expect(shouldBuildCatchup(now,{notes:"running",value:+now-1000})).toBe(false);
 expect(shouldBuildCatchup(now,{notes:"failed-retry",value:1})).toBe(false);
 expect(shouldBuildCatchup(new Date("2026-12-22T05:00Z"),{notes:"failed",value:1})).toBe(false);
 expect(shouldBuildCatchup(now,{notes:"failed",value:+now-1000000})).toBe(true);
});
test("diagnostics return only safe metadata",()=>{
 const data={at:"2026-12-22T04:00Z",jobActive:true,history:"recorded",lastRunAt:"2026-12-22T03:15Z",lastRunStatus:"succeeded",command:"secret",error:"secret"};
 expect(readCronDiagnostics(JSON.stringify(data))).toEqual({at:data.at,jobActive:true,history:"recorded",lastRunAt:data.lastRunAt,lastRunStatus:"succeeded"});
 expect(readCronDiagnostics("not-json")).toBeNull();
});

test("probe distinguishes delivery, HTTP rejection, timeout and missing response",()=>{
 expect(classifyDelivery({status_code:200,timed_out:false,transport_error:false,acknowledged:true})).toBe("received");
 expect(classifyDelivery({status_code:401,timed_out:false,transport_error:false})).toBe("http-error");
 expect(classifyDelivery({status_code:null,timed_out:true,transport_error:true,acknowledged:false})).toBe("timeout");
 expect(classifyDelivery({status_code:null,timed_out:false,transport_error:true,acknowledged:false})).toBe("network-error");
 expect(classifyDelivery({status_code:200,timed_out:false,transport_error:false,acknowledged:false})).toBe("unconfirmed");
 expect(classifyDelivery(null)).toBe("pending");
 expect(readDeliveryStatus(JSON.stringify({at:"2026-12-22T13:00Z",status:"received",httpStatus:200,body:"private"}))).toEqual({at:"2026-12-22T13:00Z",status:"received",httpStatus:200});
});
