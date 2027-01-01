# Ultra-Minimal Machine Setup (`mise bootstrap` + `fnox` + 1Password)

One-command fresh setup for **macOS** and **Windows** — installs `node`, `fnox`, `op`, `gh`, `opencode`, `codex`, `claude` (Claude Code), `agy` + Antigravity App, `pi` (`pi.dev`), **Google Chrome**, **VS Code**, **T3 Code**, **Rex** (`superlogical.com/rex`), and **Tailscale**, then hydrates your subscription logins via `fnox` + a read-only 1Password Service Account.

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
1. **Pair T3 Code over Tailscale HTTPS** (scan the QR code printed at the end of setup on your iPhone, or open the pairing URL on your Mac — unlimited machines, zero T3 Connect relay cap, persists across reboots via Tailscale Serve).
2. Sign into **Chrome** (Google account) → syncs browser + makes `agy login` a 1-click Google OAuth approval.
3. Sign into **VS Code** → pulls Settings Sync (extensions, keybindings, settings).

---

## Refreshing Your Stored Sessions (Main Machine)

- **OpenCode, Codex, Pi:** run `mise run auth-backup` (uses interactive Touch ID to update `Dev-Bootstrap`; Service Account stays read-only).
- **Claude Max/Pro:** run `claude setup-token` once to mint a 1-year subscription OAuth token and save it in `Dev-Bootstrap` → item `Claude` → field `oauth-token` (loaded automatically as `CLAUDE_CODE_OAUTH_TOKEN`).
- **Optional (zero-click Tailscale join — recommended):**
  - **Never expires (best):** Create a Tailscale **OAuth client** (`https://login.tailscale.com/admin/settings/oauth`, scope `Auth Keys: Write`, tag `tag:workstation` with `"tag:workstation": ["autogroup:admin"]` in ACL `tagOwners`) and save the `tskey-client-...` secret in `Dev-Bootstrap` → item `Tailscale` → field `auth-key` *(optional field `tags`, defaults to `tag:workstation`)*.
  - **Or 90-day quick key:** Save a reusable `tskey-auth-...` key in `Dev-Bootstrap/Tailscale` → `auth-key`.
  - On Windows, `hydrate-auth.mjs` automatically passes `--unattended` so Tailscale stays connected across reboots for remote Rex/SSH access.
- **T3 Connect:** email stored in `Dev-Bootstrap` → item `T3` → field `email` (keeps your email out of this public repo; `hydrate-auth.mjs` automatically runs `t3 connect --for <email>` and installs/starts the T3 background service).
- **Optional:** add `GitHub/mise-pat` (avoids 60 req/hr GitHub API limits) and `GitHub/gh-token` (silently signs in `gh` for T3 Code PR lookups).

> **Subscription-safe by design:** `fnox.toml` never exports `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in your default shell, so Claude Code and Codex always use your subscription instead of billing API credits. JSON auth bundles live in `[profiles.bootstrap.secrets]` and are only fetched on demand during `mise run auth`.

---

## Connecting Machines with Rex + SSH + Tailscale

- **Post-quantum dual-key SSH (zero `<384`-bit curves):**
  - `ssh-mldsa87-p384` (ML-DSA-87 + NIST P-384 composite key — active automatically on OpenSSH 10.7+ via Homebrew `openssh` on macOS, and ready on Windows the day Win32-OpenSSH 10.7 ships)
  - `ecdsa-sha2-nistp384` (NIST P-384 fallback for Windows `OpenSSH.Server` 9.x/10.4 today)
  - PQ hybrid key exchange (`mlkem768x25519-sha256` / `sntrup761x25519-sha512`) enabled automatically in `~/.ssh/config`.
- **Automatic Windows inbound SSH:** `setup.ps1` installs & starts Windows `OpenSSH.Server`, sets `pwsh.exe` as default shell, and writes [ssh/authorized_keys](ssh/authorized_keys) into both `~\.ssh\authorized_keys` and `C:\ProgramData\ssh\administrators_authorized_keys` (with locked-down `icacls` permissions) inside the same single UAC prompt as Rex Server.
- **Connect from your Mac (or any hydrated machine):**
  ```bash
  rex hosts add win-pc ssh://<win-user>@<tailscale-hostname>
  ```

---

## Day-2 Commands

| Action | Command |
|---|---|
| Preview what bootstrap would change | `mise bootstrap --dry-run` |
| Re-sync everything after editing `config.toml` | `mise bootstrap --update` |
| Beam `OP_SERVICE_ACCOUNT_TOKEN` from phone (QR) or clipboard | `mise run receive-token` |
| Refresh `Dev-Bootstrap` with latest local auth bundles | `mise run auth-backup` |
| Re-hydrate logins on a machine | `mise run auth` *(macOS)* / `mise run auth-win` *(Windows)* |
| Sync `LukasMurdock/ai` prompts into T3 `:name` shortcuts & agent skills | `mise run sync-ai` |
| Enable unattended reboot reconnect (AC no-sleep + auto-lock + Autologon) | `mise run enable-autologon` *(Windows)* |
| Upgrade all CLIs & Node | `mise upgrade` |
| Upgrade GUI apps | `mise bootstrap packages upgrade` |
| Run a tool with raw API keys instead of subscription | `fnox -P api exec -- pi` |
| Verify all binaries are on `PATH` | `mise run doctor` |
