# Ultra-Minimal Machine Setup (`mise bootstrap` + `fnox` + 1Password)

One-command fresh setup for **macOS** and **Windows** — installs `node`, `fnox`, `op`, `opencode`, `codex`, `claude` (Claude Code), `agy` + Antigravity App, `pi` (`pi.dev`), **Google Chrome**, **VS Code**, **T3 Code**, **Rex** (`superlogical.com/rex`), and **Tailscale**, then hydrates your subscription logins via `fnox` + a read-only 1Password Service Account.

---

## One-Command Fresh Setup

### macOS
```bash
curl -fsSL https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.sh | sh
```

### Windows (PowerShell)
```powershell
irm https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.ps1 | iex
```

Both scripts are **idempotent** (safe to re-run anytime), install `mise` automatically (no Homebrew needed on macOS), adopt this repo into `~/.config/mise`, wire up `fnox`, print a **one-time E2EE QR code** (via a temporary Cloudflare Quick Tunnel) so you can beam your `OP_SERVICE_ACCOUNT_TOKEN` straight from your iPhone's 1Password with zero typing, and hydrate your subscription logins.

*Skip auth completely (install software & CLIs only):*
```bash
SKIP_AUTH=1 curl -fsSL https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.sh | sh
```
```powershell
$env:SKIP_AUTH = "1"; irm https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.ps1 | iex
```

`mise run auth` / `auth-win` is **100% silent and never forces browser logins** — it restores whatever sessions exist in `Dev-Bootstrap` (`OpenCode`, `Codex`, `Pi`, `Claude`, `Tailscale`) and skips anything missing without interrupting setup.

---

## Remaining Manual Clicks (~60 seconds)
1. Sign into **Chrome** (Google account) → syncs browser + makes `agy login` a 1-click Google OAuth approval.
2. Sign into **VS Code** → pulls Settings Sync (extensions, keybindings, settings).
3. Launch **T3 Code** → automatically picks up `opencode`, `claude`, `codex`, `pi`, and `agy`.
4. *(Windows only, optional)* Open an Admin PowerShell and run `mise run install-rex-win` for Rex Server.

---

## Refreshing Your Stored Sessions (Main Machine)

- **OpenCode, Codex, Pi:** run `mise run auth-backup` (uses interactive Touch ID to update `Dev-Bootstrap`; Service Account stays read-only).
- **Claude Max/Pro:** run `claude setup-token` once to mint a 1-year subscription OAuth token and save it in `Dev-Bootstrap` → item `Claude` → field `oauth-token` (loaded automatically as `CLAUDE_CODE_OAUTH_TOKEN`).
- **Optional:** add `Tailscale/auth-key` (reusable auth key for unattended `tailscale up`) and `GitHub/mise-pat` (avoids 60 req/hr GitHub API limits).

> **Subscription-safe by design:** `fnox.toml` never exports `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in your default shell, so Claude Code and Codex always use your subscription instead of billing API credits. JSON auth bundles live in `[profiles.bootstrap.secrets]` and are only fetched on demand during `mise run auth`.

---

## Day-2 Commands

| Action | Command |
|---|---|
| Preview what bootstrap would change | `mise bootstrap --dry-run` |
| Re-sync everything after editing `config.toml` | `mise bootstrap --update` |
| Beam `OP_SERVICE_ACCOUNT_TOKEN` from phone (QR) or clipboard | `mise run receive-token` |
| Refresh `Dev-Bootstrap` with latest local auth bundles | `mise run auth-backup` |
| Re-hydrate logins on a machine | `mise run auth` *(macOS)* / `mise run auth-win` *(Windows)* |
| Upgrade all CLIs & Node | `mise upgrade` |
| Upgrade GUI apps | `mise bootstrap packages upgrade` |
| Run a tool with raw API keys instead of subscription | `fnox -P api exec -- pi` |
| Verify all binaries are on `PATH` | `mise run doctor` |
