# One-command fresh Windows setup for LukasMurdock/machine-setup
# Compatible with built-in Windows PowerShell 5.1 and PowerShell 7+
# Usage:
#   irm https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.ps1 | iex
# Non-interactive with 1Password Service Account:
#   $env:OP_SERVICE_ACCOUNT_TOKEN = "ops_..."; irm https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.ps1 | iex

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = 'LukasMurdock/machine-setup'
$MiseDir = Join-Path $env:USERPROFILE '.config\mise'
$FnoxDir = Join-Path $env:USERPROFILE 'AppData\Local\fnox'

function Write-Step([string]$Msg) {
  Write-Host "`n==> $Msg" -ForegroundColor Cyan
}

function Have-Cmd([string]$Name) {
  [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Refresh-Path {
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $extra = @(
    'C:\Program Files\OpenSSH',
    (Join-Path $env:USERPROFILE '.local\bin'),
    (Join-Path $env:USERPROFILE '.t3\bin'),
    (Join-Path $env:LOCALAPPDATA 'mise\shims'),
    'C:\Program Files\Git\cmd',
    'C:\Program Files\PowerShell\7'
  ) -join ';'
  $env:Path = "$extra;$userPath;$machinePath"
}

function Add-LineIfMissing([string]$FilePath, [string]$Line) {
  $dir = Split-Path -Parent $FilePath
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
  if (-not (Test-Path $FilePath)) { New-Item -ItemType File -Force $FilePath | Out-Null }
  if (-not (Select-String -Path $FilePath -SimpleMatch -Quiet $Line)) {
    Add-Content -Path $FilePath -Value "`n$Line"
  }
}

Refresh-Path

# 1. Ensure winget exists
if (-not (Have-Cmd 'winget')) {
  throw 'winget not found. Install "App Installer" from the Microsoft Store and re-run.'
}

# 2. Ensure Git exists (required by mise bootstrap --adopt)
if (-not (Have-Cmd 'git')) {
  Write-Step 'Installing Git via winget...'
  winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements --disable-interactivity
  if ($LASTEXITCODE -ne 0) { throw "winget install Git.Git failed with exit $LASTEXITCODE" }
  Refresh-Path
}

# 3. Ensure mise exists
if (-not (Have-Cmd 'mise')) {
  Write-Step 'Installing mise...'
  Invoke-RestMethod https://mise.run/powershell | Invoke-Expression
  Refresh-Path
}

# Make sure mise shims are on User PATH for cmd.exe / GUI apps / editors
$shimsDir = Join-Path $env:LOCALAPPDATA 'mise\shims'
$currentUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($currentUserPath -notlike "*$shimsDir*") {
  [Environment]::SetEnvironmentVariable('Path', "$shimsDir;$currentUserPath", 'User')
  Refresh-Path
}

# 4. Adopt repo into ~/.config/mise and bootstrap all packages + CLI tools
Write-Step "Bootstrapping packages and CLI tools from $Repo..."
mise bootstrap --adopt $Repo --update --yes
if ($LASTEXITCODE -ne 0) { throw "mise bootstrap failed with exit $LASTEXITCODE" }
Refresh-Path

# 4b. Auto-install Rex Server + OpenSSH 10.4 Server + authorized_keys (1 UAC prompt if needed)
$repoAuthKeys = Join-Path $MiseDir 'ssh\authorized_keys'
$pubKeys = @()
if (Test-Path $repoAuthKeys) {
  $pubKeys = Get-Content $repoAuthKeys | Where-Object { $_ -and -not $_.TrimStart().StartsWith('#') } | ForEach-Object { $_.Trim() }
}

# Write public keys to user ~/.ssh/authorized_keys (non-elevated, for standard accounts)
if ($pubKeys.Count -gt 0) {
  $userAuthKeys = Join-Path $env:USERPROFILE '.ssh\authorized_keys'
  foreach ($k in $pubKeys) { Add-LineIfMissing $userAuthKeys $k }
}

$rexInstalled = (Have-Cmd 'rex') -or (Test-Path 'C:\Program Files\Rex Server\rex.exe')
$sshdSvc = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
$sshdRunning = [bool]($sshdSvc -and $sshdSvc.Status -eq 'Running' -and (Test-Path 'C:\Program Files\OpenSSH\sshd.exe'))
$adminAuthKeys = 'C:\ProgramData\ssh\administrators_authorized_keys'
$keysSynced = $true
if ($pubKeys.Count -gt 0) {
  try {
    if (-not (Test-Path $adminAuthKeys) -or (Get-Item $adminAuthKeys).Length -eq 0) {
      $keysSynced = $false
    } else {
      $existingAdmin = Get-Content $adminAuthKeys -Raw -ErrorAction Stop
      foreach ($k in $pubKeys) {
        if (-not $existingAdmin.Contains($k)) { $keysSynced = $false }
      }
    }
  } catch {
    # Non-elevated user cannot read administrators_authorized_keys; verify inside elevated block if needed
    $keysSynced = $false
  }
}

if (-not $rexInstalled -or -not $sshdRunning -or -not $keysSynced) {
  Write-Step 'Configuring Rex Server + OpenSSH 10.4 Server + SSH keys (approve 1 UAC prompt)...'
  $elevScript = Join-Path $env:TEMP 'machine-setup-elevated.ps1'
  $elevBody = @"
`$ErrorActionPreference = 'Continue'
# 1. Rex Server via Superlogical custom WinGet source
if (-not (Get-Command rex -ErrorAction SilentlyContinue) -and -not (Test-Path 'C:\Program Files\Rex Server\rex.exe')) {
  if (-not (winget source list --name rex 2>`$null | Select-String 'pkgs.superlogical.com')) {
    winget source add --name rex --arg https://pkgs.superlogical.com/rex/winget --type Microsoft.Rest --explicit
  }
  winget install --id Superlogical.RexServer --exact --source rex --installer-type msi --accept-package-agreements --accept-source-agreements --disable-interactivity
}

# 2. Modern OpenSSH Server (Microsoft.OpenSSH.Preview 10.4) - avoids broken legacy System32 7.7/libcrypto mismatch
`$pf = 'C:\Program Files\OpenSSH'
if (-not (Test-Path "`$pf\sshd.exe")) {
  Stop-Service -Name sshd -Force -ErrorAction SilentlyContinue
  winget install -e --id Microsoft.OpenSSH.Preview --accept-package-agreements --accept-source-agreements --disable-interactivity --override 'ADDLOCAL=Server'
}
if (Test-Path "`$pf\install-sshd.ps1") { & "`$pf\install-sshd.ps1" }
if (Test-Path "`$pf\ssh-keygen.exe")   { & "`$pf\ssh-keygen.exe" -A | Out-Null }
if (Test-Path "`$pf\FixHostFilePermissions.ps1") { & "`$pf\FixHostFilePermissions.ps1" -Confirm:`$false | Out-Null }

# Explicitly lock down host private keys with a clean FileSecurity ACL (removes explicit user ACEs like PC:M)
function Lock-SshPrivateFile([string]`$FilePath) {
  if (-not (Test-Path `$FilePath)) { return }
  `$acl = New-Object System.Security.AccessControl.FileSecurity
  `$acl.SetAccessRuleProtection(`$true, `$false)
  `$acl.SetOwner([System.Security.Principal.NTAccount]'NT AUTHORITY\SYSTEM')
  `$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule('NT AUTHORITY\SYSTEM', 'FullControl', 'Allow')))
  `$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule('BUILTIN\Administrators', 'FullControl', 'Allow')))
  Set-Acl -Path `$FilePath -AclObject `$acl
}
if (Test-Path 'C:\ProgramData\ssh') {
  icacls.exe 'C:\ProgramData\ssh' /remove 'NT SERVICE\sshd' 2>`$null | Out-Null
}
Get-ChildItem 'C:\ProgramData\ssh' -Filter 'ssh_host_*_key' -ErrorAction SilentlyContinue | ForEach-Object {
  Lock-SshPrivateFile `$_.FullName
}
Lock-SshPrivateFile 'C:\ProgramData\ssh\sshd_config'

# Prepend C:\Program Files\OpenSSH to Machine PATH so modern ssh.exe (PQ KEX) wins over System32
`$mPath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
if (`$mPath -notlike "*`$pf*") {
  [Environment]::SetEnvironmentVariable('Path', "`$pf;`$mPath", 'Machine')
}

# 3. Default SSH shell -> PowerShell 7 if installed
`$pwshExe = 'C:\Program Files\PowerShell\7\pwsh.exe'
if (Test-Path `$pwshExe) {
  New-Item -Path 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null
  New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name 'DefaultShell' -Value `$pwshExe -PropertyType String -Force | Out-Null
}

# 4. Authorize SSH public keys for Admin accounts (literal Contains, strict clean ACL)
`$srcKeys = '$repoAuthKeys'
`$dstKeys = 'C:\ProgramData\ssh\administrators_authorized_keys'
if (Test-Path `$srcKeys) {
  New-Item -ItemType Directory -Force (Split-Path -Parent `$dstKeys) | Out-Null
  [string]`$cur = if (Test-Path `$dstKeys) { (Get-Content `$dstKeys -Raw -ErrorAction SilentlyContinue) } else { '' }
  if (`$null -eq `$cur) { `$cur = '' }
  `$lines = Get-Content `$srcKeys | Where-Object { `$_ -and -not `$_.TrimStart().StartsWith('#') } | ForEach-Object { `$_.Trim() }
  foreach (`$k in `$lines) {
    if (-not `$cur.Contains(`$k)) {
      `$cur = if (`$cur.Length -gt 0 -and -not `$cur.EndsWith("`n")) { "`$cur`r`n`$k`r`n" } else { "`$cur`$k`r`n" }
    }
  }
  [IO.File]::WriteAllText(`$dstKeys, `$cur, [Text.UTF8Encoding]::new(`$false))
  Lock-SshPrivateFile `$dstKeys
}

# 4b. Disable Fast Startup (prevents Windows 11 shutdowns from bouncing into reboots)
#     and enable Winlogon AutoAdminLogon automatically if local account has a blank password
Set-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power' -Name HiberbootEnabled -Value 0 -ErrorAction SilentlyContinue
`$lu = Get-LocalUser -Name '$env:USERNAME' -ErrorAction SilentlyContinue
if (`$lu -and (`$null -eq `$lu.PasswordLastSet)) {
  `$wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Set-ItemProperty -Path `$wl -Name AutoAdminLogon -Value '1'
  Set-ItemProperty -Path `$wl -Name DefaultUserName -Value '$env:USERNAME'
  Set-ItemProperty -Path `$wl -Name DefaultDomainName -Value '$env:COMPUTERNAME'
  Set-ItemProperty -Path `$wl -Name DefaultPassword -Value ''
}

# 5. Restart sshd (reloads host keys + config) & ensure firewall rule
Set-Service -Name sshd -StartupType Automatic
Restart-Service -Name sshd -Force
if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
} else {
  Enable-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Out-Null
}
"@
  Set-Content -Path $elevScript -Value $elevBody -Encoding UTF8
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  try {
    if ($isAdmin) {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $elevScript
    } else {
      $proc = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $elevScript)
      if ($proc.ExitCode -ne 0) { Write-Host "Elevated Rex/SSH setup exited with $($proc.ExitCode)." }
    }
    Refresh-Path
  } catch {
    Write-Host "Skipped elevated Rex/SSH setup (UAC declined or failed)."
  } finally {
    Remove-Item $elevScript -Force -ErrorAction SilentlyContinue
  }
}

# 4c. Ensure T3 Code CLI (`t3`) is installed for T3 Connect + background service
if (-not (Have-Cmd 't3')) {
  Write-Step 'Installing T3 Code CLI (t3)...'
  try {
    Invoke-RestMethod https://t3.codes/install.ps1 | Invoke-Expression
    Refresh-Path
  } catch {
    Write-Host "Warning: t3 CLI install failed (retry: irm https://t3.codes/install.ps1 | iex)."
  }
}

# 5. Install global fnox config
Write-Step 'Configuring fnox...'
New-Item -ItemType Directory -Force $FnoxDir | Out-Null
Copy-Item (Join-Path $MiseDir 'fnox.toml') (Join-Path $FnoxDir 'config.toml') -Force

# 6. Activate mise + fnox in both PowerShell 7 and Windows PowerShell 5.1 profiles
$profiles = @(
  (Join-Path $env:USERPROFILE 'Documents\PowerShell\Microsoft.PowerShell_profile.ps1'),
  (Join-Path $env:USERPROFILE 'Documents\WindowsPowerShell\Microsoft.PowerShell_profile.ps1')
)
foreach ($p in $profiles) {
  Add-LineIfMissing $p 'if (Get-Command mise -ErrorAction SilentlyContinue) { mise activate pwsh | Out-String | Invoke-Expression }'
  Add-LineIfMissing $p 'if (Get-Command fnox -ErrorAction SilentlyContinue) { fnox activate pwsh | Out-String | Invoke-Expression }'
}

# 7. Optional: hydrate saved sessions via fnox + 1Password (never forces browser logins)
if (-not $env:OP_SERVICE_ACCOUNT_TOKEN) {
  $saved = [Environment]::GetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN', 'User')
  if ($saved) { $env:OP_SERVICE_ACCOUNT_TOKEN = $saved }
}

if (-not $env:OP_SERVICE_ACCOUNT_TOKEN -and -not $env:SKIP_AUTH) {
  Write-Step 'Optional: beam OP_SERVICE_ACCOUNT_TOKEN via QR scan (press Ctrl+C to skip)...'
  try {
    mise run receive-token
  } catch {
    Write-Host 'Skipped token handoff (run "mise run receive-token; mise run auth-win" anytime later).'
  }
  $saved = [Environment]::GetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN', 'User')
  if ($saved) { $env:OP_SERVICE_ACCOUNT_TOKEN = $saved }
} elseif ($env:OP_SERVICE_ACCOUNT_TOKEN) {
  [Environment]::SetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN', $env:OP_SERVICE_ACCOUNT_TOKEN, 'User')
}

Write-Step 'Configuring T3 Code providers & hydrating saved sessions...'
mise run auth-win

Write-Step 'Syncing AI prompts & skills (LukasMurdock/ai)...'
try { mise run sync-ai } catch { Write-Host "Warning: sync-ai skipped ($($_.Exception.Message))." }

# 8. Always-on workstation defaults: never AC-sleep/hibernate (display still sleeps) + safe once-per-boot lock task
Write-Step 'Configuring always-on AC power & once-per-boot lock task...'
try {
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
  $autoLockScript = Join-Path $MiseDir 'scripts\autolock-on-boot.ps1'
  if (Test-Path $autoLockScript) {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$autoLockScript`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
    Register-ScheduledTask -TaskName 'MachineSetup-AutoLockOnBoot' -Action $action -Trigger $trigger -Settings $settings -Description 'Locks screen once after unattended AutoAdminLogon boot so background services stay connected.' -Force | Out-Null
  }
} catch {
  Write-Host "Warning: power/autolock setup skipped ($($_.Exception.Message))."
}

Write-Host @"

Setup complete! Next steps:
  1. Open a new PowerShell 7 (pwsh) window
  2. Sign into Chrome (Google account) & VS Code (Settings Sync)
  3. Launch T3 Code - all authenticated CLIs are picked up automatically
  4. Optional (unattended reboot reconnect for T3 Connect): run 'mise run enable-autologon'
"@ -ForegroundColor Green
