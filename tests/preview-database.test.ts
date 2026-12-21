import { test, expect } from "bun:test";
import { runtimeDatabaseUrl, previewDatabaseUrl, isIsolatedPreview } from "../scripts/preview-database.mjs";

const shared = "postgresql://owner:secret@prod.example/betiq";
const dedicated = "postgresql://preview:secret@preview.example/betiq";
test("normal environments retain DATABASE_URL", () => {
  expect(runtimeDatabaseUrl({ DATABASE_URL: "file:./ci.db" })).toBe("file:./ci.db");
  expect(runtimeDatabaseUrl({ VERCEL_ENV: "production", DATABASE_URL: shared })).toBe(shared);
});
test("preview refuses inherited or invalid credentials", () => {
  expect(runtimeDatabaseUrl({ VERCEL_ENV: "preview", DATABASE_URL: shared })).toBeUndefined();
  expect(previewDatabaseUrl({ DATABASE_URL: shared, BETIQ_PREVIEW_DATABASE_URL: shared })).toBeUndefined();
  expect(previewDatabaseUrl({ DATABASE_URL: shared, BETIQ_PREVIEW_DATABASE_URL: "file:./bad.db" })).toBeUndefined();
});
test("rejects alternate credentials or pooled endpoints of same database", () => {
  expect(previewDatabaseUrl({ DATABASE_URL: shared, BETIQ_PREVIEW_DATABASE_URL: "postgresql://another:password@prod.example/betiq" })).toBeUndefined();
  expect(previewDatabaseUrl({ DATABASE_URL: shared, BETIQ_PREVIEW_DATABASE_URL: "postgresql://another:password@prod-pooler.example/betiq" })).toBeUndefined();
});
test("dedicated preview credentials work and v2 cannot accidentally use production", () => {
  expect(runtimeDatabaseUrl({ VERCEL_ENV: "preview", DATABASE_URL: shared, BETIQ_PREVIEW_DATABASE_URL: dedicated })).toBe(dedicated);
  expect(isIsolatedPreview({ VERCEL: "1", VERCEL_GIT_COMMIT_REF: "betiq-v2" })).toBe(true);
  expect(runtimeDatabaseUrl({ VERCEL: "1", VERCEL_GIT_COMMIT_REF: "betiq-v2", DATABASE_URL: shared })).toBeUndefined();
});
