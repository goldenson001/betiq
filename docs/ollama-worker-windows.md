# BetIQ 2.0 local Ollama worker (Windows)
This setup targets only the branch preview `https://betiq-v2.vercel.app/api/ai/worker`. It never connects to the original site, opens a local inbound port, or calls Ollama Cloud. It needs the **existing** BetIQ worker token and the **existing** Vercel Protection Bypass for Automation secret. The latter is a sensitive project-wide credential; keep it on this PC, not in GitHub or chat. Do not disable Deployment Protection or create a new protection exception. If the existing secret was revoked or cannot be obtained, stop and resolve access with the project owner.

1. In PowerShell, from the existing repository, update the preview branch:
   ```powershell
   cd $HOME\betiq
   git fetch origin
   git switch betiq-v2
   git pull --ff-only origin betiq-v2
   ollama list
   ```
   Stop if Git reports conflicts. Check that the configured Qwen models are present and Ollama is running. 
2. Save both existing secrets locally using Windows per-user DPAPI encryption (not Git or plaintext environment settings):
   ```powershell
   $dir = Join-Path $env:LOCALAPPDATA 'BetIQ'
   New-Item -ItemType Directory -Force $dir | Out-Null
   $worker = if ($env:BETIQ_PREVIEW_WORKER_TOKEN) { ConvertTo-SecureString $env:BETIQ_PREVIEW_WORKER_TOKEN -AsPlainText -Force } else { Read-Host 'Existing BetIQ worker token' -AsSecureString }
   $vercel = Read-Host 'Existing Vercel automation secret (not worker token)' -AsSecureString
   @{ Worker = $worker; Vercel = $vercel } | Export-Clixml -LiteralPath (Join-Path $dir 'worker-credentials.xml')
   Remove-Variable worker,vercel
   .\scripts\start-preview-ollama.cmd --check
   ```
   The Vercel secret is in the existing BetIQ project's Deployment Protection / Protection Bypass for Automation settings, subject to your account access. Do not display either credential. A successful check prints authenticated queue counts and "BetIQ connection recorded." This establishes connectivity, not an actual prediction.
3. Start the worker now, and optionally at every Windows sign-in:
   ```powershell
   $launcher = (Resolve-Path .\scripts\start-preview-ollama.cmd).Path
   $startup = [Environment]::GetFolderPath('Startup')
   $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $startup 'BetIQ Ollama Worker.lnk'))
   $shortcut.TargetPath = $launcher
   $shortcut.WorkingDirectory = (Get-Location).Path
   $shortcut.Save()
   & $launcher
   ```
   Leave the worker window running. It processes today's and tomorrow's eligible pre-kickoff tasks, then waits 60 minutes and runs again. Keep the PC awake, connected, and Ollama running (enable Ollama at sign-in if you want automatic start). Ctrl+C stops the current worker; remove the shortcut to disable future automatic starts. Avoid simultaneously starting multiple workers.
   
Verify in BetIQ > Parlays: the last-contact timestamp shows authenticated local contact. Model review counts only increase after a valid response is accepted and saved. A successful `stored` status and nonzero picks provide evidence of model output; an empty picks array is an abstention, not a prediction. A full queue is not guaranteed: missing evidence, fewer distinct matches or unavailable verified prices may prevent parlays.

The encrypted XML stays in the Windows profile; credentials are decrypted only for the local process. Delete that file and the startup shortcut when retiring the worker, and revoke the existing automation credential if it is no longer used elsewhere. Never post a secret or credential-containing logs. 
