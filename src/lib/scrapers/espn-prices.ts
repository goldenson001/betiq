/** ESPN feeds can encode draws as either American odds or a nested moneyLine. */
export function americanToDecimal(input: unknown): number | null {
  const value = typeof input === "object" && input !== null && !Array.isArray(input)
    ? (input as { moneyLine?: unknown }).moneyLine : input;
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) < 100) return null;
  return value > 0 ? 1 + value / 100 : 1 + 100 / Math.abs(value);
}
