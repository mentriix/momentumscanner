<#
.SYNOPSIS
  Creates (or refreshes) the MBreakOut shortcut on the Desktop.

.DESCRIPTION
  Windows caches shortcut icons by (path, index). Repointing a shortcut at the
  same executable therefore keeps showing the OLD artwork even after the icon
  inside that executable has changed — which is exactly what happens after
  `npm run icons && npx electron-builder`.

  So the shortcut is pointed at a standalone .ico whose filename carries a hash
  of the icon's contents. New artwork means a new filename, which means a cache
  key Windows has never seen, which means the new icon appears immediately with
  no need to kill explorer.exe or delete the cache database. Stale hashed icons
  from previous runs are cleaned up.

  That .ico is kept in %LOCALAPPDATA%\<Name>\icons rather than beside the
  executable, because electron-builder wipes release\*-unpacked on every
  package — which would delete the file the shortcut references and leave the
  Desktop showing a generic blank-document icon.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1
#>

[CmdletBinding()]
param(
  [string] $Name = 'MBreakOut',
  [string] $Root
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is not populated while parameter defaults are evaluated, so the
# repository root is resolved here instead.
if (-not $Root) {
  $here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
  $Root = Split-Path -Parent $here
}

# ── Locate the packaged executable ──────────────────────────────────────────
$unpacked = Get-ChildItem (Join-Path $Root 'release') -Directory -Filter '*-unpacked' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1

if (-not $unpacked) {
  Write-Error "No packaged build found in $Root\release. Run `npm run app:pack` first."
}

$exe = Join-Path $unpacked.FullName "$Name.exe"
if (-not (Test-Path $exe)) { Write-Error "Executable not found: $exe" }

# ── Content-hashed icon so the shell cache key changes with the artwork ─────
$srcIco = Join-Path $Root 'build\icon.ico'
if (-not (Test-Path $srcIco)) { Write-Error "build\icon.ico missing. Run `npm run icons` first." }

# The icon deliberately does NOT live inside release\*-unpacked: electron-builder
# deletes and recreates that folder on every package, which orphans the path the
# shortcut points at and leaves Windows drawing a blank sheet of paper. Under
# LocalAppData it survives rebuilds.
$hash = (Get-FileHash $srcIco -Algorithm SHA256).Hash.Substring(0, 8).ToLower()
$iconDir = Join-Path $env:LOCALAPPDATA "$Name\icons"
New-Item -ItemType Directory -Force -Path $iconDir | Out-Null

$iconPath = Join-Path $iconDir "$Name-$hash.ico"
if (-not (Test-Path $iconPath)) { Copy-Item $srcIco $iconPath -Force }

# Drop hashed icons left by earlier builds.
Get-ChildItem $iconDir -Filter "$Name-*.ico" |
  Where-Object { $_.FullName -ne $iconPath } |
  Remove-Item -Force -ErrorAction SilentlyContinue

# ── Write the shortcut ──────────────────────────────────────────────────────
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop "$Name.lnk"
if (Test-Path $lnk) { Remove-Item $lnk -Force }

$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnk)
$sc.TargetPath = $exe
$sc.WorkingDirectory = $unpacked.FullName
$sc.IconLocation = "$iconPath,0"
$sc.Description = 'MBreakOut - momentum breakout scanner'
$sc.WindowStyle = 1
$sc.Save()

# ── Tell the shell something changed so it repaints without a restart ───────
if (-not ('Win32.Shell32' -as [type])) {
  Add-Type -Namespace Win32 -Name Shell32 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern void SHChangeNotify(int eventId, uint flags, System.IntPtr item1, System.IntPtr item2);
'@
}
# SHCNE_ASSOCCHANGED = 0x08000000, SHCNF_IDLIST = 0x0000
[Win32.Shell32]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host ""
Write-Host "Shortcut : $lnk"
Write-Host "Target   : $exe"
Write-Host "Icon     : $iconPath"
Write-Host ""
