@echo off
setlocal
cd /d "%~dp0.."
set "BETIQ_START_MODE=--watch"
if /i "%~1"=="--check" set "BETIQ_START_MODE=--check"
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $file=Join-Path $env:LOCALAPPDATA 'BetIQ\worker-credentials.xml'; if (-not (Test-Path -LiteralPath $file)) { throw 'Run the one-time Windows credential setup first.' }; $c=Import-Clixml -LiteralPath $file; $env:BETIQ_PREVIEW_WORKER_TOKEN=[System.Net.NetworkCredential]::new('', $c.Worker).Password; $env:VERCEL_AUTOMATION_BYPASS_SECRET=[System.Net.NetworkCredential]::new('', $c.Vercel).Password; & node.exe scripts/review-preview-ollama.mjs $env:BETIQ_START_MODE; exit $LASTEXITCODE"
exit /b %errorlevel%
