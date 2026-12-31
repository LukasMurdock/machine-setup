# Ultra-Minimal Machine Setup (`mise bootstrap` + `fnox` + 1Password)

Installs `node`, `fnox`, `op`, `opencode`, `codex`, `claude` (Claude Code), `agy` + Antigravity App, `pi` (`pi.dev`), **Google Chrome**, **VS Code**, **T3 Code**, **Rex** (`superlogical.com/rex`), and **Tailscale** on fresh **macOS** and **Windows** machines.

---

## One-Time 1Password Setup (2 minutes)

1. In 1Password, create a **dedicated vault** named `Dev-Bootstrap` (never grant a Service Account access to your Personal vault).
2. Create a **1Password Service Account** with **Read-only** access to `Dev-Bootstrap` and save the `ops_...` token somewhere safe.
3. Add only the items you actually use to `Dev-Bootstrap`:
   - `GitHub` → field `mise-pat` (optional, avoids 60 req/hr GitHub rate limits during install)
   - `OpenCode` → field `api-key` (for `OPENCODE_API_KEY` / OpenCode Go & Zen)
   - `OpenCode` → field `auth-export-json` *(optional: paste output of `opencode auth export` from an existing machine)*
   - `Anthropic` → field `api-key` *(optional, used in `api` profile for `pi` / API-mode)*
   - `OpenAI` → field `api-key` *(optional, used in `api` profile for `pi` / API-mode)*
   - `Google` → field `gemini-api-key` *(optional, for `pi` / Gemini API)*
   - `Tailscale` → field `auth-key` *(optional: reusable Tailscale auth key for unattended `tailscale up`)*

---

## Fresh macOS Setup

```bash
# 1. Install mise (no Homebrew needed!)
curl https://mise.run | sh
export PATH="$HOME/.local/bin:$PATH"

# 2. Adopt this repo into ~/.config/mise and install everything
mise bootstrap --adopt LukasMurdock/machine-setup

# 3. Copy fnox config + activate fnox in ~/.zshrc
mkdir -p ~/.config/fnox && cp ~/.config/mise/fnox.toml ~/.config/fnox/config.toml
grep -qxF 'eval "$(fnox activate zsh)"' ~/.zshrc || echo 'eval "$(fnox activate zsh)"' >> ~/.zshrc

# 4. Open a new shell, set your 1P Service Account token (or sign into 1P app), and authenticate
export OP_SERVICE_ACCOUNT_TOKEN="ops_..."   # add to ~/.zshrc.local (gitignored) or macOS Keychain
mise run auth
```

## Fresh Windows Setup (PowerShell)

```powershell
# 1. Install mise (+ Git if missing, since --adopt uses git)
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
irm https://mise.run/powershell | iex

# 2. Open a NEW PowerShell window, then adopt & bootstrap everything
mise bootstrap --adopt LukasMurdock/machine-setup

# 3. Copy fnox config + activate mise & fnox in PowerShell $PROFILE
#    (mise_shell_activate handles zsh/bash/fish; PowerShell needs one line in $PROFILE)
New-Item -ItemType Directory -Force "$env:USERPROFILE\AppData\Local\fnox" | Out-Null
Copy-Item "$env:USERPROFILE\.config\mise\fnox.toml" "$env:USERPROFILE\AppData\Local\fnox\config.toml"
if (!(Test-Path $PROFILE)) { New-Item -Type File -Force $PROFILE | Out-Null }
Add-Content $PROFILE "`n(& mise activate pwsh) | Out-String | Invoke-Expression"
Add-Content $PROFILE "`n(& fnox activate pwsh) | Out-String | Invoke-Expression"

# 4. Persist your 1P Service Account token (User env) & authenticate
[Environment]::SetEnvironmentVariable("OP_SERVICE_ACCOUNT_TOKEN", "ops_...", "User")
# Open a NEW PowerShell window, then:
mise run auth-win

# 5. Optional: install Rex Server on Windows (requires elevated/Admin PowerShell for custom WinGet source)
mise run install-rex-win
```

---

## Day-2 Commands

| Action | Command |
|---|---|
| Preview what bootstrap would change | `mise bootstrap --dry-run` |
| Re-sync everything after editing `config.toml` | `mise bootstrap` |
| Upgrade all CLIs & Node | `mise upgrade` |
| Upgrade GUI apps (T3 Code, Antigravity) | `mise bootstrap packages upgrade` |
| Run a tool with raw API keys instead of subscription | `fnox -P api exec -- pi` |
| Verify all binaries are on `PATH` | `mise run doctor` |
