// Explicitly opt in via the preview-specific schema initialization flag.
import { spawnSync } from "node:child_process";
import { previewDatabaseUrl } from "./preview-database.mjs";

if (process.env.VERCEL_ENV === "preview" &&
    process.env.VERCEL_GIT_COMMIT_REF === "betiq-v2" &&
    process.env.BETIQ_PREVIEW_INIT_SCHEMA === "1") {
  const dedicated = previewDatabaseUrl();
  if (!dedicated || new URL(dedicated).searchParams.get("schema") !== "betiq") {
    console.error("[preview-seed] No isolated BetIQ schema; refusing to run.");
    process.exit(1);
  }
  const result = spawnSync("bun", ["run", "scripts/seed-preview.ts"], {
    env: { ...process.env, ENABLE_FREE_ODDS_API: "0", ENABLE_FREE_FOOTBALL_DATA: "0", ENABLE_FREE_GEMINI: "0", ENABLE_LOCAL_ENSEMBLE: "0" },
    stdio: "inherit",
    timeout: 300000,
  });
  // Keep the already initialized database and dashboard available if the
  // upstream free fixture feeds time out. Do not silently invent fixtures.
  if (result.status !== 0) console.warn("[preview-seed] Seed incomplete; dashboard remains available.");
}
