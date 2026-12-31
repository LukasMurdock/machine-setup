# Ultra-Minimal Machine Setup (`mise bootstrap` + `fnox` + 1Password)

Installs `node`, `fnox`, `op`, `opencode`, `codex`, `claude` (Claude Code), `agy` + Antigravity App, `pi` (`pi.dev`), **Google Chrome**, **VS Code**, **T3 Code**, **Rex** (`superlogical.com/rex`), and **Tailscale** on fresh **macOS** and **Windows** machines — with subscription-first auth hydration via `fnox` + a read-only 1Password Service Account.

---

## One-Time Setup on Your Main Machine

1. Create a dedicated vault `Dev-Bootstrap` and a read-only Service Account (`Dev-Bootstrap:read_items`), saving the `ops_...` token in your `Personal` vault.
2. Seed your subscription sessions into `Dev-Bootstrap`:
   - **OpenCode, Codex, Pi:** run `mise run auth-backup` (snapshots `opencode auth export`, `~/.codex/auth.json`, and `~/.pi/agent/auth.json` into `Dev-Bootstrap` using interactive Touch ID — nothing printed to terminal).
   - **Claude Max/Pro:** run `claude setup-token` once to generate a 1-year subscription OAuth token, and save it in `Dev-Bootstrap` under item `Claude`, field `oauth-token` (loaded automatically as `CLAUDE_CODE_OAUTH_TOKEN`).
   - **Optional:** add `Tailscale` → `auth-key` (reusable Tailscale auth key) and `GitHub` → `mise-pat` (avoids 60 req/hr GitHub API limits during installs).

> **Why this stays subscription-safe:** `fnox.toml` never exports `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in your default shell, so Claude Code and Codex always use your subscription instead of billing API credits. The JSON session bundles live in `[profiles.bootstrap.secrets]` so they are only fetched on demand during `mise run auth`.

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

# 4. Open a new shell, set your 1P Service Account token, and hydrate all logins
export OP_SERVICE_ACCOUNT_TOKEN="ops_..."
mise run auth
```

## Fresh Windows Setup (PowerShell)

```powershell
# 1. Install Git + mise
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
irm https://mise.run/powershell | iex

# 2. Open a NEW PowerShell window, then adopt & bootstrap everything
mise bootstrap --adopt LukasMurdock/machine-setup

# 3. Copy fnox config + activate mise & fnox in PowerShell $PROFILE
New-Item -ItemType Directory -Force "$env:USERPROFILE\AppData\Local\fnox" | Out-Null
Copy-Item "$env:USERPROFILE\.config\mise\fnox.toml" "$env:USERPROFILE\AppData\Local\fnox\config.toml"
if (!(Test-Path $PROFILE)) { New-Item -Type File -Force $PROFILE | Out-Null }
Add-Content $PROFILE "`n(& mise activate pwsh) | Out-String | Invoke-Expression"
Add-Content $PROFILE "`n(& fnox activate pwsh) | Out-String | Invoke-Expression"

# 4. Persist your 1P Service Account token (User env) & hydrate all logins
[Environment]::SetEnvironmentVariable("OP_SERVICE_ACCOUNT_TOKEN", "ops_...", "User")
# Open a NEW PowerShell window, then:
mise run auth-win

# 5. Optional: install Rex Server on Windows (requires elevated/Admin PowerShell)
mise run install-rex-win
```

### The Only Remaining Clicks on a New Machine
1. Sign into **Chrome** (Google account) → syncs browser + makes `agy login` a 1-click Google OAuth approval.
2. Sign into **VS Code** → pulls Settings Sync (extensions, keybindings, settings).
3. Launch **T3 Code** → automatically picks up `opencode`, `claude`, `codex`, `pi`, and `agy`.

*(Note: OAuth refresh tokens for Codex/Pi can occasionally rotate if used concurrently across machines — if that happens, `mise run auth` automatically falls back to `codex login`, or run `/login` in `pi`.)*

---

## Day-2 Commands

| Action | Command |
|---|---|
| Preview what bootstrap would change | `mise bootstrap --dry-run` |
| Re-sync everything after editing `config.toml` | `mise bootstrap` |
| Refresh `Dev-Bootstrap` with latest local auth bundles | `mise run auth-backup` |
| Upgrade all CLIs & Node | `mise upgrade` |
| Upgrade GUI apps | `mise bootstrap packages upgrade` |
| Run a tool with raw API keys instead of subscription | `fnox -P api exec -- pi` |
| Verify all binaries are on `PATH` | `mise run doctor` |
