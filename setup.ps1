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
    (Join-Path $env:USERPROFILE '.local\bin'),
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

# 4b. Auto-install Rex Server via Superlogical's custom WinGet source (1 UAC prompt if not yet installed)
$rexInstalled = (Have-Cmd 'rex') -or [bool](winget list --id Superlogical.RexServer --exact 2>$null | Select-String 'Superlogical.RexServer')
if (-not $rexInstalled) {
  Write-Step 'Installing Rex Server (approve UAC prompt for custom WinGet source + MSI)...'
  $rexCmd = "if (-not (winget source list --name rex 2>`$null | Select-String 'pkgs.superlogical.com')) { winget source add --name rex --arg https://pkgs.superlogical.com/rex/winget --type Microsoft.Rest --explicit }; winget install --id Superlogical.RexServer --exact --source rex --installer-type msi --accept-package-agreements --accept-source-agreements --disable-interactivity"
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  try {
    if ($isAdmin) {
      Invoke-Expression $rexCmd
    } else {
      $proc = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $rexCmd)
      if ($proc.ExitCode -ne 0) { Write-Host "Rex Server install exited with $($proc.ExitCode) (retry anytime via 'mise run install-rex-win')." }
    }
    Refresh-Path
  } catch {
    Write-Host "Skipped Rex Server (UAC declined or failed; retry anytime via 'mise run install-rex-win')."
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
  Add-LineIfMissing $p '(& mise activate pwsh) | Out-String | Invoke-Expression'
  Add-LineIfMissing $p '(& fnox activate pwsh) | Out-String | Invoke-Expression'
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

if ($env:OP_SERVICE_ACCOUNT_TOKEN) {
  Write-Step 'Hydrating saved sessions via fnox + 1Password (no browser prompts)...'
  mise run auth-win
} else {
  Write-Step 'Skipped auth hydration. Run later anytime: mise run receive-token; mise run auth-win'
}

Write-Host @"

Setup complete! Next steps:
  1. Open a new PowerShell 7 (pwsh) window
  2. Sign into Chrome (Google account) & VS Code (Settings Sync)
  3. Launch T3 Code — all authenticated CLIs are picked up automatically
"@ -ForegroundColor Green
