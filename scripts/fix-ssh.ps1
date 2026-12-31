# Diagnose and repair Windows OpenSSH Server (auto-elevates once)
$ErrorActionPreference = 'Continue'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdmin) {
  Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path
  )
  exit $LASTEXITCODE
}

Write-Host '=== 1. Current sshd service ===' -ForegroundColor Cyan
sc.exe qc sshd

Write-Host "`n=== 2. Recent OpenSSH / SCM events ===" -ForegroundColor Cyan
Get-WinEvent -LogName System -MaxEvents 50 -ErrorAction SilentlyContinue |
  Where-Object { $_.Id -in 7000,7001,7023,7024,7031,7034 -and $_.Message -match 'ssh' } |
  Select-Object -First 3 TimeCreated,Id,Message | Format-List

# Locate whichever sshd.exe exists (Program Files\OpenSSH or System32\OpenSSH)
$pf = 'C:\Program Files\OpenSSH'
$sys = 'C:\Windows\System32\OpenSSH'
$sshdBin = if (Test-Path "$pf\sshd.exe") { "$pf\sshd.exe" } elseif (Test-Path "$sys\sshd.exe") { "$sys\sshd.exe" } else { $null }

if ($sshdBin) {
  Write-Host "`n=== 3. Testing $sshdBin -t ===" -ForegroundColor Cyan
  & $sshdBin -t
}

$svc = Get-Service sshd -ErrorAction SilentlyContinue
if (-not $svc -or $svc.Status -ne 'Running') {
  Write-Host "`n=== 4. Installing / repairing via Microsoft.OpenSSH.Preview ===" -ForegroundColor Cyan
  Stop-Service sshd -Force -ErrorAction SilentlyContinue
  winget install -e --id Microsoft.OpenSSH.Preview --accept-package-agreements --accept-source-agreements --override 'ADDLOCAL=Server'

  if (Test-Path "$pf\install-sshd.ps1") { & "$pf\install-sshd.ps1" }
  if (Test-Path "$pf\ssh-keygen.exe") { & "$pf\ssh-keygen.exe" -A }
  if (Test-Path "$pf\FixHostFilePermissions.ps1") { & "$pf\FixHostFilePermissions.ps1" -Confirm:$false }

  # Re-lock administrators_authorized_keys
  $dstKeys = 'C:\ProgramData\ssh\administrators_authorized_keys'
  if (Test-Path $dstKeys) {
    icacls.exe $dstKeys /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null
  }

  Set-Service sshd -StartupType Automatic -ErrorAction SilentlyContinue
  Start-Service sshd -ErrorAction Continue
}

Write-Host "`n=== 5. Final sshd status ===" -ForegroundColor Green
Get-Service sshd -ErrorAction SilentlyContinue | Format-Table Name,Status,StartType
Read-Host 'Press Enter to close'
