import { describe, expect, test } from "bun:test";
import { sameOriginPost, validCronBearer, validDate } from "../src/lib/admin/job-policy";
describe("job access policy", () => {
  const secret = "a".repeat(32);
  test("requires a configured, strong cron secret and exact bearer", () => {
    expect(validCronBearer("Bearer " + secret, secret)).toBe(true);
    expect(validCronBearer("Bearer " + secret, undefined)).toBe(false);
    expect(validCronBearer("Bearer short", "short")).toBe(false);
    expect(validCronBearer(null, secret)).toBe(false);
    expect(validCronBearer("Bearer " + "b".repeat(32), secret)).toBe(false);
    expect(validCronBearer("Bearer " + secret + "x", secret)).toBe(false);
  });
  test("owner mutations require same-origin POST", () => {
    expect(sameOriginPost("POST", "https://betiq.example", "https://betiq.example/api/trigger")).toBe(true);
    expect(sameOriginPost("GET", "https://betiq.example", "https://betiq.example/api/trigger")).toBe(false);
    expect(sameOriginPost("POST", "https://other.example", "https://betiq.example/api/trigger")).toBe(false);
    expect(sameOriginPost("POST", null, "https://betiq.example/api/trigger")).toBe(false);
  });
  test("only calendar dates are accepted", () => {
    expect(validDate("2028-02-29")).toBe(true);
    expect(validDate("2026-02-29")).toBe(false);
    expect(validDate("2026-13-01")).toBe(false);
    expect(validDate("not-a-date")).toBe(false);
  });
});
