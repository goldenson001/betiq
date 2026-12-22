import {NextRequest,NextResponse} from "next/server";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {brusselsDateString} from "@/lib/time/brussels";
import {validCalendarDate} from "@/lib/sync-coverage";
import {readPredictionLedger} from "@/lib/learning/prediction-ledger-store";
export const dynamic="force-dynamic";
export async function GET(req:NextRequest){
 const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
 if(!previewSyncAllowed())return json({error:"Not found"},404);
 const day=req.nextUrl.searchParams.get("date")??brusselsDateString();
 if(!validCalendarDate(day))return json({error:"Invalid date"},400);
 try{return json({ok:true,...await readPredictionLedger(day)});}catch{return json({error:"Ledger unavailable"},503);}
}
