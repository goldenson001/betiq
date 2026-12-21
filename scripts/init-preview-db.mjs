// Opt-in schema initialization for the isolated preview only.
// Never run against the inherited DATABASE_URL.
import { spawnSync } from "node:child_process";
import { isIsolatedPreview, previewDatabaseUrl } from "./preview-database.mjs";

if (isIsolatedPreview() && process.env.BETIQ_PREVIEW_INIT_SCHEMA === "1") {
  const url = previewDatabaseUrl();
  if (!url) {
    console.error("[preview-db] Dedicated PostgreSQL URL missing or matches production; refusing initialization.");
    process.exit(1);
  }
  const result = spawnSync("npx", ["--no-install", "prisma", "db", "push", "--skip-generate"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit"
  });
  if (result.status !== 0) process.exit(1);
}
