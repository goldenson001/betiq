# BetIQ 2.0 — Phase 1
Scope: free data providers, global coverage where data is available, Vercel, multi-provider AI in later phases.

## Deployment checklist (staging only)
- Keep main and the production database unchanged. Configure a separate preview PostgreSQL database.
- Provision the schema separately from the Vercel build, after reviewing the schema diff and backing up any existing data. The build does not alter the database.
- Set CRON_SECRET to a random secret of at least 32 characters in the Vercel environment, and configure a strong SITE_OWNER_TOKEN / cookie signing secret. Never commit secret values.
- Scheduled GET jobs require the Vercel bearer. Owner browser mutations use same-origin POST. Public score reads return stored results; owner refreshes fetch live results.
- Destructive force-rebuild is disabled. Existing owner unlock URL remains temporarily supported; rotate credentials and replace URL-token login with a secure POST login in a subsequent security pass. Owner cookies now expire after 30 days.
- AI chained calls use the trusted VERCEL_URL; deployment protection may require separate configuration. Scheduled cron calls remain available if chaining fails.
- Verify setup with the GitHub Actions workflow and staging smoke test; do not merge until green.

## Remaining work
- Verify authorization for all indirect lazy model writes, rate limiting, owner login, diagnostics and data privacy.
- Introduce durable concurrency locks and retries for multi-instance jobs; Vercel UTC cron offsets still require a timezone-aware scheduling solution.
- Add a non-destructive migration history, PostgreSQL integration tests, and endpoint-level authorization integration tests.
- Remove synthetic prices from model performance, fix settlement rules and historical leakage, and implement multi-provider AI only after Phase 1 validation.
- Free API availability, actual league coverage and AI quota are not guaranteed. No paid services are provisioned by this branch.
