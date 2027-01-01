#!/usr/bin/env node
// Cross-platform (macOS + Windows) silent auth hydrator for LukasMurdock/machine-setup.
// Reads directly from your read-only 1Password Service Account (Dev-Bootstrap vault) via `op read`
// (avoiding extra fnox config/PATH hops during bootstrap) and restores:
//   - OpenCode (all accounts via `opencode auth import --standalone`)
//   - Codex (~/.codex/auth.json)
//   - Pi (~/.pi/agent/auth.json)
//   - SSH dual keys (ssh-mldsa87-p384 + ecdsa-sha2-nistp384), PQ-hybrid ~/.ssh/config & Git SSH rewrite
//   - GitHub CLI (`gh`, optional Dev-Bootstrap/GitHub/gh-token)
//   - Tailscale (optional TAILSCALE_AUTHKEY)
//   - T3 Connect (non-blocking `t3 connect --for <email>` + background service)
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

function resolveGitBin() {
  if (IS_WIN && fs.existsSync("C:\\Program Files\\Git\\cmd\\git.exe")) return "C:\\Program Files\\Git\\cmd\\git.exe";
  return IS_WIN ? "git.exe" : "git";
}

function configureGitForNonInteractiveSsh(hasSshKeys) {
  const gitBin = resolveGitBin();
  const applied = [];

  if (hasSshKeys) {
    const rewrite = spawnSync(
      gitBin,
      ["config", "--global", "url.git@github.com:.insteadOf", "https://github.com/"],
      { encoding: "utf8", windowsHide: true }
    );
    if (rewrite.status === 0) {
      applied.push("https://github.com/ -> git@github.com:");
    } else {
      console.error(`  warning setting git SSH rewrite: ${(rewrite.stderr || rewrite.error?.message || "").trim()}`);
    }
  }

  // Prevent Windows Git Credential Manager / background git commands from hanging on hidden GUI prompts
  if (IS_WIN || hasSshKeys) {
    const nonInteractive = spawnSync(
      gitBin,
      ["config", "--global", "credential.interactive", "never"],
      { encoding: "utf8", windowsHide: true }
    );
    if (nonInteractive.status === 0) {
      applied.push("credential.interactive=never");
    } else {
      console.error(
        `  warning setting git credential.interactive: ${(nonInteractive.stderr || nonInteractive.error?.message || "").trim()}`
      );
    }
  }

  return applied;
}

function resolveSshBin() {
  if (IS_WIN && fs.existsSync("C:\\Program Files\\OpenSSH\\ssh.exe")) return "C:\\Program Files\\OpenSSH\\ssh.exe";
  if (!IS_WIN && fs.existsSync("/opt/homebrew/bin/ssh")) return "/opt/homebrew/bin/ssh";
  if (!IS_WIN && fs.existsSync("/usr/local/bin/ssh")) return "/usr/local/bin/ssh";
  return IS_WIN ? "ssh.exe" : "ssh";
}

function resolveT3Bin() {
  const candidates = IS_WIN
    ? [
        path.join(HOME, ".local", "bin", "t3.cmd"),
        path.join(HOME, ".local", "bin", "t3.exe"),
        path.join(HOME, ".t3", "bin", "t3.cmd"),
        path.join(HOME, ".t3", "bin", "t3.exe"),
        "t3.cmd",
        "t3.exe",
      ]
    : [path.join(HOME, ".local", "bin", "t3"), path.join(HOME, ".t3", "bin", "t3"), "t3"];
  for (const c of candidates) {
    if (path.isAbsolute(c)) {
      if (fs.existsSync(c)) return c;
    } else {
      return c;
    }
  }
  return "t3";
}

function configureSshClient(sshDir) {
  const sshBin = resolveSshBin();
  const keysRes = spawnSync(sshBin, ["-Q", "key"], { encoding: "utf8", windowsHide: true });
  const kexRes = spawnSync(sshBin, ["-Q", "kex"], { encoding: "utf8", windowsHide: true });
  const supportedKeys = new Set((keysRes.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const supportedKex = new Set((kexRes.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

  const idLines = [];
  if (supportedKeys.has("ssh-mldsa87-p384") && fs.existsSync(path.join(sshDir, "id_mldsa87_p384"))) {
    idLines.push("  IdentityFile ~/.ssh/id_mldsa87_p384");
  }
  if (fs.existsSync(path.join(sshDir, "id_ecdsa_p384"))) {
    idLines.push("  IdentityFile ~/.ssh/id_ecdsa_p384");
  }
  if (idLines.length === 0) return;

  const preferredKex = [
    "mlkem768x25519-sha256",
    "sntrup761x25519-sha512",
    "sntrup761x25519-sha512@openssh.com",
    "ecdh-sha2-nistp384",
    "ecdh-sha2-nistp521",
  ].filter((alg) => supportedKex.has(alg));

  const begin = "# BEGIN machine-setup";
  const end = "# END machine-setup";
  const blockLines = [
    begin,
    "Host github.com",
    "  StrictHostKeyChecking accept-new",
    "Host *",
    ...idLines,
  ];
  if (preferredKex.length > 0) {
    blockLines.push(`  KexAlgorithms ${preferredKex.join(",")}`);
  }
  blockLines.push("  AddKeysToAgent yes");
  blockLines.push(end);
  const block = blockLines.join("\n") + "\n";

  const cfgPath = path.join(sshDir, "config");
  let existing = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, "utf8") : "";
  const re = new RegExp(`${begin}[\\s\\S]*?${end}\\r?\\n?`, "m");
  if (re.test(existing)) {
    existing = existing.replace(re, block);
  } else {
    existing = existing.trimEnd() ? `${existing.trimEnd()}\n\n${block}` : block;
  }
  writeSecretFile(cfgPath, existing);
  return { mldsaActive: supportedKeys.has("ssh-mldsa87-p384"), kex: preferredKex[0] || "default" };
}

function ensureT3ProvidersEnabled() {
  const t3SettingsPath = path.join(HOME, ".t3", "userdata", "settings.json");
  let changed = false;
  try {
    fs.mkdirSync(path.dirname(t3SettingsPath), { recursive: true });
    const cfg = fs.existsSync(t3SettingsPath) ? JSON.parse(fs.readFileSync(t3SettingsPath, "utf8")) : {};
    cfg.providerInstances = cfg.providerInstances || {};
    const desiredProviders = {
      opencode: { driver: "opencode", displayName: "OpenCode", enabled: true },
      pi: { driver: "pi", displayName: "Pi", enabled: true },
      antigravity: { driver: "antigravity", displayName: "Antigravity", enabled: true },
    };
    for (const [id, spec] of Object.entries(desiredProviders)) {
      if (!cfg.providerInstances[id]) {
        cfg.providerInstances[id] = spec;
        changed = true;
      } else if (cfg.providerInstances[id].enabled === false) {
        cfg.providerInstances[id].enabled = true;
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(t3SettingsPath, JSON.stringify(cfg, null, 2) + "\n");
      console.log("  enabled opencode, pi, and antigravity in ~/.t3/userdata/settings.json");
    } else {
      console.log("  providers already enabled in ~/.t3/userdata/settings.json");
    }
  } catch (err) {
    console.error(`  warning updating ${t3SettingsPath}: ${err.message}`);
  }
  return changed;
}

function main() {
  // Always enable installed T3 Code providers even if 1Password auth is skipped
  console.log("==> T3 Code Providers");
  const t3SettingsChanged = ensureT3ProvidersEnabled();
  const t3Bin = resolveT3Bin();
  const t3UseShell = IS_WIN && /\.(cmd|bat)$/i.test(t3Bin);

  const token = getServiceAccountToken();
  if (!token) {
    if (t3SettingsChanged) {
      spawnSync(t3Bin, ["service", "restart"], { encoding: "utf8", windowsHide: true, shell: t3UseShell });
    }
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

  // 5. SSH dual keys (ML-DSA-87/P-384 + ECDSA P-384) & PQ-hybrid ~/.ssh/config
  console.log("==> SSH (ML-DSA-87/P-384 + P-384)");
  const sshDir = path.join(HOME, ".ssh");
  const keySpecs = [
    ["id_mldsa87_p384", "op://Dev-Bootstrap/SSH/mldsa87-p384-private", "op://Dev-Bootstrap/SSH/mldsa87-p384-public"],
    ["id_ecdsa_p384", "op://Dev-Bootstrap/SSH/ecdsa-p384-private", "op://Dev-Bootstrap/SSH/ecdsa-p384-public"],
  ];
  for (const [name, privRef, pubRef] of keySpecs) {
    const privPath = path.join(sshDir, name);
    const pubPath = path.join(sshDir, `${name}.pub`);
    if (!fs.existsSync(privPath)) {
      const priv = opRead(privRef, env);
      if (priv.ok) {
        writeSecretFile(privPath, priv.value.endsWith("\n") ? priv.value : `${priv.value}\n`);
        console.log(`  restored ~/.ssh/${name} from Dev-Bootstrap/SSH`);
      } else if (!priv.notFound) {
        console.error(`  ERROR reading ${privRef}: ${priv.error}`);
      }
    } else {
      console.log(`  ~/.ssh/${name} already present`);
    }
    if (!fs.existsSync(pubPath)) {
      const pub = opRead(pubRef, env);
      if (pub.ok) {
        writeSecretFile(pubPath, `${pub.value.trim()}\n`);
      }
    }
  }
  // Ensure repo public keys are authorized on Unix hosts too
  const repoAuthKeys = path.join(MISE_DIR, "ssh", "authorized_keys");
  if (!IS_WIN && fs.existsSync(repoAuthKeys)) {
    const authKeysPath = path.join(sshDir, "authorized_keys");
    let current = fs.existsSync(authKeysPath) ? fs.readFileSync(authKeysPath, "utf8") : "";
    let added = 0;
    for (const line of fs.readFileSync(repoAuthKeys, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      if (!current.includes(t)) {
        current = current.trimEnd() ? `${current.trimEnd()}\n${t}\n` : `${t}\n`;
        added++;
      }
    }
    if (added > 0) {
      writeSecretFile(authKeysPath, current);
      console.log(`  added ${added} public key(s) to ~/.ssh/authorized_keys`);
    }
  }
  const sshCfg = configureSshClient(sshDir);
  if (sshCfg) {
    console.log(
      `  configured ~/.ssh/config (mldsa87-p384=${sshCfg.mldsaActive ? "active" : "standby/P-384 fallback"}, kex=${sshCfg.kex})`
    );
  }
  const gitApplied = configureGitForNonInteractiveSsh(Boolean(sshCfg));
  if (gitApplied.length > 0) {
    console.log(`  configured git (${gitApplied.join(", ")})`);
  }

  // 5b. GitHub CLI (`gh`) — optional silent login via Dev-Bootstrap/GitHub/gh-token
  console.log("==> GitHub CLI (gh)");
  const ghEnv = { ...env, GH_PROMPT_DISABLED: "1" };
  const ghStatus = runBin("gh", ["auth", "status"], { env: ghEnv });
  if (ghStatus.error) {
    console.log(`  skipped (gh not installed yet: ${ghStatus.error.message})`);
  } else if (ghStatus.status === 0) {
    console.log("  already signed in");
  } else {
    const ghTok = opRead("op://Dev-Bootstrap/GitHub/gh-token", env);
    if (ghTok.ok) {
      const login = runBin(
        "gh",
        ["auth", "login", "--hostname", "github.com", "--with-token"],
        { input: `${ghTok.value}\n`, env: ghEnv }
      );
      if (login.status === 0) {
        runBin("gh", ["config", "set", "git_protocol", "ssh", "--host", "github.com"], { env: ghEnv });
        console.log("  signed in via Dev-Bootstrap/GitHub/gh-token");
      } else {
        console.error(`  gh auth login failed (${login.status}): ${(login.stderr || login.stdout || "").trim()}`);
      }
    } else if (!ghTok.notFound) {
      console.error(`  ERROR reading Dev-Bootstrap/GitHub/gh-token: ${ghTok.error}`);
    } else {
      console.log("  skipped (optional: add GitHub/gh-token to Dev-Bootstrap, or run 'gh auth login')");
    }
  }

  // 6. Tailscale — supports both non-expiring OAuth client secrets (tskey-client-...)
  //    and reusable auth keys (tskey-auth-...) stored in Dev-Bootstrap/Tailscale (field: auth-key)
  console.log("==> Tailscale");
  const tsBin = IS_WIN
    ? fs.existsSync("C:\\Program Files\\Tailscale\\tailscale.exe")
      ? "C:\\Program Files\\Tailscale\\tailscale.exe"
      : "tailscale"
    : fs.existsSync("/Applications/Tailscale.app/Contents/MacOS/Tailscale")
      ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
      : "tailscale";
  const tsStatus = spawnSync(tsBin, ["status"], { encoding: "utf8", windowsHide: true });
  if (tsStatus.status === 0) {
    console.log("  connected");
  } else {
    const tsKey = opRead("op://Dev-Bootstrap/Tailscale/auth-key", env);
    if (tsKey.ok) {
      let authKey = tsKey.value;
      const args = ["up"];
      if (authKey.startsWith("tskey-client-")) {
        // Non-expiring OAuth client secret requires --advertise-tags and ?ephemeral=false
        if (!authKey.includes("?")) authKey += "?ephemeral=false&preauthorized=true";
        const tagRes = opRead("op://Dev-Bootstrap/Tailscale/tags", env);
        const tags = tagRes.ok ? tagRes.value : "tag:workstation";
        args.push(`--advertise-tags=${tags}`);
      }
      args.push(`--auth-key=${authKey}`);
      if (IS_WIN) args.push("--unattended");
      const up = spawnSync(tsBin, args, {
        encoding: "utf8",
        windowsHide: true,
      });
      if (up.status === 0) {
        console.log(`  connected via Dev-Bootstrap/Tailscale${IS_WIN ? " (unattended mode)" : ""}`);
      } else {
        console.error(`  tailscale up failed (${up.status}): ${(up.stderr || up.stdout || "").trim()}`);
      }
    } else if (!tsKey.notFound) {
      console.error(`  ERROR reading Dev-Bootstrap/Tailscale/auth-key: ${tsKey.error}`);
    } else {
      console.log("  skipped (add Tailscale/auth-key to Dev-Bootstrap for zero-click join)");
    }
  }

  // 7. T3 Code remote access — Pure Tailscale HTTPS by default (unlimited machines, no relay).
  //    Set T3_USE_CONNECT=1 to use T3 Connect instead.
  console.log("==> T3 Code (Tailscale HTTPS)");
  const t3Installed = spawnSync(t3Bin, ["service", "install"], {
    encoding: "utf8",
    windowsHide: true,
    shell: t3UseShell,
  });
  if (t3Installed.error) {
    console.log(`  skipped (t3 CLI not found at ${t3Bin}: ${t3Installed.error.message})`);
  } else {
    if (t3SettingsChanged) {
      const restart = spawnSync(t3Bin, ["service", "restart"], {
        encoding: "utf8",
        windowsHide: true,
        shell: t3UseShell,
      });
      if (restart.status === 0) {
        console.log("  restarted t3 background service to load enabled providers");
      }
    }

    if (process.env.T3_USE_CONNECT === "1") {
      const t3EmailRes = process.env.T3_CONNECT_EMAIL
        ? { ok: true, value: clean(process.env.T3_CONNECT_EMAIL) }
        : opRead("op://Dev-Bootstrap/T3/email", env);
      if (t3EmailRes.ok) {
        const conn = spawnSync(t3Bin, ["connect", "--for", t3EmailRes.value], {
          encoding: "utf8",
          windowsHide: true,
          shell: t3UseShell,
        });
        const out = (conn.stdout || conn.stderr || "").trim();
        for (const line of out.split(/\r?\n/)) {
          if (line.trim()) console.log(`  ${line}`);
        }
      }
    } else {
      // Turn off T3 Connect relay and publish directly over persistent Tailscale Serve HTTPS
      spawnSync(t3Bin, ["up", "--no-connect", "--yes"], {
        encoding: "utf8",
        windowsHide: true,
        shell: t3UseShell,
      });
      const tsUp = spawnSync(tsBin, ["status"], { encoding: "utf8", windowsHide: true });
      if (tsUp.status === 0) {
        const pair = spawnSync(t3Bin, ["pair", "--tailscale", "--ttl", "30m"], {
          encoding: "utf8",
          windowsHide: true,
          shell: t3UseShell,
        });
        if (pair.status === 0) {
          console.log("  published over Tailscale HTTPS (scan QR or open pairing URL on Mac/iPhone):");
          for (const line of (pair.stdout || "").split(/\r?\n/)) {
            if (line.trim()) console.log(`  ${line}`);
          }
        } else {
          console.error(`  t3 pair --tailscale failed (${pair.status}): ${(pair.stderr || pair.stdout || "").trim()}`);
        }
      } else {
        console.log("  Tailscale not connected yet — run `t3 pair --tailscale` once Tailscale is up");
      }
    }
  }

  console.log("\nDone! Zero browser prompts — launch T3 Code or any CLI directly.");
}

main();
