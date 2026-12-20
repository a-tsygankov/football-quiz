param([switch]$TestOnly)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
if (-not (Get-Command python -ErrorAction SilentlyContinue)) { throw "python is required on PATH" }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { Write-Host "FFmpeg not found: the editor renders in the browser; FFmpeg is only needed for the service renderer (old browsers, non-MP4 files)." }
if (-not (Test-Path ".venv/Scripts/python.exe")) { python -m venv .venv; if ($LASTEXITCODE) { throw "venv failed" } }
$py = (Resolve-Path ".venv/Scripts/python.exe").Path
& $py -m pip install -r clip-studio/requirements.txt
if ($LASTEXITCODE) { throw "dependency install failed" }
Set-Location clip-studio
& $py -m unittest discover -v
if ($LASTEXITCODE) { throw "tests failed" }
if (-not $TestOnly) { Write-Host "Editor http://127.0.0.1:8765/ ; Quiz http://127.0.0.1:8765/quiz/"; & $py app.py }
