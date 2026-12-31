#!/usr/bin/env node
// Cross-platform (macOS + Windows) silent auth hydrator for LukasMurdock/machine-setup.
// Uses fnox + read-only 1Password Service Account (Dev-Bootstrap) to restore:
//   - OpenCode (all accounts via `opencode auth import --standalone`)
//   - Codex (~/.codex/auth.json)
//   - Pi (~/.pi/agent/auth.json)
//   - Tailscale (optional TAILSCALE_AUTHKEY)
//   - Claude Code status check (via CLAUDE_CODE_OAUTH_TOKEN from fnox)
// Never prompts for interactive browser logins.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const IS_WIN = process.platform === "win32";
const HOME = os.homedir();
const MISE_DIR = path.join(HOME, ".config", "mise");
const FNOX_CONFIG = process.env.FNOX_BOOTSTRAP_CONFIG || path.join(MISE_DIR, "fnox.toml");
const SECRETS_FILE = path.join(MISE_DIR, "secrets.env");

function clean(s) {
  return (s || "").trim().replace(/^["']|["']$/g, "").trim();
}

function getServiceAccountToken() {
  if (process.env.OP_SERVICE_ACCOUNT_TOKEN) return clean(process.env.OP_SERVICE_ACCOUNT_TOKEN);
  if (process.env.FNOX_OP_SERVICE_ACCOUNT_TOKEN) return clean(process.env.FNOX_OP_SERVICE_ACCOUNT_TOKEN);
  if (IS_WIN) {
    const res = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", "[Environment]::GetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN','User')"],
      { encoding: "utf8", windowsHide: true }
    );
    return clean(res.stdout);
  }
  if (fs.existsSync(SECRETS_FILE)) {
    const m = fs.readFileSync(SECRETS_FILE, "utf8").match(/OP_SERVICE_ACCOUNT_TOKEN=['"]?(ops_[^\s'"]+)/);
    if (m) return clean(m[1]);
  }
  return "";
}

function fnoxGet(key, profile, env) {
  const args = ["-c", FNOX_CONFIG];
  if (profile) args.push("-P", profile);
  args.push("get", key);
  const res = spawnSync("fnox", args, {
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  if (res.status !== 0) {
    return { ok: false, error: (res.stderr || "").trim() };
  }
  const value = (res.stdout || "").trim();
  return value ? { ok: true, value } : { ok: false, error: "empty" };
}

function writeSecretFile(targetPath, contents) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(targetPath, contents, { mode: 0o600 });
  if (!IS_WIN) fs.chmodSync(targetPath, 0o600);
}

function main() {
  const token = getServiceAccountToken();
  if (!token) {
    console.log("No OP_SERVICE_ACCOUNT_TOKEN set — skipping 1Password hydration.");
    console.log("Run anytime later: mise run receive-token && mise run auth");
    return;
  }

  if (!fs.existsSync(FNOX_CONFIG)) {
    console.error(`fnox config not found at ${FNOX_CONFIG}`);
    process.exit(1);
  }

  const env = { ...process.env, OP_SERVICE_ACCOUNT_TOKEN: token };

  // 1. OpenCode — native CLI import into opencode.db using --standalone (works with no daemon running)
  console.log("==> OpenCode");
  const ocBundle = fnoxGet("OPENCODE_AUTH_JSON", "bootstrap", env);
  if (ocBundle.ok) {
    const imp = spawnSync("opencode", ["auth", "import", "--standalone"], {
      input: ocBundle.value,
      encoding: "utf8",
      env,
      windowsHide: true,
    });
    if (imp.status === 0) {
      const summary = (imp.stderr || imp.stdout || "Imported credentials").trim();
      console.log(`  ${summary}`);
      const lst = spawnSync("opencode", ["auth", "list", "--standalone"], {
        encoding: "utf8",
        env,
        windowsHide: true,
      });
      if (lst.status === 0 && lst.stdout.trim()) {
        for (const line of lst.stdout.trim().split(/\r?\n/)) {
          console.log(`    ${line}`);
        }
      }
    } else {
      console.error(`  FAILED opencode auth import (${imp.status}): ${(imp.stderr || imp.stdout || "").trim()}`);
    }
  } else {
    const ocKey = fnoxGet("OPENCODE_API_KEY", null, env);
    if (ocKey.ok) {
      console.log("  ready via OPENCODE_API_KEY (fnox)");
    } else {
      console.log("  no OPENCODE_AUTH_JSON or OPENCODE_API_KEY in Dev-Bootstrap (skipped)");
    }
  }

  // 2. Codex (~/.codex/auth.json)
  console.log("==> Codex");
  const codexPath = path.join(HOME, ".codex", "auth.json");
  if (fs.existsSync(codexPath) && fs.statSync(codexPath).size > 0) {
    console.log("  ~/.codex/auth.json already present");
  } else {
    const codexAuth = fnoxGet("CODEX_AUTH_JSON", "bootstrap", env);
    if (codexAuth.ok) {
      writeSecretFile(codexPath, codexAuth.value);
      console.log("  restored ~/.codex/auth.json from Dev-Bootstrap");
    } else {
      console.log("  no CODEX_AUTH_JSON in Dev-Bootstrap (skipped)");
    }
  }

  // 3. Pi (~/.pi/agent/auth.json)
  console.log("==> Pi (pi.dev)");
  const piPath = path.join(HOME, ".pi", "agent", "auth.json");
  if (fs.existsSync(piPath) && fs.statSync(piPath).size > 0) {
    console.log("  ~/.pi/agent/auth.json already present");
  } else {
    const piAuth = fnoxGet("PI_AUTH_JSON", "bootstrap", env);
    if (piAuth.ok) {
      writeSecretFile(piPath, piAuth.value);
      console.log("  restored ~/.pi/agent/auth.json from Dev-Bootstrap");
    } else {
      console.log("  no PI_AUTH_JSON in Dev-Bootstrap (skipped)");
    }
  }

  // 4. Claude Code (via CLAUDE_CODE_OAUTH_TOKEN from fnox)
  console.log("==> Claude Code");
  const claudeTok = fnoxGet("CLAUDE_CODE_OAUTH_TOKEN", null, env);
  if (claudeTok.ok) {
    console.log("  ready via CLAUDE_CODE_OAUTH_TOKEN (fnox)");
  } else {
    const st = spawnSync("claude", ["auth", "status"], { encoding: "utf8", windowsHide: true });
    if (st.status === 0) {
      console.log("  already signed in");
    } else {
      console.log("  not configured (optional: run 'claude setup-token' on your main Mac and save to Dev-Bootstrap/Claude)");
    }
  }

  // 5. Tailscale (only if TAILSCALE_AUTHKEY is present in Dev-Bootstrap)
  console.log("==> Tailscale");
  const tsBin = IS_WIN
    ? "tailscale"
    : fs.existsSync("/Applications/Tailscale.app/Contents/MacOS/Tailscale")
      ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
      : "tailscale";
  const tsStatus = spawnSync(tsBin, ["status"], { encoding: "utf8", windowsHide: true });
  if (tsStatus.status === 0) {
    console.log("  connected");
  } else {
    const tsKey = fnoxGet("TAILSCALE_AUTHKEY", "bootstrap", env);
    if (tsKey.ok) {
      const up = spawnSync(tsBin, ["up", `--auth-key=${tsKey.value}`], {
        encoding: "utf8",
        windowsHide: true,
      });
      if (up.status === 0) console.log("  connected via TAILSCALE_AUTHKEY");
      else console.log(`  tailscale up skipped (${(up.stderr || up.stdout || "").trim()})`);
    } else {
      console.log("  skipped (sign in via Tailscale app anytime)");
    }
  }

  console.log("\nDone! Zero browser prompts — launch T3 Code or any CLI directly.");
}

main();
