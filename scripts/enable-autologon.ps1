# Configures Windows for unattended always-on operation across reboots:
#   1. Disables AC sleep & hibernate (display still turns off normally)
#   2. Registers the safe once-per-boot MachineSetup-AutoLockOnBoot logon task
#   3. Installs (if needed) and launches Sysinternals Autologon so you can enter your
#      Windows password once (stored encrypted in Windows LSA, never plaintext)
$ErrorActionPreference = 'Stop'

$MiseDir = Join-Path $env:USERPROFILE '.config\mise'
$AutoLockScript = Join-Path $MiseDir 'scripts\autolock-on-boot.ps1'

Write-Host '==> Disabling AC sleep & hibernate (display timeout kept)...' -ForegroundColor Cyan
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

Write-Host '==> Registering MachineSetup-AutoLockOnBoot scheduled task...' -ForegroundColor Cyan
$taskName = 'MachineSetup-AutoLockOnBoot'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AutoLockScript`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'Locks screen once after unattended AutoAdminLogon boot so background services stay connected.' -Force | Out-Null
Write-Host "  registered $taskName"

function Find-Autologon {
  foreach ($cmd in @('autologon64.exe', 'autologon64a.exe', 'autologon.exe', 'autologon')) {
    $c = Get-Command $cmd -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
  }
  $wingetLinks = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'
  foreach ($exe in @('autologon64.exe', 'autologon64a.exe', 'autologon.exe')) {
    $p = Join-Path $wingetLinks $exe
    if (Test-Path $p) { return $p }
  }
  $pkgDir = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
  if (Test-Path $pkgDir) {
    $found = Get-ChildItem $pkgDir -Recurse -Include 'autologon64.exe','autologon64a.exe','autologon.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  return $null
}

$exe = Find-Autologon
if (-not $exe) {
  Write-Host '==> Installing Microsoft.Sysinternals.Autologon via winget...' -ForegroundColor Cyan
  winget install -e --id Microsoft.Sysinternals.Autologon --accept-package-agreements --accept-source-agreements --disable-interactivity
  $exe = Find-Autologon
}

if (-not $exe) {
  throw 'Could not locate autologon64.exe after installation.'
}

if ($env:SKIP_AUTOLOGON_GUI -eq '1') {
  Write-Host "Autologon installed at $exe (SKIP_AUTOLOGON_GUI=1; run 'mise run enable-autologon' on the desktop to finish)." -ForegroundColor Green
  exit 0
}

Write-Host "==> Launching Sysinternals Autologon ($exe)..." -ForegroundColor Cyan
Write-Host '    Enter your Windows password once and click Enable.' -ForegroundColor Yellow
Write-Host '    After any reboot, Windows will sign in -> start T3 Connect -> lock the screen.' -ForegroundColor Yellow
Start-Process -FilePath $exe -Verb RunAs
