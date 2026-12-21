#!/usr/bin/env bash
# Apply and seed a dedicated BetIQ v2 preview PostgreSQL database only.
set -euo pipefail

if [[ "${BETIQ_DATABASE_TARGET:-}" != "isolated-preview" ]]; then
  echo "Refusing database changes. Set BETIQ_DATABASE_TARGET=isolated-preview only for a new, dedicated preview database."
  exit 1
fi
if [[ "${DATABASE_URL:-}" != postgresql://* && "${DATABASE_URL:-}" != postgres://* ]]; then
  echo "A PostgreSQL DATABASE_URL for the isolated preview database is required."
  exit 1
fi
command -v bun >/dev/null || { echo "Install Bun and dependencies first."; exit 1; }
node scripts/select-schema.mjs
bunx --no-install prisma db push --skip-generate
bunx --no-install prisma generate
bun run scripts/seed-sources.ts
echo "Preview database setup finished. No deployment or provider requests were triggered."
echo "Run node scripts/preview-smoke.mjs https://YOUR-PREVIEW.vercel.app against the isolated deployment."
