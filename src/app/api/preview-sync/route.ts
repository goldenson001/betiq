import {NextRequest,NextResponse} from "next/server";
import {db} from "@/lib/db";
import {brusselsDateString} from "@/lib/time/brussels";
import {candidateToken,tokenMatches,previewSyncAllowed,PREVIEW_CRON_HASH,PREVIEW_CRON_STATE,PREVIEW_CRON_LAST,PREVIEW_CRON_EXPRESSION} from "@/lib/preview-sync-policy";
import {PREVIEW_CRON_DIAGNOSTICS,readCronDiagnostics,PREVIEW_CRON_DELIVERY,readDeliveryStatus} from "@/lib/preview-cron-diagnostics";
import {reportKey,readReport,reportForDisplay,validCalendarDate} from "@/lib/sync-coverage";
import {settlementKey,readSettlement,ELAPSED_GRACE_MS} from "@/lib/learning/settlement-policy";
import {runPreviewSync} from "@/lib/preview-sync-runner";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const unavailable = () => NextResponse.json({ok:false,error:"Not found"},{status:404});
const unauthorized = () => NextResponse.json({ok:false,error:"Unauthorized"},{status:401});

export async function GET(req: NextRequest) {
  if (!previewSyncAllowed()) return unavailable();
  const date=req.nextUrl.searchParams.get('date')??brusselsDateString();
  if(!validCalendarDate(date))return NextResponse.json({ok:false,error:'Invalid date'},{status:400});
  try {
    const [config,last,claim,report,settled,overdue,diagnostics,delivery] = await Promise.all([
      db.modelState.findUnique({where:{key:PREVIEW_CRON_STATE}}),
      db.modelState.findUnique({where:{key:PREVIEW_CRON_LAST}}),
      db.modelState.findUnique({where:{key:"previewCron:day:"+brusselsDateString()}}),
      db.modelState.findUnique({where:{key:reportKey(date)}}),
      db.modelState.findUnique({where:{key:settlementKey(date)}}),
      db.match.count({where:{matchDate:date,resultProcessed:false,kickoffUtc:{lte:new Date(Date.now()-ELAPSED_GRACE_MS)}}}),
      db.modelState.findUnique({where:{key:PREVIEW_CRON_DIAGNOSTICS}}),
      db.modelState.findUnique({where:{key:PREVIEW_CRON_DELIVERY}})
    ]);
    return NextResponse.json({ok:true,configured:config?.notes==="scheduled",scheduleUtc:PREVIEW_CRON_EXPRESSION,todayStatus:claim?.notes??"not-started",lastRun:last?.notes?JSON.parse(last.notes):null,date,coverage:reportForDisplay(readReport(report?.notes,date)),settlement:{overdue,lastAttempt:readSettlement(settled?.notes,date)},schedulerDiagnostics:readCronDiagnostics(diagnostics?.notes),deliveryProbe:readDeliveryStatus(delivery?.notes)},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return NextResponse.json({ok:false,error:"Preview status unavailable"},{status:503});
  }
}

export async function POST(req:NextRequest){
 if(!previewSyncAllowed())return unavailable();
 const token=candidateToken(req.headers.get("authorization"));
 if(!token)return unauthorized();
 try{
  const secret=await db.modelState.findUnique({where:{key:PREVIEW_CRON_HASH}});
  if(!tokenMatches(token,secret?.notes))return unauthorized();
  const result=await runPreviewSync("scheduled");
  return NextResponse.json(result.body,{status:result.status});
 }catch{return NextResponse.json({ok:false,error:"Preview synchronization failed"},{status:503});}
}
