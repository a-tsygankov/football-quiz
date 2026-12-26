<#
.SYNOPSIS
  Sets the Football Quiz cloud secrets from scripts\cloud-secrets.local.env (Windows).

.DESCRIPTION
  1. GitHub Actions secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (deploys the Worker).
  2. Worker secrets STUDIO_TOKEN and MEDIA_SECRET (random, made once and kept in the file).
  3. quiz-packs\cloud.local.json, so Clip Studio can publish.

  The first run copies scripts\cloud-secrets.example.env to scripts\cloud-secrets.local.env
  and stops: fill that file in (it says where to find each value) and run again.
  The Worker secrets need the Worker to exist. If it isn't deployed yet, the script starts
  the "Deploy cloud" workflow and asks you to run it again when that finishes.

  Needs the GitHub CLI `gh`, signed in (winget install GitHub.cli, then gh auth login).

.PARAMETER Repo
  GitHub repository. Default: a-tsygankov/football-quiz.

.PARAMETER NoDeploy
  Don't start the Deploy cloud workflow when the Worker is missing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\set-cloud-secrets.ps1
#>
[CmdletBinding()]
param(
  [string]$Repo = 'a-tsygankov/football-quiz',
  [switch]$NoDeploy
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$Root     = Split-Path -Parent $PSScriptRoot
$Template = Join-Path $PSScriptRoot 'cloud-secrets.example.env'
$File     = Join-Path $PSScriptRoot 'cloud-secrets.local.env'
$Worker   = 'football-quiz'
$Api      = if ($env:CF_API_BASE) { $env:CF_API_BASE } else { 'https://api.cloudflare.com/client/v4' }  # CF_API_BASE: tests only

function Fail([string]$Message) { Write-Host "Error: $Message" -ForegroundColor Red; exit 1 }

if (-not (Test-Path $File)) {
  Copy-Item $Template $File
  Write-Host "Created $File"
  Write-Host 'Fill in CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN there (the file says where to find them), then run this script again.'
  exit 0
}

function Get-Value([string]$Name) {
  $value = ''
  foreach ($line in Get-Content -LiteralPath $File) {
    if ($line -match "^\s*$Name\s*=\s*(.*?)\s*$") { $value = $Matches[1] }
  }
  return $value
}
function Set-Value([string]$Name, [string]$Value) {
  $lines = @(Get-Content -LiteralPath $File)
  $found = $false
  $out = foreach ($line in $lines) {
    if ($line -match "^\s*$Name\s*=") { $found = $true; "$Name=$Value" } else { $line }
  }
  if (-not $found) { $out = @($out) + "$Name=$Value" }
  Set-Content -LiteralPath $File -Value $out -Encoding ASCII
}
function New-Secret {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes); $rng.Dispose()
  return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

$Account = Get-Value 'CLOUDFLARE_ACCOUNT_ID'
$Token   = Get-Value 'CLOUDFLARE_API_TOKEN'
if (-not $Account) { Fail "CLOUDFLARE_ACCOUNT_ID is empty in $File." }
if (-not $Token)   { Fail "CLOUDFLARE_API_TOKEN is empty in $File." }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Fail 'The GitHub CLI is not installed. Run: winget install GitHub.cli, then: gh auth login' }
& gh auth status *> $null
if ($LASTEXITCODE -ne 0) { Fail 'The GitHub CLI is not signed in. Run: gh auth login' }

$Studio = Get-Value 'STUDIO_TOKEN'
$Media  = Get-Value 'MEDIA_SECRET'
if (-not $Studio) { $Studio = New-Secret; Set-Value 'STUDIO_TOKEN' $Studio; Write-Host 'Made a new STUDIO_TOKEN and saved it in the file.' }
if (-not $Media)  { $Media  = New-Secret; Set-Value 'MEDIA_SECRET' $Media;  Write-Host 'Made a new MEDIA_SECRET and saved it in the file.' }

# Cloudflare API call. Returns @{ Status; Body } and never throws on HTTP errors.
function Invoke-Cf([string]$Method, [string]$Path, $Body = $null) {
  $params = @{ Method = $Method; Uri = "$Api$Path"; Headers = @{ Authorization = "Bearer $Token" }; UseBasicParsing = $true }
  if ($null -ne $Body) { $params.Body = ($Body | ConvertTo-Json -Compress); $params.ContentType = 'application/json' }
  try {
    $r = Invoke-WebRequest @params
    return @{ Status = [int]$r.StatusCode; Body = $r.Content }
  } catch {
    $status = 0
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    return @{ Status = $status; Body = '' }
  }
}

Write-Host 'Checking the Cloudflare token...'
$r = Invoke-Cf GET "/accounts/$Account/tokens/verify"
if ($r.Status -ne 200) { $r = Invoke-Cf GET '/user/tokens/verify' }
if ($r.Status -ne 200 -or (ConvertFrom-Json $r.Body).result.status -ne 'active') {
  Fail "Cloudflare did not accept CLOUDFLARE_API_TOKEN (HTTP $($r.Status)). Check the token and that it is active."
}
$r = Invoke-Cf GET "/accounts/$Account/workers/scripts"
if ($r.Status -ne 200) { Fail "The token can't list Workers in account $Account (HTTP $($r.Status)). Check CLOUDFLARE_ACCOUNT_ID and the token's Workers Scripts permission." }
Write-Host "  Token works for account $Account."

Write-Host "Setting GitHub secrets on $Repo..."
& gh secret set CLOUDFLARE_API_TOKEN --repo $Repo --body $Token | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'gh could not set CLOUDFLARE_API_TOKEN. You need admin rights on the repository.' }
& gh secret set CLOUDFLARE_ACCOUNT_ID --repo $Repo --body $Account | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'gh could not set CLOUDFLARE_ACCOUNT_ID.' }
Write-Host '  CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are set.'

$r = Invoke-Cf GET "/accounts/$Account/workers/scripts/$Worker/settings"
if ($r.Status -eq 404) {
  Write-Host "The Worker '$Worker' is not deployed yet, so its secrets can't be set."
  if ($NoDeploy) {
    Write-Host 'Deploy it (Actions, Deploy cloud, Run workflow), then run this script again.'
  } else {
    & gh workflow run deploy-cloud.yml --repo $Repo --ref main
    if ($LASTEXITCODE -ne 0) { Fail 'gh could not start the Deploy cloud workflow.' }
    Write-Host "Started the Deploy cloud workflow: https://github.com/$Repo/actions/workflows/deploy-cloud.yml"
    Write-Host 'Run this script again when it has finished (about 3 minutes).'
  }
  exit 0
}
if ($r.Status -ne 200) { Fail "Could not read the Worker '$Worker' (HTTP $($r.Status))." }

Write-Host 'Setting Worker secrets...'
foreach ($s in @(@{ name = 'STUDIO_TOKEN'; text = $Studio }, @{ name = 'MEDIA_SECRET'; text = $Media })) {
  $r = Invoke-Cf PUT "/accounts/$Account/workers/scripts/$Worker/secrets" @{ name = $s.name; text = $s.text; type = 'secret_text' }
  if ($r.Status -lt 200 -or $r.Status -ge 300) { Fail "Cloudflare refused the Worker secret $($s.name) (HTTP $($r.Status))." }
}
Write-Host '  STUDIO_TOKEN and MEDIA_SECRET are set.'
# Optional: the online studio's AI helper. The key from this file, else the local helper's.
$Gemini = Get-Value 'GEMINI_API_KEY'
$AiFile = Join-Path (Split-Path $PSScriptRoot -Parent) 'clip-studio/ai.local.env'
if (-not $Gemini -and (Test-Path $AiFile)) {
  $line = Get-Content $AiFile | Where-Object { $_ -match '^GEMINI_API_KEY=' } | Select-Object -Last 1
  if ($line) { $Gemini = ($line -replace '^GEMINI_API_KEY=', '').Trim().Trim('"', "'") }
}
if ($Gemini) {
  if ($Gemini -notmatch '^[A-Za-z0-9._-]+$') { Fail 'GEMINI_API_KEY has unexpected characters.' }
  $r = Invoke-Cf PUT "/accounts/$Account/workers/scripts/$Worker/secrets" @{ name = 'GEMINI_API_KEY'; text = $Gemini; type = 'secret_text' }
  if ($r.Status -lt 200 -or $r.Status -ge 300) { Fail "Cloudflare refused the Worker secret GEMINI_API_KEY (HTTP $($r.Status))." }
  Write-Host "  GEMINI_API_KEY is set: the online studio's AI helper is on."
} else {
  Write-Host "  No GEMINI_API_KEY: the online studio works without its AI helper. Add the key to $File and run again to turn it on."
}

$Url = Get-Value 'CLOUD_URL'
if (-not $Url) {
  $r = Invoke-Cf GET "/accounts/$Account/workers/subdomain"
  $sub = $null
  if ($r.Status -eq 200) { $sub = (ConvertFrom-Json $r.Body).result.subdomain }
  if (-not $sub) { Fail "Could not read your workers.dev subdomain. Set CLOUD_URL in $File." }
  $Url = "https://$Worker.$sub.workers.dev"
}
$Url = $Url.TrimEnd('/')

$packs = Join-Path $Root 'quiz-packs'
New-Item -ItemType Directory -Force -Path $packs | Out-Null
$json = @{ url = $Url; token = $Studio } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $packs 'cloud.local.json'), $json + "`n", (New-Object Text.UTF8Encoding $false))
Write-Host "Saved quiz-packs\cloud.local.json for Clip Studio ($Url). Restart the Clip Studio service to use it."

try {
  $health = Invoke-WebRequest -Uri "$Url/api/health" -UseBasicParsing -TimeoutSec 15
  Write-Host "Live health: $($health.Content)"
} catch {
  Write-Host "Could not reach $Url/api/health yet. Workers can take a minute to appear."
}
Write-Host 'Done.'
