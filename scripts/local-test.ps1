param([switch]$TestOnly)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
foreach ($cmd in @("python","ffmpeg","ffprobe")) { if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd is required on PATH" } }
if (-not (Test-Path ".venv/Scripts/python.exe")) { python -m venv .venv; if ($LASTEXITCODE) { throw "venv failed" } }
$py = (Resolve-Path ".venv/Scripts/python.exe").Path
& $py -m pip install -r clip-studio/requirements.txt
if ($LASTEXITCODE) { throw "dependency install failed" }
Set-Location clip-studio
& $py -m unittest discover -v
if ($LASTEXITCODE) { throw "tests failed" }
if (-not $TestOnly) { Write-Host "Editor http://127.0.0.1:8765/ ; Quiz http://127.0.0.1:8765/quiz/"; & $py app.py }
