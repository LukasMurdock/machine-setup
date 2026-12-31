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

  # Sync administrators_authorized_keys from repo ssh/authorized_keys & lock ACLs
  $srcKeys = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'ssh\authorized_keys'
  $dstKeys = 'C:\ProgramData\ssh\administrators_authorized_keys'
  if (Test-Path $srcKeys) {
    New-Item -ItemType Directory -Force (Split-Path -Parent $dstKeys) | Out-Null
    [string]$cur = if (Test-Path $dstKeys) { (Get-Content $dstKeys -Raw -ErrorAction SilentlyContinue) } else { '' }
    if ($null -eq $cur) { $cur = '' }
    $lines = Get-Content $srcKeys | Where-Object { $_ -and -not $_.TrimStart().StartsWith('#') } | ForEach-Object { $_.Trim() }
    foreach ($k in $lines) {
      if (-not $cur.Contains($k)) {
        $cur = if ($cur.Length -gt 0 -and -not $cur.EndsWith("`n")) { "$cur`r`n$k`r`n" } else { "$cur$k`r`n" }
      }
    }
    [IO.File]::WriteAllText($dstKeys, $cur, [Text.UTF8Encoding]::new($false))
    icacls.exe $dstKeys /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null
    Write-Host "Synced administrators_authorized_keys ($((Get-Item $dstKeys).Length) bytes)" -ForegroundColor Green
  }

  # Prepend C:\Program Files\OpenSSH to Machine PATH
  $mPath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if ($mPath -notlike "*$pf*") {
    [Environment]::SetEnvironmentVariable('Path', "$pf;$mPath", 'Machine')
  }

  Set-Service sshd -StartupType Automatic -ErrorAction SilentlyContinue
  Start-Service sshd -ErrorAction Continue
}

# Always lock down host private keys with a clean FileSecurity ACL (removes explicit user ACEs like PC:M
# that `icacls /inheritance:r` leaves behind and that cause sshd to offer ZERO host keys!)
function Lock-SshPrivateFile([string]$FilePath) {
  if (-not (Test-Path $FilePath)) { return }
  $acl = New-Object System.Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner([System.Security.Principal.NTAccount]'NT AUTHORITY\SYSTEM')
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule('NT AUTHORITY\SYSTEM', 'FullControl', 'Allow')))
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule('BUILTIN\Administrators', 'FullControl', 'Allow')))
  Set-Acl -Path $FilePath -AclObject $acl
}

# Remove service-SID write warning on C:\ProgramData\ssh directory
if (Test-Path 'C:\ProgramData\ssh') {
  icacls.exe 'C:\ProgramData\ssh' /remove 'NT SERVICE\sshd' 2>$null | Out-Null
}

Get-ChildItem 'C:\ProgramData\ssh' -Filter 'ssh_host_*_key' -ErrorAction SilentlyContinue | ForEach-Object {
  Lock-SshPrivateFile $_.FullName
}
Lock-SshPrivateFile 'C:\ProgramData\ssh\sshd_config'

# Always sync administrators_authorized_keys even if sshd was already running
$srcKeys2 = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'ssh\authorized_keys'
$dstKeys2 = 'C:\ProgramData\ssh\administrators_authorized_keys'
if (Test-Path $srcKeys2) {
  New-Item -ItemType Directory -Force (Split-Path -Parent $dstKeys2) | Out-Null
  [string]$cur2 = if (Test-Path $dstKeys2) { (Get-Content $dstKeys2 -Raw -ErrorAction SilentlyContinue) } else { '' }
  if ($null -eq $cur2) { $cur2 = '' }
  $lines2 = Get-Content $srcKeys2 | Where-Object { $_ -and -not $_.TrimStart().StartsWith('#') } | ForEach-Object { $_.Trim() }
  foreach ($k in $lines2) {
    if (-not $cur2.Contains($k)) {
      $cur2 = if ($cur2.Length -gt 0 -and -not $cur2.EndsWith("`n")) { "$cur2`r`n$k`r`n" } else { "$cur2$k`r`n" }
    }
  }
  [IO.File]::WriteAllText($dstKeys2, $cur2, [Text.UTF8Encoding]::new($false))
  Lock-SshPrivateFile $dstKeys2
  Write-Host "Verified administrators_authorized_keys ($((Get-Item $dstKeys2).Length) bytes)" -ForegroundColor Green
}

# Restart sshd so it reloads the locked-down host keys
Set-Service sshd -StartupType Automatic -ErrorAction SilentlyContinue
Restart-Service sshd -Force -ErrorAction Continue

Write-Host "`n=== 5. Final sshd status ===" -ForegroundColor Green
Get-Service sshd -ErrorAction SilentlyContinue | Format-Table Name,Status,StartType
if ($sshdBin) {
  Write-Host 'Loaded host keys (sshd -T):' -ForegroundColor Cyan
  & $sshdBin -T 2>$null | Select-String '^hostkey '
}
Read-Host 'Press Enter to close'
