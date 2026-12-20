<#
Start, stop and check the local Clip Studio service (127.0.0.1:8765) and the local cloud Worker (127.0.0.1:8787).
  ./scripts/clip.ps1 start [studio|worker|all] [-Open]
  ./scripts/clip.ps1 stop [studio|worker|all] [-Force]
  ./scripts/clip.ps1 restart|status|logs [studio|worker|all]
Services run hidden in the background; their output goes to .run\<name>.log (git-ignored).
If scripts are blocked: powershell -ExecutionPolicy Bypass -File scripts/clip.ps1 start
#>
param(
  [Parameter(Position = 0)][ValidateSet('start', 'stop', 'restart', 'status', 'logs')][string]$Command = 'status',
  [Parameter(Position = 1)][ValidateSet('studio', 'worker', 'all')][string]$Target = 'studio',
  [switch]$Open,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
$Repo = Split-Path $PSScriptRoot -Parent
Set-Location $Repo
$Run = Join-Path $Repo '.run'
$StudioUrl = 'http://127.0.0.1:8765'
$WorkerUrl = 'http://127.0.0.1:8787'
$OnWindows = $env:OS -eq 'Windows_NT'
New-Item -ItemType Directory -Force -Path $Run | Out-Null

function Get-Json([string]$Url) {
  try { return Invoke-RestMethod -Uri $Url -TimeoutSec 2 -UseBasicParsing } catch { return $null }
}
function Test-Up([string]$Url) { return $null -ne (Get-Json $Url) }
function Wait-Up([string]$Url, [int]$Seconds) {
  for ($i = 0; $i -lt $Seconds; $i++) { if (Test-Up $Url) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}
function Wait-Down([string]$Url, [int]$Seconds) {
  for ($i = 0; $i -lt $Seconds; $i++) { if (-not (Test-Up $Url)) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}
function Show-Json($Value) { return ($Value | ConvertTo-Json -Compress -Depth 5) }
function Read-Pid([string]$Name) {
  $file = Join-Path $Run "$Name.pid"
  if (Test-Path $file) { return [int](Get-Content $file -Raw).Trim() }
  return $null
}
function Test-Alive($ProcessId) { return $ProcessId -and (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) }
function Get-PortPid([int]$Port) {
  if ($OnWindows) {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess }
  } elseif (Get-Command lsof -ErrorAction SilentlyContinue) {
    $p = & lsof -nP "-iTCP:$Port" -sTCP:LISTEN -t 2>$null | Select-Object -First 1
    if ($p) { return [int]$p }
  }
  return $null
}
function Stop-Tree([int]$ProcessId) {
  if ($OnWindows) {
    # taskkill /T also ends the node and workerd children that npx starts.
    & taskkill.exe /PID $ProcessId /T /F 2>&1 | Out-Null
    return
  }
  $all = New-Object System.Collections.Generic.List[int]
  $queue = @($ProcessId)
  while ($queue.Count) {
    $p = $queue[0]; $queue = @($queue | Select-Object -Skip 1); $all.Add($p)
    $queue += @(& pgrep -P $p 2>$null | ForEach-Object { [int]$_ })
  }
  foreach ($p in $all) { & kill -TERM $p 2>$null }
  for ($i = 0; $i -lt 10; $i++) {
    if (-not ($all | Where-Object { Test-Alive $_ })) { return }
    Start-Sleep -Seconds 1
  }
  foreach ($p in $all) { & kill -KILL $p 2>$null }
}
function Start-Hidden([string]$File, [string[]]$Arguments, [string]$Directory, [string]$Name) {
  $options = @{
    FilePath = $File; ArgumentList = $Arguments; WorkingDirectory = $Directory; PassThru = $true
    RedirectStandardOutput = (Join-Path $Run "$Name.log"); RedirectStandardError = (Join-Path $Run "$Name.err.log")
  }
  if ($OnWindows) { $options.WindowStyle = 'Hidden' }
  $process = Start-Process @options
  Set-Content -Path (Join-Path $Run "$Name.pid") -Value $process.Id -Encoding ascii
  return $process
}
function Show-LogTail([string]$Name) {
  foreach ($suffix in @('log', 'err.log')) {
    $file = Join-Path $Run "$Name.$suffix"
    if ((Test-Path $file) -and (Get-Item $file).Length) { Write-Host "== .run/$Name.$suffix =="; Get-Content $file -Tail 30 }
  }
}
function Require([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) { throw "$Name is required on PATH" }
}

function Start-Studio {
  $health = Get-Json "$StudioUrl/health"
  if ($health) {
    Write-Host "Clip Studio is already running: $(Show-Json $health)"
  } else {
    $python = if ($OnWindows) { 'python' } else { 'python3' }
    Require $python
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { Write-Host 'FFmpeg not found: the editor renders in the browser; FFmpeg is only needed for the service renderer (old browsers, non-MP4 files).' }
    $venvPython = if ($OnWindows) { '.venv/Scripts/python.exe' } else { '.venv/bin/python' }
    if (-not (Test-Path $venvPython)) { & $python -m venv .venv; if ($LASTEXITCODE) { throw 'venv failed' } }
    $py = (Resolve-Path $venvPython).Path
    $stamp = '.venv/.requirements-stamp'
    if (-not (Test-Path $stamp) -or (Get-Item 'clip-studio/requirements.txt').LastWriteTime -gt (Get-Item -Force $stamp).LastWriteTime) {
      Write-Host 'Installing Clip Studio requirements...'
      & $py -m pip install -q -r clip-studio/requirements.txt
      if ($LASTEXITCODE) { throw 'dependency install failed' }
      Set-Content -Path $stamp -Value (Get-Date -Format o) -Encoding ascii
    }
    Write-Host 'Starting Clip Studio (log: .run/studio.log)...'
    Start-Hidden $py @('-u', 'app.py') (Join-Path $Repo 'clip-studio') 'studio' | Out-Null
    if (-not (Wait-Up "$StudioUrl/health" 60)) {
      Write-Host 'Clip Studio did not answer within 60 s.'; Show-LogTail 'studio'; exit 1
    }
    Write-Host "Clip Studio is running: $(Show-Json (Get-Json "$StudioUrl/health"))"
  }
  Write-Host "  Editor $StudioUrl/   Quiz $StudioUrl/quiz/"
  if ($Open) { Start-Process "$StudioUrl/" }
}

function Stop-Studio {
  $health = Get-Json "$StudioUrl/health"
  if (-not $health) {
    Write-Host 'Clip Studio is not running.'; Remove-Item (Join-Path $Run 'studio.pid') -ErrorAction SilentlyContinue; return
  }
  $processId = $health.pid
  if (-not $processId) { $processId = Read-Pid 'studio' }
  if (-not $processId) { $processId = Get-PortPid 8765 }
  $query = if ($Force) { '?force=1' } else { '' }
  $status = 0
  try {
    Invoke-RestMethod -Method Post -Uri "$StudioUrl/shutdown$query" -Headers @{ 'X-Clip-Studio' = 'shutdown' } -TimeoutSec 5 -UseBasicParsing | Out-Null
    $status = 200
  } catch {
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
  }
  if ($status -eq 409) {
    Write-Host 'A render or import is still running. Wait for it, or run: ./scripts/clip.ps1 stop -Force'; exit 1
  }
  if ($status -eq 200 -and (Wait-Down "$StudioUrl/health" 15)) {
    Write-Host 'Clip Studio stopped. Its temporary media session was removed.'
  } elseif (Test-Alive $processId) {
    # Services older than 0.12.0 have no /shutdown; stop the process directly.
    Write-Host "Stopping Clip Studio process $processId..."
    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
    if (-not (Wait-Down "$StudioUrl/health" 10)) { Write-Host 'Clip Studio is still answering on 8765.'; exit 1 }
    Write-Host 'Clip Studio stopped.'
  } else {
    Write-Host 'Could not stop the service on 8765 (no process id found). Close it from its window.'; exit 1
  }
  Remove-Item (Join-Path $Run 'studio.pid') -ErrorAction SilentlyContinue
}

function Start-Worker {
  $health = Get-Json "$WorkerUrl/api/health"
  if ($health) { Write-Host "Cloud Worker is already running: $(Show-Json $health)"; return }
  Require 'node'; Require 'npm'
  $cloud = Join-Path $Repo 'cloud'
  $env:WRANGLER_SEND_METRICS = 'false'
  Push-Location $cloud
  try {
    if (-not (Test-Path 'node_modules')) { & npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }
    if (-not (Test-Path '.dev.vars')) {
      Write-Host 'Creating cloud/.dev.vars with local-only secrets (STUDIO_TOKEN=dev-token).'
      Set-Content -Path '.dev.vars' -Encoding ascii -Value @('STUDIO_TOKEN=dev-token', "MEDIA_SECRET=$([guid]::NewGuid().ToString('N'))")
    }
    Write-Host 'Applying local D1 migrations...'
    $migrations = & npx wrangler d1 migrations apply DB --local 2>&1
    if ($LASTEXITCODE) { $migrations | Select-Object -Last 20 | Write-Host; throw 'migrations failed' }
    & npm run assets | Out-Null
    if ($LASTEXITCODE) { throw 'copying the player assets failed' }
  } finally { Pop-Location }
  Write-Host 'Starting the cloud Worker (log: .run/worker.log)...'
  $wranglerArgs = @('wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', '8787')
  if ($OnWindows) { Start-Hidden 'cmd.exe' (@('/c', 'npx') + $wranglerArgs) $cloud 'worker' | Out-Null }
  else { Start-Hidden 'npx' $wranglerArgs $cloud 'worker' | Out-Null }
  if (-not (Wait-Up "$WorkerUrl/api/health" 90)) {
    Write-Host 'The Worker did not answer within 90 s.'; Show-LogTail 'worker'; exit 1
  }
  Write-Host "Cloud Worker is running: $WorkerUrl/  (local token: dev-token)"
}

function Stop-Worker {
  $processId = Read-Pid 'worker'
  if (-not (Test-Alive $processId)) {
    $processId = Get-PortPid 8787
    if (-not $processId) {
      if (Test-Up "$WorkerUrl/api/health") { Write-Host 'Something answers on 8787 but no process id was found.'; exit 1 }
      Write-Host 'Cloud Worker is not running.'; Remove-Item (Join-Path $Run 'worker.pid') -ErrorAction SilentlyContinue; return
    }
  }
  Write-Host "Stopping the cloud Worker (process $processId and its children)..."
  Stop-Tree $processId
  Remove-Item (Join-Path $Run 'worker.pid') -ErrorAction SilentlyContinue
  if (-not (Wait-Down "$WorkerUrl/api/health" 10)) { Write-Host 'The Worker is still answering on 8787.'; exit 1 }
  Write-Host 'Cloud Worker stopped.'
}

function Show-Status([string]$Name) {
  if ($Name -eq 'studio') { $label = 'Clip Studio'; $url = "$StudioUrl/health" } else { $label = 'Cloud Worker'; $url = "$WorkerUrl/api/health" }
  $health = Get-Json $url
  if ($health) { Write-Host "${label}: running  $(Show-Json $health)" } else { Write-Host "${label}: stopped" }
}
function Show-Logs([string]$Name) {
  if (-not (Test-Path (Join-Path $Run "$Name.log"))) { Write-Host "No log yet for $Name (only services started by this script write one)."; return }
  Show-LogTail $Name
}

$names = if ($Target -eq 'all') { @('studio', 'worker') } else { @($Target) }
function Invoke-Each([string]$Verb) {
  foreach ($n in $names) {
    switch ("$Verb-$n") {
      'start-studio' { Start-Studio } 'start-worker' { Start-Worker }
      'stop-studio' { Stop-Studio } 'stop-worker' { Stop-Worker }
      'status-studio' { Show-Status 'studio' } 'status-worker' { Show-Status 'worker' }
      'logs-studio' { Show-Logs 'studio' } 'logs-worker' { Show-Logs 'worker' }
    }
  }
}
switch ($Command) {
  'start' { Invoke-Each 'start' }
  'stop' { Invoke-Each 'stop' }
  'restart' { Invoke-Each 'stop'; Invoke-Each 'start' }
  'status' { Invoke-Each 'status' }
  'logs' { Invoke-Each 'logs' }
}
