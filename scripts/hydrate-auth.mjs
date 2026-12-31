#!/usr/bin/env node
// Cross-platform (macOS + Windows) silent auth hydrator for LukasMurdock/machine-setup.
// Reads directly from your read-only 1Password Service Account (Dev-Bootstrap vault) via `op read`
// (avoiding extra fnox config/PATH hops during bootstrap) and restores:
//   - OpenCode (all accounts via `opencode auth import --standalone`)
//   - Codex (~/.codex/auth.json)
//   - Pi (~/.pi/agent/auth.json)
//   - Tailscale (optional TAILSCALE_AUTHKEY)
//   - Claude Code status (via CLAUDE_CODE_OAUTH_TOKEN)
// Never prompts for interactive browser logins.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const IS_WIN = process.platform === "win32";
const HOME = os.homedir();
const MISE_DIR = path.join(HOME, ".config", "mise");
const SECRETS_FILE = path.join(MISE_DIR, "secrets.env");

function clean(s) {
  return (s || "").trim().replace(/^["']|["']$/g, "").trim();
}

// Resolve absolute binary path via `mise which` so Windows never hits .cmd shim / PATH issues
const binCache = new Map();
function resolveBin(name) {
  if (binCache.has(name)) return binCache.get(name);
  const w = spawnSync(IS_WIN ? "mise.exe" : "mise", ["which", name], {
    encoding: "utf8",
    windowsHide: true,
  });
  let resolved = name;
  if (w.status === 0 && w.stdout && w.stdout.trim()) {
    resolved = w.stdout.trim().split(/\r?\n/)[0].trim();
  }
  binCache.set(name, resolved);
  return resolved;
}

function runBin(name, args, opts = {}) {
  const bin = resolveBin(name);
  const useShell = IS_WIN && /\.(cmd|bat)$/i.test(bin);
  return spawnSync(bin, args, {
    encoding: "utf8",
    windowsHide: true,
    shell: useShell,
    ...opts,
  });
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

function opRead(ref, env) {
  const res = runBin("op", ["read", ref], { env });
  if (res.error) {
    return { ok: false, notFound: false, error: `spawn op failed: ${res.error.message}` };
  }
  if (res.status !== 0) {
    const err = (res.stderr || res.stdout || `exit ${res.status}`).trim();
    const notFound = /isn't an item|not found|could not find|does not have a field/i.test(err);
    return { ok: false, notFound, error: err };
  }
  const value = (res.stdout || "").trim();
  return value ? { ok: true, value } : { ok: false, notFound: true, error: "empty" };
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

  const env = { ...process.env, OP_SERVICE_ACCOUNT_TOKEN: token };

  // Preflight: verify `op` works and token can see Dev-Bootstrap
  const vl = runBin("op", ["vault", "list", "--format", "json"], { env });
  if (vl.error || vl.status !== 0) {
    const detail = vl.error ? vl.error.message : (vl.stderr || vl.stdout || `exit ${vl.status}`).trim();
    console.error(`ERROR: 1Password CLI preflight failed (bin=${resolveBin("op")}): ${detail}`);
    process.exit(1);
  }
  try {
    const vaults = JSON.parse(vl.stdout).map((v) => v.name);
    console.log(`1Password connected (vaults: ${vaults.join(", ")})`);
  } catch {}

  // 1. OpenCode — native CLI import into opencode.db using --standalone (works with no daemon running)
  console.log("==> OpenCode");
  const ocBundle = opRead("op://Dev-Bootstrap/OpenCode/auth-export-json", env);
  if (ocBundle.ok) {
    const imp = runBin("opencode", ["auth", "import", "--standalone"], {
      input: ocBundle.value,
      env,
    });
    if (imp.error) {
      console.error(`  FAILED to run opencode (${resolveBin("opencode")}): ${imp.error.message}`);
    } else if (imp.status === 0) {
      const summary = (imp.stderr || imp.stdout || "Imported credentials").trim();
      console.log(`  ${summary}`);
      const lst = runBin("opencode", ["auth", "list", "--standalone"], { env });
      if (lst.status === 0 && lst.stdout.trim()) {
        for (const line of lst.stdout.trim().split(/\r?\n/)) {
          console.log(`    ${line}`);
        }
      }
    } else {
      console.error(`  FAILED opencode auth import (${imp.status}): ${(imp.stderr || imp.stdout || "").trim()}`);
    }
  } else if (!ocBundle.notFound) {
    console.error(`  ERROR reading Dev-Bootstrap/OpenCode/auth-export-json: ${ocBundle.error}`);
  } else {
    const ocKey = opRead("op://Dev-Bootstrap/OpenCode/api-key", env);
    if (ocKey.ok) {
      console.log("  ready via OPENCODE_API_KEY (fnox)");
    } else {
      console.log("  no OpenCode/auth-export-json or OpenCode/api-key in Dev-Bootstrap (skipped)");
    }
  }

  // 2. Codex (~/.codex/auth.json)
  console.log("==> Codex");
  const codexPath = path.join(HOME, ".codex", "auth.json");
  if (fs.existsSync(codexPath) && fs.statSync(codexPath).size > 0) {
    console.log("  ~/.codex/auth.json already present");
  } else {
    const codexAuth = opRead("op://Dev-Bootstrap/Codex/auth-json", env);
    if (codexAuth.ok) {
      writeSecretFile(codexPath, codexAuth.value);
      console.log("  restored ~/.codex/auth.json from Dev-Bootstrap");
    } else if (!codexAuth.notFound) {
      console.error(`  ERROR reading Dev-Bootstrap/Codex/auth-json: ${codexAuth.error}`);
    } else {
      console.log("  no Codex/auth-json in Dev-Bootstrap (skipped)");
    }
  }

  // 3. Pi (~/.pi/agent/auth.json)
  console.log("==> Pi (pi.dev)");
  const piPath = path.join(HOME, ".pi", "agent", "auth.json");
  if (fs.existsSync(piPath) && fs.statSync(piPath).size > 0) {
    console.log("  ~/.pi/agent/auth.json already present");
  } else {
    const piAuth = opRead("op://Dev-Bootstrap/Pi/auth-json", env);
    if (piAuth.ok) {
      writeSecretFile(piPath, piAuth.value);
      console.log("  restored ~/.pi/agent/auth.json from Dev-Bootstrap");
    } else if (!piAuth.notFound) {
      console.error(`  ERROR reading Dev-Bootstrap/Pi/auth-json: ${piAuth.error}`);
    } else {
      console.log("  no Pi/auth-json in Dev-Bootstrap (skipped)");
    }
  }

  // 4. Claude Code (via CLAUDE_CODE_OAUTH_TOKEN from Dev-Bootstrap/Claude/oauth-token)
  console.log("==> Claude Code");
  const claudeTok = opRead("op://Dev-Bootstrap/Claude/oauth-token", env);
  if (claudeTok.ok) {
    console.log("  ready via CLAUDE_CODE_OAUTH_TOKEN (loaded by fnox)");
  } else {
    const st = runBin("claude", ["auth", "status"]);
    if (st.status === 0) {
      console.log("  already signed in");
    } else {
      console.log("  not configured (optional: run 'claude setup-token' on your main Mac and save to Dev-Bootstrap/Claude)");
    }
  }

  // 5. Tailscale (only if Tailscale/auth-key is present in Dev-Bootstrap)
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
    const tsKey = opRead("op://Dev-Bootstrap/Tailscale/auth-key", env);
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
