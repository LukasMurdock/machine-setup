#!/bin/sh
# One-command fresh macOS setup for LukasMurdock/machine-setup
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.sh | sh
# Non-interactive with 1Password Service Account:
#   OP_SERVICE_ACCOUNT_TOKEN="ops_..." curl -fsSL https://raw.githubusercontent.com/LukasMurdock/machine-setup/main/setup.sh | sh

set -eu

REPO="LukasMurdock/machine-setup"
MISE_DIR="$HOME/.config/mise"
FNOX_DIR="$HOME/.config/fnox"
SECRETS_FILE="$MISE_DIR/secrets.env"

log() { printf '\n==> %s\n' "$1"; }

# 1. Ensure Xcode Command Line Tools / git exist on bare macOS
if ! xcrun --find git >/dev/null 2>&1; then
  log "Installing Xcode Command Line Tools (needed for git)..."
  xcode-select --install 2>/dev/null || true
  printf 'Waiting for Xcode Command Line Tools installation to finish'
  until xcrun --find git >/dev/null 2>&1; do
    printf '.'
    sleep 5
  done
  printf '\n'
fi

# 2. Install mise if missing & put it on PATH for this session
export PATH="$HOME/.local/bin:$HOME/.t3/bin:$HOME/.local/share/mise/shims:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v mise >/dev/null 2>&1; then
  log "Installing mise..."
  curl -fsSL https://mise.run | sh
fi

# 3. Adopt repo into ~/.config/mise and bootstrap all packages + CLI tools
log "Bootstrapping packages and CLI tools from $REPO..."
if [ -L "$HOME/.zshrc" ]; then
  # mise-shell-activate refuses to edit symlinked ~/.zshrc; handle activation below
  mise bootstrap --adopt "$REPO" --update --yes --skip mise-shell-activate
else
  mise bootstrap --adopt "$REPO" --update --yes
fi

# 3b. Ensure T3 Code CLI (`t3`) is installed for T3 Connect + background service
if ! command -v t3 >/dev/null 2>&1; then
  log "Installing T3 Code CLI (t3)..."
  curl -fsSL https://t3.codes/install.sh | sh || echo "Warning: t3 CLI install failed (retry: curl -fsSL https://t3.codes/install.sh | sh)"
fi

# 4. Install global fnox config
log "Configuring fnox..."
mkdir -p "$FNOX_DIR"
cp "$MISE_DIR/fnox.toml" "$FNOX_DIR/config.toml"

# 5. Ensure shell startup loads secrets.env (if present), mise, and fnox
ZSHRC="$HOME/.zshrc"
if [ -L "$ZSHRC" ]; then
  ZSHRC="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$ZSHRC")"
fi
touch "$ZSHRC"

append_if_missing() {
  line="$1"
  file="$2"
  grep -qxF "$line" "$file" 2>/dev/null || printf '\n%s\n' "$line" >> "$file"
}

append_if_missing '[ -f "$HOME/.config/mise/secrets.env" ] && . "$HOME/.config/mise/secrets.env"' "$ZSHRC"
append_if_missing 'eval "$(mise activate zsh)"' "$ZSHRC"
append_if_missing 'eval "$(fnox activate zsh)"' "$ZSHRC"

# 6. Optional: hydrate saved sessions via fnox + 1Password (never forces browser logins)
if [ -z "${OP_SERVICE_ACCOUNT_TOKEN:-}" ] && [ -f "$SECRETS_FILE" ]; then
  # shellcheck disable=SC1090
  . "$SECRETS_FILE"
fi

if [ -z "${OP_SERVICE_ACCOUNT_TOKEN:-}" ] && [ -z "${SKIP_AUTH:-}" ]; then
  log "Optional: beam OP_SERVICE_ACCOUNT_TOKEN via QR scan (press Ctrl+C to skip)..."
  mise run receive-token || true
  if [ -f "$SECRETS_FILE" ]; then
    # shellcheck disable=SC1090
    . "$SECRETS_FILE"
  fi
elif [ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]; then
  (umask 077 && printf "export OP_SERVICE_ACCOUNT_TOKEN='%s'\n" "$OP_SERVICE_ACCOUNT_TOKEN" > "$SECRETS_FILE")
fi

if [ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]; then
  log "Hydrating saved sessions via fnox + 1Password (no browser prompts)..."
  mise run auth
else
  log "Skipped auth hydration. Run later anytime: mise run receive-token && mise run auth"
fi

# 7. Final check
log "Verifying installed tools..."
mise run doctor

cat <<'EOF'

Setup complete! Next steps:
  1. Open a new terminal tab (to activate mise + fnox)
  2. Sign into Chrome (Google account) & VS Code (Settings Sync)
  3. Launch T3 Code — all authenticated CLIs are picked up automatically
EOF
