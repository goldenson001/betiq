# BetIQ 2.0 — zero-cost data policy

This branch preserves the existing production code on main. No provider account, paid API plan, production deployment, or database migration is created by this change.

## Defaults
- ESPN, openfootball and OpenLigaDB: enabled without credentials. Coverage/availability is best effort, not a guarantee of all leagues.
- football-data.org and The Odds API: disabled unless the matching ENABLE_FREE_* variable is exactly 1 and a key is present. Verify a no-billing account and provider quota first. Leave disabled if uncertain.
- Gemini: disabled unless ENABLE_FREE_GEMINI=1, a key and an explicit GEMINI_MODEL are present. No search grounding and no fallback across models. Confirm billing is disabled before enabling. Multi-AI is not implemented yet.
- Vercel: keep the current daily schedule; free hosting is subject to platform limits and eligibility. Do not enable automatic paid upgrades.

## Data integrity
A new raw prediction requires a valid kickoff after collection, a supported forecast source, an actual pick, and a pre-match provider status where exposed. Fixture-only data and final scores are not forecasts. Incomplete bookmaker markets are omitted, and the ESPN totals market must be exactly 2.5. Newly collected bookmaker prices have a provenance flag and collection timestamp in the raw payload; legacy raw prices do not enter new best-book enrichment.

## Known limitations
Old records remain intact. Existing Match odds snapshots, derived best-book snapshots, historical evaluations and downstream synthetic/fair odds require a separate audit. Source permissions, provider quotas and live coverage must be verified before deployment. No guarantee of accuracy or complete global odds coverage.
