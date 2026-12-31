# One-command fresh Windows setup for LukasMurdock/machine-setup
# Compatible with built-in Windows PowerShell 5.1 and PowerShell 7+
# Usage:
#   irm https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.ps1 | iex
# Non-interactive with 1Password Service Account:
#   $env:OP_SERVICE_ACCOUNT_TOKEN = "ops_..."; irm https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.ps1 | iex

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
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

# 7. Optional 1Password Service Account token (env var, saved User env, or secure prompt)
if (-not $env:OP_SERVICE_ACCOUNT_TOKEN) {
  $saved = [Environment]::GetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN', 'User')
  if ($saved) { $env:OP_SERVICE_ACCOUNT_TOKEN = $saved }
}

if (-not $env:OP_SERVICE_ACCOUNT_TOKEN) {
  try {
    $sec = Read-Host -Prompt "`nPaste OP_SERVICE_ACCOUNT_TOKEN for Dev-Bootstrap (or press Enter to skip)" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    if ($plain) {
      $env:OP_SERVICE_ACCOUNT_TOKEN = $plain
    }
  } catch {
    # Non-interactive host; continue cleanly
  }
}

if ($env:OP_SERVICE_ACCOUNT_TOKEN) {
  [Environment]::SetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN', $env:OP_SERVICE_ACCOUNT_TOKEN, 'User')
  Write-Step 'Hydrating subscription sessions via fnox + 1Password...'
  mise run auth-win
} else {
  Write-Step 'Skipped auth hydration (no OP_SERVICE_ACCOUNT_TOKEN). Set it later and run: mise run auth-win'
}

Write-Host @"

Setup complete! Next steps:
  1. Open a new PowerShell 7 (pwsh) window
  2. Sign into Chrome (Google account) & VS Code (Settings Sync)
  3. Launch T3 Code — all authenticated CLIs are picked up automatically
  4. Optional: in an Admin PowerShell, run 'mise run install-rex-win' for Rex Server
"@ -ForegroundColor Green
