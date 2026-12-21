/** Flat JSON envelopes retain compatibility with existing market key readers. */
export function observedEnvelope(json: string | null | undefined): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.__observedOddsV2 === true ? parsed : null;
  } catch { return null; }
}
export function isObservedPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 1;
}
