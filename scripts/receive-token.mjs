#!/usr/bin/env node
// Zero-dependency E2EE OP_SERVICE_ACCOUNT_TOKEN receiver for macOS & Windows.
// 1. Checks existing env / saved secrets.env / Windows User env
// 2. Auto-sniffs clipboard (bypasses PowerShell ConHost & macOS MAX_CANON paste limits)
// 3. Otherwise opens a 1-shot loopback HTTP server + Cloudflare Quick Tunnel,
//    prints a scannable terminal QR code with a client-only #fragment AES-256-GCM key,
//    decrypts in RAM, validates via `op user get --me`, persists securely, and kills the tunnel.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";

const IS_WIN = process.platform === "win32";
const MISE_DIR = path.join(os.homedir(), ".config", "mise");
const SECRETS_FILE = path.join(MISE_DIR, "secrets.env");
const TIMEOUT_MS = 5 * 60 * 1000;

// ── Minimal, spec-compliant QR Code encoder (Byte mode, ECC Level L, v1–v10) ──
const QR_EC_CODEWORDS_L = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const QR_NUM_BLOCKS_L = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const QR_ALIGN_POS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(degree) {
  const res = new Uint8Array(degree);
  res[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      res[j] = gfMul(res[j], root);
      if (j + 1 < degree) res[j] ^= res[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return res;
}

function rsRemainder(data, divisor) {
  const res = new Uint8Array(divisor.length);
  for (const b of data) {
    const factor = b ^ res[0];
    res.copyWithin(0, 1);
    res[res.length - 1] = 0;
    for (let i = 0; i < divisor.length; i++) {
      res[i] ^= gfMul(divisor[i], factor);
    }
  }
  return res;
}

function numRawDataModules(ver) {
  let res = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const na = Math.floor(ver / 7) + 2;
    res -= (25 * na - 10) * na - 55;
    if (ver >= 7) res -= 36;
  }
  return res;
}

function encodeQrMatrix(text) {
  const bytes = Buffer.from(text, "utf8");
  let ver = 0;
  for (let v = 1; v <= 10; v++) {
    const totalCw = Math.floor(numRawDataModules(v) / 8);
    const dataCw = totalCw - QR_EC_CODEWORDS_L[v] * QR_NUM_BLOCKS_L[v];
    const ccBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + ccBits + bytes.length * 8;
    if (neededBits <= dataCw * 8) {
      ver = v;
      break;
    }
  }
  if (!ver) throw new Error(`QR payload too long (${bytes.length} bytes)`);

  const size = ver * 4 + 17;
  const totalCw = Math.floor(numRawDataModules(ver) / 8);
  const ecPerBlock = QR_EC_CODEWORDS_L[ver];
  const numBlocks = QR_NUM_BLOCKS_L[ver];
  const dataCw = totalCw - ecPerBlock * numBlocks;

  // Build bit stream: mode 0100 (Byte), length, data, terminator, padding
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < dataCw * 8) {
    pushBits(padBytes[padIdx++ % 2], 8);
  }
  const dataBytes = new Uint8Array(dataCw);
  for (let i = 0; i < dataCw; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
    dataBytes[i] = v;
  }

  // Split into RS blocks & interleave
  const numShortBlocks = numBlocks - (totalCw % numBlocks);
  const shortBlockLen = Math.floor(totalCw / numBlocks);
  const divisor = rsDivisor(ecPerBlock);
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const dLen = shortBlockLen - ecPerBlock + (i < numShortBlocks ? 0 : 1);
    const dat = dataBytes.subarray(offset, offset + dLen);
    offset += dLen;
    const ecc = rsRemainder(dat, divisor);
    blocks.push({ dat, ecc });
  }
  const allCodewords = [];
  const maxDataLen = shortBlockLen - ecPerBlock + (numShortBlocks < numBlocks ? 1 : 0);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) {
      if (i < blk.dat.length) allCodewords.push(blk.dat[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of blocks) allCodewords.push(blk.ecc[i]);
  }

  // Build function-pattern grid
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
  const setFunc = (x, y, dark) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      modules[y][x] = dark ? 1 : 0;
      isFunc[y][x] = 1;
    }
  };

  // Timing patterns
  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }
  // Finder patterns + separators
  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Alignment patterns
  const pos = QR_ALIGN_POS[ver];
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) continue;
      const cx = pos[i], cy = pos[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Reserve format info & version info areas
  const drawFormatBits = (mask) => {
    // ECC L = 01 (bits: 01 << 3 | mask)
    const data = (1 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fmt = ((data << 10) | rem) ^ 0x5412;
    const bit = (i) => ((fmt >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) setFunc(8, i, bit(i));
    setFunc(8, 7, bit(6));
    setFunc(8, 8, bit(7));
    setFunc(7, 8, bit(8));
    for (let i = 9; i < 15; i++) setFunc(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) setFunc(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) setFunc(8, size - 15 + i, bit(i));
    setFunc(8, size - 8, true); // dark module
  };
  drawFormatBits(0);

  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vbits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((vbits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // Place data codewords in zig-zag
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (!isFunc[y][x]) {
          let dark = false;
          if (bitIdx < allCodewords.length * 8) {
            dark = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
          }
          modules[y][x] = dark ? 1 : 0;
          bitIdx++;
        }
      }
    }
  }

  // Apply mask 0 ((x + y) % 2 === 0) — simple, clean, always valid per ISO 18004
  const MASK = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunc[y][x] && (x + y) % 2 === 0) {
        modules[y][x] ^= 1;
      }
    }
  }
  drawFormatBits(MASK);
  return modules;
}

function renderQrTerminal(matrix) {
  const border = 2;
  const n = matrix.length;
  const total = n + border * 2;
  const get = (x, y) => {
    const mx = x - border;
    const my = y - border;
    if (mx < 0 || my < 0 || mx >= n || my >= n) return 0; // white quiet zone
    return matrix[my][mx];
  };
  // Always render dark modules on explicit white ANSI background (\x1b[47;30m)
  // using Unicode half-blocks (▀ ▄ █ ' ') so it scans cleanly on any terminal theme.
  const lines = [];
  for (let y = 0; y < total; y += 2) {
    let row = "  \x1b[47;30m";
    for (let x = 0; x < total; x++) {
      const top = get(x, y);
      const bot = y + 1 < total ? get(x, y + 1) : 0;
      if (top && bot) row += "█";
      else if (top && !bot) row += "▀";
      else if (!top && bot) row += "▄";
      else row += " ";
    }
    row += "\x1b[0m";
    lines.push(row);
  }
  return lines.join("\n");
}

// ── Token helpers: read, validate, persist ────────────────────────────────────
function cleanToken(raw) {
  if (!raw) return "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

function looksLikeOpToken(tok) {
  return /^ops_[A-Za-z0-9._+/=-]{200,}$/.test(tok);
}

function validateOpToken(token) {
  if (!looksLikeOpToken(token)) {
    return { ok: false, error: "Token does not look like a 1Password Service Account token (expected ops_...)." };
  }
  const env = { ...process.env, OP_SERVICE_ACCOUNT_TOKEN: token };
  const res = spawnSync("op", ["vault", "list", "--format", "json"], {
    env,
    encoding: "utf8",
    timeout: 15000,
    windowsHide: true,
  });
  if (res.status !== 0) {
    const msg = (res.stderr || res.stdout || `op exited with ${res.status}`).trim();
    return { ok: false, error: `1Password rejected token: ${msg}` };
  }
  try {
    const vaults = JSON.parse(res.stdout).map((v) => v.name);
    return { ok: true, vaults };
  } catch {
    return { ok: true, vaults: [] };
  }
}

function readExistingToken() {
  if (process.env.OP_SERVICE_ACCOUNT_TOKEN) {
    return cleanToken(process.env.OP_SERVICE_ACCOUNT_TOKEN);
  }
  if (IS_WIN) {
    const res = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", "[Environment]::GetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN','User')"],
      { encoding: "utf8", windowsHide: true }
    );
    return cleanToken(res.stdout);
  }
  if (fs.existsSync(SECRETS_FILE)) {
    const content = fs.readFileSync(SECRETS_FILE, "utf8");
    const m = content.match(/OP_SERVICE_ACCOUNT_TOKEN=['"]?(ops_[^\s'"]+)/);
    if (m) return cleanToken(m[1]);
  }
  return "";
}

function persistToken(token) {
  if (IS_WIN) {
    const res = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "[Environment]::SetEnvironmentVariable('OP_SERVICE_ACCOUNT_TOKEN', $env:TMP_OP_SA_TOKEN, 'User')",
      ],
      { env: { ...process.env, TMP_OP_SA_TOKEN: token }, encoding: "utf8", windowsHide: true }
    );
    if (res.status !== 0) {
      throw new Error(`Failed to persist Windows User env var: ${res.stderr}`);
    }
  } else {
    fs.mkdirSync(MISE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(SECRETS_FILE, `export OP_SERVICE_ACCOUNT_TOKEN='${token}'\n`, { mode: 0o600 });
    fs.chmodSync(SECRETS_FILE, 0o600);
  }
}

function readClipboard() {
  const res = IS_WIN
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], {
        encoding: "utf8",
        windowsHide: true,
      })
    : spawnSync("pbpaste", [], { encoding: "utf8" });
  return res.status === 0 ? cleanToken(res.stdout) : "";
}

function clearClipboard() {
  if (IS_WIN) {
    spawnSync("powershell.exe", ["-NoProfile", "-Command", "Set-Clipboard -Value $null"], { windowsHide: true });
  } else {
    spawnSync("pbcopy", [], { input: "" });
  }
}

function askYesNo(prompt) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) return resolve(true);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (ans) => {
      rl.close();
      const s = ans.trim().toLowerCase();
      resolve(s === "" || s === "y" || s === "yes");
    });
  });
}

// ── Mobile Web Page (served over 1-shot Cloudflare Quick Tunnel) ──────────────
function buildHtmlPage(nonce) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Beam OP_SERVICE_ACCOUNT_TOKEN</title>
<style>
  :root { color-scheme: dark light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  body { margin: 0; padding: 24px 16px; max-width: 480px; margin-inline: auto; line-height: 1.45; }
  h1 { font-size: 1.25rem; margin: 0 0 8px; }
  p { opacity: 0.78; font-size: 0.92rem; margin: 0 0 16px; }
  textarea { width: 100%; box-sizing: border-box; min-height: 120px; padding: 12px; font-size: 14px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; border-radius: 10px; border: 1px solid #666; background: transparent; color: inherit; }
  button { width: 100%; margin-top: 12px; padding: 14px; font-size: 16px; font-weight: 600; border: 0; border-radius: 10px; background: #2563eb; color: #fff; cursor: pointer; }
  button:disabled { opacity: 0.5; }
  .msg { margin-top: 14px; padding: 12px; border-radius: 10px; font-size: 0.92rem; display: none; }
  .ok { display: block; background: #14532d; color: #dcfce7; }
  .err { display: block; background: #7f1d1d; color: #fee2e2; }
  .badge { display: inline-block; font-size: 0.75rem; padding: 2px 8px; border-radius: 999px; background: #1e3a8a; color: #dbeafe; margin-bottom: 10px; }
</style>
</head>
<body>
  <span class="badge">E2EE AES-256-GCM · One-Time Tunnel</span>
  <h1>Send 1Password Service Account Token</h1>
  <p>Copy <strong>1Password Service Account — Dev-Bootstrap</strong> from 1Password on your phone, paste below, and tap Send. Encrypted in your browser before leaving your phone.</p>
  <form id="f">
    <textarea id="t" placeholder="ops_eyJ..." autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" required></textarea>
    <button id="b" type="submit">Encrypt &amp; Send to Machine</button>
  </form>
  <div id="m" class="msg"></div>
<script>
const b64uToBytes = (s) => {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
};
const bytesToB64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const show = (cls, text) => { const m = document.getElementById('m'); m.className = 'msg ' + cls; m.textContent = text; };

document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('b');
  const raw = document.getElementById('t').value.trim().replace(/^["']|["']$/g, '').trim();
  const frag = location.hash.slice(1);
  if (!frag) return show('err', 'Missing encryption key in URL fragment. Please re-scan the QR code.');
  if (!raw.startsWith('ops_')) return show('err', 'Expected a 1Password Service Account token starting with ops_');
  btn.disabled = true;
  btn.textContent = 'Encrypting & verifying...';
  try {
    const key = await crypto.subtle.importKey('raw', b64uToBytes(frag), 'AES-GCM', false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(raw)));
    const res = await fetch('/${nonce}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ iv: bytesToB64u(iv), ct: bytesToB64u(ct) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    document.getElementById('t').value = '';
    show('ok', 'Verified & saved! Visible vaults: ' + (data.vaults || []).join(', ') + '. Tunnel closed — you can close this tab.');
    btn.textContent = 'Done';
  } catch (err) {
    show('err', err.message || String(err));
    btn.disabled = false;
    btn.textContent = 'Encrypt & Send to Machine';
  }
});
</script>
</body>
</html>`;
}

// ── Main flow ─────────────────────────────────────────────────────────────────
async function main() {
  // Self-test mode for CI / local verification (no network)
  if (process.argv.includes("--self-test")) {
    const url = "https://example-quick-tunnel.trycloudflare.com/AbCdEfGhIjKlMnOp#0123456789abcdef0123456789abcdef0123456789a";
    const m = encodeQrMatrix(url);
    console.log(renderQrTerminal(m));
    console.log(`Self-test OK: QR ${m.length}x${m.length} for ${url.length}-char URL`);
    return;
  }

  // 1. Check existing saved token
  const existing = readExistingToken();
  if (existing) {
    const check = validateOpToken(existing);
    if (check.ok) {
      console.log(`OP_SERVICE_ACCOUNT_TOKEN already configured and valid (vaults: ${check.vaults.join(", ")})`);
      return;
    }
    console.log(`Existing OP_SERVICE_ACCOUNT_TOKEN is invalid (${check.error}); requesting a new one...`);
  }

  // 2. Auto-sniff clipboard (completely avoids PowerShell Read-Host / macOS TTY paste truncation)
  const clip = readClipboard();
  if (looksLikeOpToken(clip)) {
    const check = validateOpToken(clip);
    if (check.ok) {
      const useIt = await askYesNo(
        `Found valid OP_SERVICE_ACCOUNT_TOKEN in clipboard (vaults: ${check.vaults.join(", ")}). Use it? [Y/n] `
      );
      if (useIt) {
        persistToken(clip);
        clearClipboard();
        console.log("Saved OP_SERVICE_ACCOUNT_TOKEN from clipboard (clipboard cleared).");
        return;
      }
    }
  }

  // 3. Spin up 1-shot loopback HTTP server + Cloudflare Quick Tunnel + Terminal QR
  const nonce = crypto.randomBytes(12).toString("base64url");
  const keyBytes = crypto.randomBytes(32);
  const keyB64u = keyBytes.toString("base64url");
  const html = buildHtmlPage(nonce);

  let done = false;
  let cfProc = null;
  let resolveToken;
  const tokenPromise = new Promise((resolve) => {
    resolveToken = resolve;
  });

  const server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url !== `/${nonce}`) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    if (req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      });
      res.end(html);
      return;
    }
    if (req.method === "POST" && !done) {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
        if (body.length > 16384) req.destroy();
      });
      req.on("end", () => {
        try {
          const { iv, ct } = JSON.parse(body);
          const ivBuf = Buffer.from(iv, "base64url");
          const ctBuf = Buffer.from(ct, "base64url");
          if (ivBuf.length !== 12 || ctBuf.length <= 16) throw new Error("Malformed ciphertext");
          const tag = ctBuf.subarray(ctBuf.length - 16);
          const data = ctBuf.subarray(0, ctBuf.length - 16);
          const decipher = crypto.createDecipheriv("aes-256-gcm", keyBytes, ivBuf);
          decipher.setAuthTag(tag);
          const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
          const token = cleanToken(plain);
          const check = validateOpToken(token);
          if (!check.ok) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: check.error }));
            return;
          }
          done = true;
          persistToken(token);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, vaults: check.vaults }));
          resolveToken({ ok: true, vaults: check.vaults });
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: err.message || "Decryption failed" }));
        }
      });
      return;
    }
    res.writeHead(405);
    res.end("Method not allowed");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const cleanup = () => {
    try { server.close(); } catch {}
    if (cfProc && !cfProc.killed) {
      try { cfProc.kill(); } catch {}
    }
  };
  process.on("SIGINT", () => { cleanup(); process.exit(130); });
  process.on("SIGTERM", () => { cleanup(); process.exit(143); });

  console.log("Starting temporary Cloudflare Quick Tunnel...");
  cfProc = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const tunnelUrl = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("Timed out waiting for Cloudflare Quick Tunnel URL")), 25000);
    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    };
    cfProc.stdout.on("data", onData);
    cfProc.stderr.on("data", onData);
    cfProc.on("error", (err) => { clearTimeout(timer); reject(err); });
    cfProc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`cloudflared exited early (${code})`)); });
  });

  const fullUrl = `${tunnelUrl}/${nonce}#${keyB64u}`;
  console.log("\nScan with your iPhone camera to beam OP_SERVICE_ACCOUNT_TOKEN (E2EE, 1-time):\n");
  console.log(renderQrTerminal(encodeQrMatrix(fullUrl)));
  console.log(`\nURL: ${fullUrl}`);
  console.log("Waiting up to 5 minutes... (press Ctrl+C to skip)\n");

  const timeout = setTimeout(() => {
    cleanup();
    console.error("Timed out waiting for token. Run `mise run receive-token` anytime to retry.");
    process.exit(1);
  }, TIMEOUT_MS);

  const result = await tokenPromise;
  clearTimeout(timeout);
  // Brief grace period so the phone receives the HTTP 200 JSON response before tunnel closes
  await new Promise((r) => setTimeout(r, 400));
  cleanup();
  console.log(`Received & verified OP_SERVICE_ACCOUNT_TOKEN (vaults: ${result.vaults.join(", ")}). Tunnel closed.`);
}

main().catch((err) => {
  console.error(`receive-token error: ${err.message}`);
  process.exit(1);
});
