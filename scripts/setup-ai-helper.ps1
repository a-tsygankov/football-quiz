<#
.SYNOPSIS
  Sets up the Clip Studio AI helper on Windows: installs Anthropic's `ant` CLI and signs in.

.DESCRIPTION
  The AI helper (clip-studio/ai_helper.py) calls Claude from the local service. It needs a
  Claude Console credential on this PC: either a browser sign-in made with `ant auth login`
  (the default) or an ANTHROPIC_API_KEY environment variable.

  This script:
    1. Finds Anthropic's `ant` CLI, or installs the latest release from
       https://github.com/anthropics/anthropic-cli/releases (Windows has no official installer)
       into %LOCALAPPDATA%\Programs\anthropic-cli and adds that folder to your user PATH.
       With -Method Go it uses `go install` instead.
    2. Warns when Apache Ant (the Java build tool, also called `ant`) comes first on PATH,
       and keeps using Anthropic's CLI by its full path.
    3. Runs `ant auth login` (sign in with a Claude Console account, not claude.ai), or with
       -ApiKey asks for a key and stores it as a user environment variable.
    4. Shows `ant auth status` and checks the credential with `ant models list` (free).

  Usage is billed to the Console organization you pick when you sign in.

.PARAMETER Method
  Auto (default): use an existing Anthropic `ant`, else download the release zip.
  Zip: always download the latest release zip (also updates an older copy).
  Go:  install with `go install` (needs Go 1.22 or later).

.PARAMETER ApiKey
  Use an API key instead of the browser sign-in. You are asked for the key; it is not echoed.

.PARAMETER SkipLogin
  Only install the CLI.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup-ai-helper.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup-ai-helper.ps1 -ApiKey
#>
[CmdletBinding()]
param(
    [ValidateSet('Auto', 'Zip', 'Go')]
    [string]$Method = 'Auto',
    [switch]$ApiKey,
    [switch]$SkipLogin
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$Repo = 'anthropics/anthropic-cli'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\anthropic-cli'

function Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Note($text) { Write-Host "    $text" }
function Warn($text) { Write-Host "    ! $text" -ForegroundColor Yellow }

# Anthropic's CLI prints "ant version X.Y.Z"; Apache Ant prints "Apache Ant(TM) version ...".
function Test-AnthropicAnt([string]$path) {
    if (-not $path -or -not (Test-Path $path)) { return $false }
    try { $out = (& $path --version 2>&1 | Out-String) } catch { return $false }
    return ($out -match '(?m)^ant version \d')
}

function Get-AntVersion([string]$path) {
    $out = (& $path --version 2>&1 | Out-String)
    if ($out -match 'ant version (\S+)') { return $Matches[1] }
    return 'unknown'
}

function Find-AnthropicAnt {
    $candidates = @()
    $candidates += Get-Command ant -All -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }
    $candidates += Join-Path $InstallDir 'ant.exe'
    $gopath = $null
    if (Get-Command go -ErrorAction SilentlyContinue) {
        $gobin = (& go env GOBIN).Trim()
        $gopath = if ($gobin) { $gobin } else { Join-Path ((& go env GOPATH).Trim()) 'bin' }
    } else {
        $gopath = Join-Path $env:USERPROFILE 'go\bin'
    }
    $candidates += Join-Path $gopath 'ant.exe'
    foreach ($c in ($candidates | Select-Object -Unique)) {
        if (Test-AnthropicAnt $c) { return (Resolve-Path $c).Path }
    }
    return $null
}

function Add-ToUserPath([string]$dir) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @(); if ($userPath) { $parts = $userPath.Split(';') | Where-Object { $_ } }
    if ($parts -notcontains $dir) {
        [Environment]::SetEnvironmentVariable('Path', (@($dir) + $parts) -join ';', 'User')
        Note "Added $dir to your user PATH (new terminals pick it up)."
    }
    if (("$env:Path".Split([char]59)) -notcontains $dir) { $env:Path = "$dir;$env:Path" }
}

function Install-FromZip {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' }
            elseif ([Environment]::Is64BitOperatingSystem) { 'amd64' } else { '386' }
    Note "Looking up the latest release of $Repo ..."
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'football-quiz-setup' }
    $asset = $release.assets | Where-Object { $_.name -match "_windows_$arch\.zip$" } | Select-Object -First 1
    if (-not $asset) { throw "Release $($release.tag_name) has no Windows $arch zip. See https://github.com/$Repo/releases" }
    Note "Downloading $($asset.name) ($($release.tag_name)) ..."

    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("ant-setup-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        $zip = Join-Path $tmp $asset.name
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing -Headers @{ 'User-Agent' = 'football-quiz-setup' }

        $sums = $release.assets | Where-Object { $_.name -match 'checksums\.txt$' } | Select-Object -First 1
        if ($sums) {
            $sumsFile = Join-Path $tmp 'checksums.txt'
            Invoke-WebRequest -Uri $sums.browser_download_url -OutFile $sumsFile -UseBasicParsing -Headers @{ 'User-Agent' = 'football-quiz-setup' }
            $line = Get-Content $sumsFile | Where-Object { $_ -match "\s\*?$([Regex]::Escape($asset.name))$" } | Select-Object -First 1
            if (-not $line) { throw "checksums.txt has no entry for $($asset.name)" }
            $expected = ($line -split '\s+')[0].ToLower()
            $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
            if ($expected -ne $actual) { throw "SHA-256 mismatch for $($asset.name): expected $expected, got $actual" }
            Note 'SHA-256 checksum verified.'
        } else {
            Warn 'The release lists no checksums file; skipping the checksum check.'
        }

        $unpacked = Join-Path $tmp 'unpacked'
        Expand-Archive -Path $zip -DestinationPath $unpacked -Force
        $exe = Get-ChildItem -Path $unpacked -Filter 'ant.exe' -Recurse | Select-Object -First 1
        if (-not $exe) { throw "ant.exe not found in $($asset.name)" }
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
        Copy-Item $exe.FullName (Join-Path $InstallDir 'ant.exe') -Force
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    Add-ToUserPath $InstallDir
    return (Join-Path $InstallDir 'ant.exe')
}

function Install-WithGo {
    if (-not (Get-Command go -ErrorAction SilentlyContinue)) { throw 'Go is not installed. Use -Method Zip, or install Go from https://go.dev/dl/' }
    Note 'Running go install ...'
    & go install 'github.com/anthropics/anthropic-cli/v2/cmd/ant@latest'
    if ($LASTEXITCODE -ne 0) { throw 'go install failed' }
    $gobin = (& go env GOBIN).Trim()
    $dir = if ($gobin) { $gobin } else { Join-Path ((& go env GOPATH).Trim()) 'bin' }
    Add-ToUserPath $dir
    return (Join-Path $dir 'ant.exe')
}

# 1. Find or install the CLI ---------------------------------------------------------------
Step "Anthropic CLI (ant)"
$ant = $null
if ($Method -eq 'Auto') { $ant = Find-AnthropicAnt }
if ($ant) {
    Note "Found $ant (version $(Get-AntVersion $ant))."
} elseif ($Method -eq 'Go') {
    $ant = Install-WithGo
} else {
    $ant = Install-FromZip
}
if (-not (Test-AnthropicAnt $ant)) { throw "$ant does not look like Anthropic's CLI." }
Note "Using $ant (version $(Get-AntVersion $ant))."

# 2. Apache Ant clash ----------------------------------------------------------------------
$first = Get-Command ant -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($first -and -not (Test-AnthropicAnt $first.Source)) {
    Warn "The first 'ant' on PATH is $($first.Source), which is not Anthropic's CLI (probably Apache Ant)."
    Warn "Apache Ant is likely on the system PATH, which Windows searches before your user PATH."
    Warn "Both keep working. Call Anthropic's CLI by its full path:"
    Warn "  & '$ant' auth status"
    Warn "or add an alias to your PowerShell profile:  Set-Alias claude-ant '$ant'"
}

if ($SkipLogin) {
    Step 'Done (sign-in skipped)'
    Note "Sign in later with:  & '$ant' auth login"
    return
}

# 3. Credential ----------------------------------------------------------------------------
if ($ApiKey) {
    Step 'API key'
    Note 'Create a key at https://platform.claude.com/keys/api-keys, then paste it here.'
    $secure = Read-Host -AsSecureString 'ANTHROPIC_API_KEY'
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    if (-not $key -or -not $key.StartsWith('sk-ant-')) { throw 'That does not look like an Anthropic API key (sk-ant-...).' }
    [Environment]::SetEnvironmentVariable('ANTHROPIC_API_KEY', $key, 'User')
    $env:ANTHROPIC_API_KEY = $key
    Note 'Saved ANTHROPIC_API_KEY as a user environment variable. It overrides any `ant auth login` sign-in.'
} else {
    if ($env:ANTHROPIC_API_KEY) {
        Warn 'ANTHROPIC_API_KEY is set in this terminal; it overrides the browser sign-in.'
        Warn 'Remove it with:  [Environment]::SetEnvironmentVariable("ANTHROPIC_API_KEY", $null, "User")'
    }
    Step 'Sign in (ant auth login)'
    Note 'A browser tab opens. Sign in with your Claude Console account (platform.claude.com, not claude.ai),'
    Note 'pick the organization and workspace to bill, and approve. Paste nothing into any chat.'
    & $ant auth login
    if ($LASTEXITCODE -ne 0) { throw 'ant auth login failed. Run it again, or use -ApiKey.' }
}

# 4. Check ---------------------------------------------------------------------------------
Step 'Status'
& $ant auth status
Step 'Checking the credential (ant models list, free)'
& $ant models list *> $null
if ($LASTEXITCODE -eq 0) {
    Note 'Credential accepted.'
} else {
    Warn "The API refused the credential. Run  & '$ant' models list  to see why."
}

Step 'Next'
Note 'Restart the Clip Studio service (close it and run it again in a NEW terminal) so it picks up the credential.'
Note 'If Claude Code warns that its own login is expiring, run /login there first, or it may switch to this Console sign-in and bill that organization.'
