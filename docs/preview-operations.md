# BetIQ 2.0 preview operations
The independent preview is https://betiq-v2.vercel.app/, branch `betiq-v2`. Do not merge this branch or redirect the old address without the owner's explicit instruction.
- Free, dedicated Supabase schema `betiq`; database initialization refuses inherited production URLs.
- ESPN plus OpenFootball and OpenLigaDB. Coverage varies and is not guaranteed global completeness.
- Daily Supabase pg_cron scheduling: 03:15 UTC and conditional 06:15 UTC retry. A scheduled marker is not evidence that a delivery ran; check `/api/preview-sync` for lastRun, coverage, settlement and schedulerDiagnostics.
- A preview deployment after 03:30 UTC can recover a missed claim with the same bounded pipeline. This is a deployment fallback, not an independent recurring scheduler. No new credential is created by catch-up.
- Only saved pre-kickoff votes and frozen groups are shown in the recorded audit. Provider scores must match fixture identity; unverified outcomes remain ungraded.
- Market/form/H2H statistical models are built-in. Gemini requires an explicitly enabled free-tier key. The optional local Ollama worker requires the user's machine and scoped setup in [preview-ollama-worker.md](preview-ollama-worker.md); never disclose credential values. No autonomous external LLM execution is configured without these prerequisites.
- WindDrawWin remains a reference link until authorized data access exists; no anti-bot bypass.
- Original prediction-engine parity is tested on controlled identical inputs, not evidence that the old live database's inputs or calibration match the preview.

- After a completed day, an authenticated build probe checks `pg_net` delivery on the same endpoint, without repeating ingestion. Status and HTTP code only are exposed as `deliveryProbe`. A matching application acknowledgement with a 2xx proves HTTP delivery, not that tomorrow's cron runs. The scheduled HTTP timeout is 290 seconds, below the 300-second function cap.
