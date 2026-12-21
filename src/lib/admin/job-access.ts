import type { NextRequest } from "next/server";
import { requireOwner } from "./auth";
import { sameOriginPost, validCronBearer } from "./job-policy";

/** Vercel Cron uses GET with Authorization: Bearer CRON_SECRET.
 * Browser mutations require an authenticated owner and same-origin POST.
 */
export async function requireJobAccess(req: NextRequest): Promise<Response | null> {
  if (validCronBearer(req.headers.get("authorization"), process.env.CRON_SECRET)) return null;
  if (sameOriginPost(req.method, req.headers.get("origin"), req.url)) {
    const owner = await requireOwner(req);
    if (owner.ok) return null;
  }
  return Response.json({ ok: false, error: "Unauthorized operation" }, { status: 401 });
}

/** Only send the cron credential to a deployment URL supplied by trusted server configuration. */
export async function dispatchDailyAnalysis(date: string, chain = 0): Promise<void> {
  const secret = process.env.CRON_SECRET;
  const host = process.env.VERCEL_URL;
  if (!secret || secret.length < 32 || !host || !/^[a-zA-Z0-9.-]+$/.test(host)) return;
  const url = new URL("https://" + host + "/api/ai/daily");
  url.searchParams.set("date", date);
  url.searchParams.set("chain", String(chain));
  const result = await fetch(url, { headers: { authorization: "Bearer " + secret }, cache: "no-store", redirect: "error" });
  if (!result.ok) throw new Error("AI dispatch failed: " + result.status);
}
