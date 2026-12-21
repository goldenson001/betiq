# BetIQ v2 deployment — $0, isolated preview

Do not change the main branch, existing production deployment, its environment variables, or production database. Do not promote the preview. Verify the hosting plan and permitted use before provisioning: https://vercel.com/docs/plans/hobby

## Checklist
1. Inspect the existing Vercel project's Git connection, plan, and deployments. Match goldenson001/betiq; do not create an unnecessary project or paid resource. If Git integration is active, the betiq-v2 branch may already have a preview.
2. Use a separate, empty PostgreSQL database on a verified free tier with no payment/automatic upgrade enabled. Do not copy production credentials or data. Set DATABASE_URL for the betiq-v2 preview environment only. The setup script cannot establish database identity: verify the provider dashboard first. Run locally with BETIQ_DATABASE_TARGET=isolated-preview and that separate DATABASE_URL; the script never accepts data-loss flags or runs at build time.
3. Set unique CRON_SECRET (32+ random characters) and SITE_OWNER_TOKEN for the preview; never commit secrets. Set DISABLE_SCHEDULER=true. Keep ENABLE_FREE_GEMINI, ENABLE_FREE_ODDS_API, ENABLE_FREE_FOOTBALL_DATA and ENABLE_LOCAL_ENSEMBLE at 0 until provider limits, credentials, and billing-disabled status are verified. No paid fallback.
4. Trigger or inspect the preview deployment from betiq-v2. Run `node scripts/preview-smoke.mjs https://YOUR-PREVIEW.vercel.app`. A deployment-protection page is not a successful BetIQ response. Keep protection enabled and use authorized browser access if required. The smoke script checks the application's HTTP behavior without credentials, data extraction, or authorized writes; it does not prove complete model functionality.
5. On the isolated preview only, invoke protected /api/trigger and /api/ai/daily with the bearer CRON_SECRET header after appropriate free data opt-ins. Never put the secret in a URL. Check per-match coverage, H2H and observed pricing; missing data is not a prediction.
6. Run the existing local Ollama worker from an authorized computer with the preview DB and explicitly downloaded local models. Do not expose a local worker endpoint or enable cloud models on Vercel. Once model reviews have been written, the authenticated POST /api/ai/ensemble/snapshot captures eligible upcoming combinations once per Brussels date. Do not freeze before all intended model workers have completed.
7. Verify a later result against the frozen snapshot and the actual final score. Do not backfill frozen records. If unpriced/incomplete, leave the group unavailable.

## Hobby limitations
The free plan has finite resource quotas. Vercel cron jobs operate on production deployments only and the Hobby plan schedules each job no more than once daily, with hourly precision. Consequently preview cron jobs will not run automatically: use protected manual invocations for testing. A later production switch requires explicit direction, verified provider usage, and an isolated migration/rollback plan. No plan upgrades.

- https://vercel.com/docs/plans/hobby
- https://vercel.com/docs/cron-jobs/usage-and-pricing
- https://vercel.com/docs/cron-jobs/quickstart

## Open validation
Live preview URL, DB connectivity, provider keys/quotas, actual per-model reviews, current global fixture coverage, and pre-match parity with the original project require authenticated service access. Historical archive metrics are not a substitute. WinDrawWin remains a manual reference, not a scraped source.
