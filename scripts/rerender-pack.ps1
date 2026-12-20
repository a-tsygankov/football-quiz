<#
Re-render a saved quiz pack's clips with the current caption and title-card hiding, keeping
every question, option, answer and detail. Starts Clip Studio if it isn't running.
  ./scripts/rerender-pack.ps1 <pack-id> -Source <YouTube URL or video file> [-Source ...] [-Episodes id1,id2]
Example:
  ./scripts/rerender-pack.ps1 top-5-football-goals -Source https://www.youtube.com/watch?v=Fk1YTBFFftM
If scripts are blocked: powershell -ExecutionPolicy Bypass -File scripts/rerender-pack.ps1 ...
#>
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Pack,
  [Parameter(Mandatory = $true)][string[]]$Source,
  [string[]]$Episodes
)
$ErrorActionPreference = 'Stop'
$Repo = Split-Path $PSScriptRoot -Parent
Set-Location $Repo
$OnWindows = $env:OS -eq 'Windows_NT'
& (Join-Path $PSScriptRoot 'clip.ps1') start studio
$venvPython = if ($OnWindows) { '.venv/Scripts/python.exe' } else { '.venv/bin/python' }
$py = if (Test-Path $venvPython) { (Resolve-Path $venvPython).Path } elseif ($OnWindows) { 'python' } else { 'python3' }
$arguments = @('clip-studio/rerender_pack.py', $Pack)
foreach ($s in $Source) { $arguments += @('--source', $s) }
# 'powershell -File' passes -Episodes a,b as one string, so split it here.
if ($Episodes) { $arguments += '--episodes'; $arguments += @($Episodes | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
& $py @arguments
exit $LASTEXITCODE
