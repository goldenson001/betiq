import { timingSafeEqual } from "node:crypto";

export function validCronBearer(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 32 || !header) return false;
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(header);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function sameOriginPost(method: string, origin: string | null, requestUrl: string): boolean {
  return method === "POST" && origin !== null && origin === new URL(requestUrl).origin;
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
