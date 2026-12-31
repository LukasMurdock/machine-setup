# Locks the workstation once after an unattended AutoAdminLogon boot.
# Completely inert unless AutoAdminLogon == 1 and the machine booted within the last 3 minutes.
$ErrorActionPreference = 'SilentlyContinue'

$winlogon = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name 'AutoAdminLogon' -ErrorAction SilentlyContinue
if (-not $winlogon -or [string]$winlogon.AutoAdminLogon -ne '1') {
  exit 0
}

$os = Get-CimInstance -ClassName Win32_OperatingSystem
if (-not $os -or -not $os.LastBootUpTime) {
  exit 0
}

$bootStamp = $os.LastBootUpTime.ToUniversalTime().ToString('o')
$uptimeSec = ((Get-Date) - $os.LastBootUpTime).TotalSeconds
if ($uptimeSec -gt 180) {
  exit 0
}

$stateDir = Join-Path $env:LOCALAPPDATA 'machine-setup'
$stateFile = Join-Path $stateDir 'last-autolock-boot.txt'
if ((Test-Path $stateFile) -and ((Get-Content $stateFile -Raw).Trim() -eq $bootStamp)) {
  exit 0
}

New-Item -ItemType Directory -Force $stateDir | Out-Null
[IO.File]::WriteAllText($stateFile, $bootStamp, [Text.UTF8Encoding]::new($false))

# Brief pause so AtLogOn services (such as t3 service) start cleanly before locking
Start-Sleep -Seconds 5
& rundll32.exe user32.dll,LockWorkStation
