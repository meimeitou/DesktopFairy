# Run only on a clean, disposable Windows runner. Never remove an existing app.
param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$Version,
  [switch]$Signed
)
$ErrorActionPreference = 'Stop'
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$homeDir = Join-Path $env:LOCALAPPDATA 'Programs\desktop-fairy'
$profileDir = Join-Path $env:APPDATA 'desktop-fairy'
$appExe = Join-Path $homeDir 'DesktopFairy.exe'
$uninstaller = Join-Path $homeDir 'Uninstall DesktopFairy.exe'
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\a28af9d6-bf62-594c-9dfc-032c43fc89c9'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'DesktopFairy.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'DesktopFairy.lnk'

foreach ($item in @($homeDir, $profileDir, $registry, $link, $desktopLink)) {
  if (Test-Path -LiteralPath $item) { throw "Not a clean runner: $item" }
}
if (Get-Process DesktopFairy -ErrorAction SilentlyContinue) { throw 'DesktopFairy is running' }
if ((Get-FileHash -LiteralPath $installerPath).Hash -ne ((Get-Content "$installerPath.sha256" -Raw) -split '\s+')[0]) {
  throw 'Installer checksum mismatch'
}
if ($Signed -and (Get-AuthenticodeSignature -LiteralPath $installerPath).Status -ne 'Valid') {
  throw 'Installer signature invalid'
}

function Invoke-Installer([string]$file, [string[]]$flags) {
  $p = Start-Process -FilePath $file -ArgumentList $flags -PassThru -Wait
  if ($p.ExitCode -ne 0) { throw "Installer failed: $($p.ExitCode)" }
}
Invoke-Installer $installerPath @('/S')
if ((Get-ItemProperty -LiteralPath $registry).DisplayVersion -ne $Version) { throw 'Wrong installed version' }
foreach ($item in @($appExe, $uninstaller, $link, $desktopLink)) {
  if (!(Test-Path -LiteralPath $item)) { throw "Missing installed file: $item" }
}
if ($Signed) {
  $env:DF_APP = $appExe
  $env:DF_INSTALLER = $installerPath
  $env:DF_UNINSTALLER = $uninstaller
  $env:DF_VERSION = $Version
  & (Join-Path $PSScriptRoot '..\electron\verifyWindowsUpdate.ps1')
}

New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
$marker = Join-Path $profileDir 'installer-smoke.txt'
Set-Content -LiteralPath $marker -Value 'keep settings'
Invoke-Installer $uninstaller @('/currentuser', '/S')
foreach ($item in @($appExe, $registry, $link, $desktopLink)) {
  if (Test-Path -LiteralPath $item) { throw "Uninstall left an entry: $item" }
}
if ((Get-Content -LiteralPath $marker) -ne 'keep settings') { throw 'Profile was removed' }
Remove-Item -LiteralPath $marker
if (!(Get-ChildItem -LiteralPath $profileDir -Force)) { Remove-Item -LiteralPath $profileDir }
Write-Output 'PASS per-user NSIS installation, shortcuts, uninstall and user data retention'
