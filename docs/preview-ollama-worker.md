# Zero-API-cost BetIQ 2.0 Ollama worker
This worker is separate from the legacy local server/DB-connected option. It connects only to https://betiq-v2.vercel.app/api/ai/worker and the local Ollama loopback API. No DB password, admin token, production secrets, remote inference endpoint, or third-party API key is required. The server endpoint is disabled until explicitly configured in the betiq-v2 Preview environment. The model reviews are worker-submitted, not independently attested model identities or probabilities. Electricity and local hardware are the user's responsibility.

## Windows setup (one time)
1. Use Node.js 20+ and a local Ollama install. Disable cloud features in Ollama, then restart it (https://docs.ollama.com/faq). Use `ollama list` to identify local model tags; two different locally installed models are needed for external-model consensus. Do not select cloud tags.
2. In PowerShell, generate a random 32-byte token and its SHA-256 hash:
```powershell
$env:BETIQ_PREVIEW_WORKER_TOKEN = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('node:crypto').createHash('sha256').update(process.env.BETIQ_PREVIEW_WORKER_TOKEN).digest('hex'))"
```
3. In the Vercel BetIQ project, apply **only to Preview, Git branch betiq-v2** (https://vercel.com/docs/environment-variables/manage-across-environments): ENABLE_PREVIEW_OLLAMA_WORKER=1, BETIQ_PREVIEW_WORKER_TOKEN_HASH=the printed hash, ENSEMBLE_OLLAMA_MODELS=comma-separated exact locally installed model tags. Never upload the raw token. Redeploy that preview only. Do not change production. Keep the token privately in the PowerShell session; rotating the token requires updating the hash and redeploying.
4. Clone or update the betiq-v2 branch and run from its root:
```powershell
node scripts/review-preview-ollama.mjs
```
An optional YYYY-MM-DD argument selects today or tomorrow. Cap reviews with BETIQ_WORKER_MAX_REVIEWS (default 60, max 200). Run again if remaining tasks exist; completed reviews are never overwritten. Only today's completed queue can freeze eligible model groups, using existing verified pre-match odds. No automatic PC access or scheduling is configured.

## Evidence and safety
Only matching captured pre-kickoff ESPN form, validated historical H2H and verified total-price pairs are submitted as prompt evidence. Result/goal markets without supporting evidence are withheld; HT/FT, corners and cards are unavailable to this worker until captured evidence supports them. Requests are authenticated, bounded, and accept only allowlisted installed model IDs, exact eligible market selections and the current evidence hash. The server timestamps receipt and refuses results after kickoff, and existing records are immutable. Frozen worker groups have their own snapshot key, separate from statistical groups. The server does not call Ollama or a paid AI provider; only the local PC runs inference. A complete authenticated end-to-end live test needs local models and the preview-scoped token configuration.
