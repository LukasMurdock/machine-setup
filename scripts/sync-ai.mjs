#!/usr/bin/env node
// Cross-platform (macOS + Windows) prompt & config sync for LukasMurdock/ai.
//
// 1. Clones or fast-forwards git@github.com:LukasMurdock/ai.git into ~/Documents/GitHub/ai
//    using the read-only P-384 deploy key (~/.ssh/id_ecdsa_p384). Skips git pull if dirty.
// 2. Generates manual-only SKILL.md copies (no symlinks -> Windows friendly) for every prompt
//    linked in prompts/active/README.md + one compact `prompt-library` index skill across:
//      - ~/.agents/skills        (Codex + OpenCode)
//      - ~/.claude/skills        (Claude Code)
//      - ~/.pi/agent/skills      (Pi)
//      - ~/.gemini/config/skills (Antigravity)
//    Never overwrites or deletes pre-existing non-managed skills or symlinks.
// 3. Optionally seeds VS Code settings.json (and macOS keybindings.json) if missing/empty.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const HOME = os.homedir();
const AI_REPO_DIR = process.env.AI_REPO_DIR || path.join(HOME, "Documents", "GitHub", "ai");
const AI_REPO_SSH = process.env.AI_REPO_URL || "git@github.com:LukasMurdock/ai.git";
const AI_REPO_SSH_443 = "ssh://git@ssh.github.com:443/LukasMurdock/ai.git";
const MANAGED_MARKER = ".managed-by-ai-sync";
const FORCE_VSCODE = process.argv.includes("--force-vscode");

const SKILL_TARGETS = [
  { label: "agents (Codex/OpenCode)", dir: path.join(HOME, ".agents", "skills") },
  { label: "claude", dir: path.join(HOME, ".claude", "skills") },
  { label: "pi", dir: path.join(HOME, ".pi", "agent", "skills") },
  { label: "antigravity", dir: path.join(HOME, ".gemini", "config", "skills") },
];

function gitSshEnv() {
  const keyPath = path.join(HOME, ".ssh", "id_ecdsa_p384");
  if (!fs.existsSync(keyPath)) return null;
  const posixKey = keyPath.replaceAll("\\", "/");
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: `ssh -i "${posixKey}" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`,
  };
}

function runGit(args, opts = {}) {
  return spawnSync("git", args, {
    encoding: "utf8",
    windowsHide: true,
    ...opts,
  });
}

function ensureAiRepo() {
  const sshEnv = gitSshEnv();
  const gitDir = path.join(AI_REPO_DIR, ".git");

  if (fs.existsSync(gitDir)) {
    const status = runGit(["-C", AI_REPO_DIR, "status", "--porcelain"]);
    if (status.status === 0 && (status.stdout || "").trim().length > 0) {
      console.log(`  ${AI_REPO_DIR} has local uncommitted edits — syncing from working tree`);
      return true;
    }

    const remoteRes = runGit(["-C", AI_REPO_DIR, "remote", "get-url", "origin"]);
    const remoteUrl = (remoteRes.stdout || "").trim();
    const isSshRemote = remoteUrl.startsWith("git@") || remoteUrl.startsWith("ssh://");
    const pullEnv = isSshRemote && sshEnv ? sshEnv : { ...process.env, GIT_TERMINAL_PROMPT: "0" };

    const pull = runGit(["-C", AI_REPO_DIR, "pull", "--ff-only", "--quiet"], { env: pullEnv });
    if (pull.status === 0) {
      console.log(`  updated ${AI_REPO_DIR}`);
    } else {
      const msg = (pull.stderr || pull.stdout || "").trim().split(/\r?\n/)[0] || `exit ${pull.status}`;
      console.log(`  pull skipped (${msg}) — syncing existing local copy`);
    }
    return true;
  }

  if (!sshEnv) {
    console.log("  skipped: ~/.ssh/id_ecdsa_p384 not found (run 'mise run receive-token && mise run auth' first)");
    return false;
  }

  fs.mkdirSync(path.dirname(AI_REPO_DIR), { recursive: true });
  let clone = runGit(["clone", "--quiet", AI_REPO_SSH, AI_REPO_DIR], { env: sshEnv });
  if (clone.status !== 0) {
    console.log("  port 22 clone failed, retrying over ssh.github.com:443...");
    clone = runGit(["clone", "--quiet", AI_REPO_SSH_443, AI_REPO_DIR], { env: sshEnv });
  }
  if (clone.status !== 0) {
    const msg = (clone.stderr || clone.stdout || `exit ${clone.status}`).trim();
    console.error(`  ERROR cloning LukasMurdock/ai: ${msg}`);
    return false;
  }
  console.log(`  cloned ${AI_REPO_SSH} -> ${AI_REPO_DIR}`);
  return true;
}

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!m) return { hasFrontmatter: false, fields: {}, body: raw };
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    fields[kv[1].trim()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { hasFrontmatter: true, rawFm: m[1], fields, body: m[2] };
}

function slugFromFilename(filePath) {
  const base = path.basename(filePath, ".md").toLowerCase();
  return base
    .replace(/^(?:skill|prompt)-/, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function extractTitle(content, fallback) {
  const parsed = parseFrontmatter(content);
  if (parsed.fields.description) return parsed.fields.description;
  for (const line of parsed.body.split(/\r?\n/)) {
    const h = line.match(/^#\s+(.+?)\s*$/);
    if (h) return h[1].trim();
  }
  return fallback;
}

function buildSkillMarkdown(name, description, rawContent) {
  const parsed = parseFrontmatter(rawContent);
  const body = parsed.body.replace(/^\r?\n+/, "");
  const safeDesc = (parsed.fields.description || description || name).replace(/\s+/g, " ").trim();
  const lines = [
    "---",
    `name: ${name}`,
    `description: ${JSON.stringify(safeDesc)}`,
    "disable-model-invocation: true",
    "---",
    "",
    body.trimEnd(),
    "",
  ];
  return lines.join("\n");
}

function buildOpenAiYaml(displayName, description) {
  const safeDisplay = (displayName || description).replace(/\s+/g, " ").trim();
  const safeDesc = (description || displayName).replace(/\s+/g, " ").trim();
  return [
    "interface:",
    `  display_name: ${JSON.stringify(safeDisplay)}`,
    `  short_description: ${JSON.stringify(safeDesc)}`,
    "policy:",
    "  allow_implicit_invocation: false",
    "",
  ].join("\n");
}

function collectActiveSkills() {
  const activeReadme = path.join(AI_REPO_DIR, "prompts", "active", "README.md");
  if (!fs.existsSync(activeReadme)) {
    console.log(`  warning: ${activeReadme} not found`);
    return [];
  }

  const md = fs.readFileSync(activeReadme, "utf8");
  const skills = [];
  const seen = new Set();

  // Optional bullet alias: `- \`:deepseek\` — [Title](../library/.../swarm.md)`
  const bulletAliasRe = /^\s*[-*]\s+`:([a-zA-Z0-9][a-zA-Z0-9_-]*)`\s*[—–:-]?\s*\[([^\]]+)\]\(([^)]+\.md)\)/;
  const plainLinkRe = /\[([^\]]+)\]\(([^)]+\.md)\)/g;

  for (const line of md.split(/\r?\n/)) {
    const entries = [];
    const aliased = line.match(bulletAliasRe);
    if (aliased) {
      entries.push({ explicitAlias: aliased[1].trim().toLowerCase(), linkLabel: aliased[2].trim(), relTarget: aliased[3].trim() });
    } else {
      for (const m of line.matchAll(plainLinkRe)) {
        entries.push({ explicitAlias: "", linkLabel: m[1].trim(), relTarget: m[2].trim() });
      }
    }

    for (const { explicitAlias, linkLabel, relTarget } of entries) {
      if (/^https?:\/\//i.test(relTarget)) continue;

      const absTarget = path.resolve(path.dirname(activeReadme), relTarget);
      if (!fs.existsSync(absTarget)) {
        console.log(`  warning: missing active prompt target ${relTarget}`);
        continue;
      }

      const raw = fs.readFileSync(absTarget, "utf8");
      const parsed = parseFrontmatter(raw);
      const name = (explicitAlias || parsed.fields.name || slugFromFilename(absTarget)).toLowerCase();
      if (!name || seen.has(name)) continue;
      seen.add(name);

      const description = parsed.fields.description || linkLabel;
      skills.push({
        name,
        displayName: linkLabel,
        description,
        skillMd: buildSkillMarkdown(name, description, raw),
        openaiYaml: buildOpenAiYaml(linkLabel, description),
      });
    }
  }

  return skills;
}

function walkMarkdownFiles(dir, baseDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(full, baseDir, out);
    } else if (entry.isFile() && entry.name.endsWith(".md") && entry.name.toLowerCase() !== "readme.md") {
      const rel = path.relative(baseDir, full).replaceAll("\\", "/");
      out.push({ rel, full });
    }
  }
  return out;
}

function buildLibraryIndexSkill() {
  const promptsDir = path.join(AI_REPO_DIR, "prompts");
  const libraryFiles = walkMarkdownFiles(path.join(promptsDir, "library"), promptsDir);
  const collectionFiles = walkMarkdownFiles(path.join(promptsDir, "collections"), promptsDir);
  const all = [...libraryFiles, ...collectionFiles];
  if (all.length === 0) return null;

  const grouped = new Map();
  for (const item of all) {
    const parts = item.rel.split("/");
    const group = parts.slice(0, -1).join("/");
    const raw = fs.readFileSync(item.full, "utf8");
    const title = extractTitle(raw, path.basename(item.rel, ".md"));
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(`- \`${item.rel}\` — ${title}`);
  }

  const sections = [];
  for (const [group, lines] of grouped.entries()) {
    sections.push(`## ${group}\n\n${lines.join("\n")}`);
  }

  const posixPromptsDir = promptsDir.replaceAll("\\", "/");
  const body = [
    `Personal prompt library synced locally at \`${posixPromptsDir}\` (${all.length} prompts).`,
    "",
    "When asked to use or find a prompt from this library, read the matching Markdown file from the local directory above and follow its instructions.",
    "",
    sections.join("\n\n"),
    "",
  ].join("\n");

  const name = "prompt-library";
  const description = `Index of ${all.length} personal prompts in ~/Documents/GitHub/ai/prompts (read on demand)`;
  return {
    name,
    displayName: "Prompt Library Index",
    description,
    skillMd: buildSkillMarkdown(name, description, body),
    openaiYaml: buildOpenAiYaml("Prompt Library Index", description),
  };
}

function lstatSafe(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function syncToTargetDir(targetDir, skills) {
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const desiredNames = new Set(skills.map((s) => s.name));
  let written = 0;
  let skippedManual = [];
  let pruned = 0;

  for (const skill of skills) {
    const skillDir = path.join(targetDir, skill.name);
    const stat = lstatSafe(skillDir);
    const markerPath = path.join(skillDir, MANAGED_MARKER);

    if (stat) {
      // Never touch symlinks or manually installed skill folders
      if (stat.isSymbolicLink() || !stat.isDirectory() || !fs.existsSync(markerPath)) {
        skippedManual.push(skill.name);
        continue;
      }
    } else {
      fs.mkdirSync(skillDir, { recursive: true });
    }

    fs.writeFileSync(path.join(skillDir, "SKILL.md"), skill.skillMd, "utf8");
    const agentsDir = path.join(skillDir, "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(agentsDir, "openai.yaml"), skill.openaiYaml, "utf8");
    fs.writeFileSync(markerPath, "managed by LukasMurdock/machine-setup sync-ai.mjs\n", "utf8");
    written++;
  }

  // Prune previously managed skills removed from prompts/active/README.md
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (desiredNames.has(entry.name)) continue;
    const candidate = path.join(targetDir, entry.name);
    const stat = lstatSafe(candidate);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    if (!fs.existsSync(path.join(candidate, MANAGED_MARKER))) continue;
    fs.rmSync(candidate, { recursive: true, force: true });
    pruned++;
  }

  return { written, skippedManual, pruned };
}

function syncVsCodeConfig() {
  const srcSettings = path.join(AI_REPO_DIR, "config", "vscode", "settings.json");
  const srcKeybindings = path.join(AI_REPO_DIR, "config", "vscode", "keybindings.json");
  if (!fs.existsSync(srcSettings)) return;

  const userDir = IS_WIN
    ? path.join(process.env.APPDATA || path.join(HOME, "AppData", "Roaming"), "Code", "User")
    : IS_MAC
      ? path.join(HOME, "Library", "Application Support", "Code", "User")
      : path.join(HOME, ".config", "Code", "User");

  const copyIfEmpty = (src, dstName) => {
    if (!fs.existsSync(src)) return;
    const dst = path.join(userDir, dstName);
    const existing = fs.existsSync(dst) ? fs.readFileSync(dst, "utf8").trim() : "";
    const isEffectivelyEmpty = !existing || existing === "{}" || existing === "[]";
    if (!FORCE_VSCODE && !isEffectivelyEmpty) {
      console.log(`  VS Code ${dstName} already configured (kept; pass --force-vscode to overwrite)`);
      return;
    }
    fs.mkdirSync(userDir, { recursive: true });
    fs.copyFileSync(src, dst);
    console.log(`  seeded VS Code ${dstName} -> ${dst}`);
  };

  copyIfEmpty(srcSettings, "settings.json");
  if (IS_MAC) copyIfEmpty(srcKeybindings, "keybindings.json");
}

function main() {
  console.log("==> Syncing LukasMurdock/ai");
  if (!ensureAiRepo()) return;

  const activeSkills = collectActiveSkills();
  const librarySkill = buildLibraryIndexSkill();
  const allSkills = librarySkill ? [...activeSkills, librarySkill] : activeSkills;

  if (allSkills.length === 0) {
    console.log("  no skills to sync");
    return;
  }

  console.log(`==> Installing ${activeSkills.length} active prompt shortcuts + 1 library index`);
  for (const target of SKILL_TARGETS) {
    const res = syncToTargetDir(target.dir, allSkills);
    const extra = [];
    if (res.pruned > 0) extra.push(`pruned ${res.pruned}`);
    if (res.skippedManual.length > 0) extra.push(`kept manual: ${res.skippedManual.join(", ")}`);
    const suffix = extra.length > 0 ? ` (${extra.join("; ")})` : "";
    console.log(`  ${target.label}: synced ${res.written} skills -> ${target.dir}${suffix}`);
  }

  console.log("==> VS Code config");
  syncVsCodeConfig();

  console.log(
    `\nReady! In T3 Code, type :${activeSkills[0]?.name || "deep-research"} (or any active prompt) to expand it into the composer.`
  );
}

main();
