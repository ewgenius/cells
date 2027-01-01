#!/usr/bin/env node
// Automated bump, verify, changelog update, tag, push, GitHub Release, and optional deploy script.
// Release notes must be supplied by the agent via --notes-file or --notes-stdin.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const CORE_PKG = "pkg/cells/package.blood";
const CORE_VER_FILE = "pkg/cells/cells.blood";
const README_FILE = "README.md";
const SKILL_FILE = ".agents/skills/cells/SKILL.md";
const DOCS_APP_FILE = "apps/web/docs/DocsApp.tsx";
const CHANGELOG_FILE = "CHANGELOG.md";
const OG_SCRIPT = "apps/web/scripts/generate_og.mjs";
const MIN_NOTES_CHARS = 20;

const USAGE = `Usage: node scripts/release.mjs <command> [options]

Commands:
  context [patch|minor|major|X.Y.Z]
      Print current version, target version, previous tag, commits, diff stat,
      and changed pkg/ paths so the agent can draft the release changelog.

  bump <patch|minor|major|X.Y.Z> [options]
      Update workspace package versions, core version(), version assertions,
      install docs, regenerate og.png, and run verification checks.

  publish --notes-file <path> | --notes-stdin [options]
      Update CHANGELOG.md, commit release files, tag v<version>, push main
      and tag, create or edit the GitHub Release, and optionally deploy web.

  run <patch|minor|major|X.Y.Z> --notes-file <path> | --notes-stdin [options]
      Validate release notes, then execute bump followed by publish.

Options:
  --notes-file <path>   Read agent-generated Markdown release notes from file
  --notes-stdin         Read agent-generated Markdown release notes from stdin
  --version <X.Y.Z>     Verify publish matches this exact version
  --dry-run             Print planned edits and commands without mutating state
  --allow-dirty         Skip clean working tree check during bump
  --allow-branch        Skip main branch check during publish
  --skip-og             Skip regenerating apps/web/public/og.png during bump
  --skip-check          Skip blood check/test/lint and web typecheck/build
  --no-changelog        Skip updating CHANGELOG.md during publish
  --deploy              Run pnpm --dir apps/web exec cf deploy after release
  --prerelease          Mark GitHub Release as a prerelease
  --force               Allow bumping to a version whose tag already exists
  -h, --help            Show this help message
`;

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

function runCapture(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  }).trim();
}

function runStream(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    ...opts,
  });
  if (res.error) fail(`${cmd} failed to start: ${res.error.message}`);
  if (res.status !== 0) {
    fail(`${cmd} ${args.join(" ")} exited with code ${res.status}`);
  }
}

function runOk(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: "ignore" });
  return !res.error && res.status === 0;
}

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function writeText(rel, content) {
  fs.writeFileSync(path.join(ROOT, rel), content, "utf8");
}

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function getCurrentVersion() {
  const text = readText(CORE_PKG);
  const m = /^\s*version:\s*"(\d+\.\d+\.\d+)"/m.exec(text);
  if (!m) fail(`could not read version from ${CORE_PKG}`);
  return m[1];
}

function resolveTargetVersion(current, target) {
  const parsed = parseSemver(current);
  if (!parsed) fail(`current version is not X.Y.Z: ${current}`);
  const [maj, min, pat] = parsed;
  if (target === "patch") return `${maj}.${min}.${pat + 1}`;
  if (target === "minor") return `${maj}.${min + 1}.0`;
  if (target === "major") return `${maj + 1}.0.0`;
  if (parseSemver(target)) return target;
  fail(`invalid version target "${target}" (expected patch, minor, major, or X.Y.Z)`);
}

function getPrevTag() {
  try {
    return runCapture("git", ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"]);
  } catch {
    return null;
  }
}

function getCurrentBranch() {
  return runCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
}

function isWorkingTreeClean() {
  return runCapture("git", ["status", "--porcelain"]) === "";
}

function localTagExists(tag) {
  return runOk("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`]);
}

function remoteTagExists(tag) {
  try {
    const out = runCapture("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
    return out.length > 0;
  } catch {
    return false;
  }
}

function tagPointsToHead(tag) {
  if (!localTagExists(tag)) return false;
  const tagCommit = runCapture("git", ["rev-list", "-n", "1", tag]);
  const headCommit = runCapture("git", ["rev-parse", "HEAD"]);
  return tagCommit === headCommit;
}

function listPkgDirs() {
  const pkgRoot = path.join(ROOT, "pkg");
  return fs
    .readdirSync(pkgRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function discoverPackageBloodFiles() {
  const out = [];
  for (const name of listPkgDirs()) {
    const rel = `pkg/${name}/package.blood`;
    if (fs.existsSync(path.join(ROOT, rel))) out.push(rel);
  }
  return out;
}

function discoverVersionTestFiles() {
  const out = [];
  for (const name of listPkgDirs()) {
    const dir = path.join(ROOT, "pkg", name);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith("_tests.blood")) {
        const rel = `pkg/${name}/${entry.name}`;
        const text = readText(rel);
        if (/\b(?:core_)?version\(\)\s*==\s*"\d+\.\d+\.\d+"/.test(text)) {
          out.push(rel);
        }
      }
    }
  }
  return out.sort();
}

function replaceWithCount(src, regex, replacer) {
  let count = 0;
  const text = src.replace(regex, (...args) => {
    count += 1;
    return typeof replacer === "function" ? replacer(...args) : replacer;
  });
  return { text, count };
}

function planBumpEdits(prev, next) {
  const prevEsc = escapeRe(prev);
  const edits = [];

  const addEdit = (rel, transform) => {
    if (!fs.existsSync(path.join(ROOT, rel))) return;
    const before = readText(rel);
    const { text: after, count } = transform(before);
    if (count > 0 && after !== before) {
      edits.push({ file: rel, count, content: after });
    }
  };

  for (const rel of discoverPackageBloodFiles()) {
    addEdit(rel, (src) =>
      replaceWithCount(
        src,
        /^(\s*version:\s*")\d+\.\d+\.\d+(")/gm,
        (_, p1, p2) => `${p1}${next}${p2}`,
      ),
    );
  }

  addEdit(CORE_VER_FILE, (src) =>
    replaceWithCount(
      src,
      /(pub fn version\(\) -> str \{\s*\n\s*")\d+\.\d+\.\d+(")/,
      (_, p1, p2) => `${p1}${next}${p2}`,
    ),
  );

  for (const rel of discoverVersionTestFiles()) {
    addEdit(rel, (src) =>
      replaceWithCount(
        src,
        /(\b(?:core_)?version\(\)\s*==\s*")\d+\.\d+\.\d+(")/g,
        (_, p1, p2) => `${p1}${next}${p2}`,
      ),
    );
  }

  const installRe = new RegExp(`(github:ewgenius/cells@v)${prevEsc}\\b`, "g");
  addEdit(README_FILE, (src) => replaceWithCount(src, installRe, (_, p1) => `${p1}${next}`));
  addEdit(SKILL_FILE, (src) => replaceWithCount(src, installRe, (_, p1) => `${p1}${next}`));

  addEdit(DOCS_APP_FILE, (src) => {
    let total = 0;
    let out = src;
    for (const [re, repl] of [
      [new RegExp(`(github:ewgenius/cells@v)${prevEsc}\\b`, "g"), (_, p1) => `${p1}${next}`],
      [new RegExp(`(Install \\(v)${prevEsc}(\\))`, "g"), (_, p1, p2) => `${p1}${next}${p2}`],
      [new RegExp(`(Interactive Guide · v)${prevEsc}\\b`, "g"), (_, p1) => `${p1}${next}`],
      [new RegExp(`(\\(<code>v)${prevEsc}(<\\/code>\\))`, "g"), (_, p1, p2) => `${p1}${next}${p2}`],
    ]) {
      const r = replaceWithCount(out, re, repl);
      out = r.text;
      total += r.count;
    }
    return { text: out, count: total };
  });

  return edits;
}

function findStaleVersionRefs(prev, next) {
  const prevEsc = escapeRe(prev);
  const issues = [];

  for (const rel of discoverPackageBloodFiles()) {
    const m = /^\s*version:\s*"(\d+\.\d+\.\d+)"/m.exec(readText(rel));
    if (!m || m[1] !== next) {
      issues.push(`${rel}: expected version "${next}", found "${m ? m[1] : "missing"}"`);
    }
  }

  const coreM = /pub fn version\(\) -> str \{\s*\n\s*"(\d+\.\d+\.\d+)"/.exec(readText(CORE_VER_FILE));
  if (!coreM || coreM[1] !== next) {
    issues.push(`${CORE_VER_FILE}: expected version() "${next}", found "${coreM ? coreM[1] : "missing"}"`);
  }

  const installRe = new RegExp(`github:ewgenius/cells@v${prevEsc}\\b`);
  for (const rel of [README_FILE, SKILL_FILE, DOCS_APP_FILE]) {
    if (fs.existsSync(path.join(ROOT, rel)) && installRe.test(readText(rel))) {
      issues.push(`${rel}: stale @v${prev} install reference found`);
    }
  }

  return issues;
}

function readNotes(opts) {
  if (opts.notesFile && opts.notesStdin) {
    fail("pass only one of --notes-file or --notes-stdin");
  }
  if (!opts.notesFile && !opts.notesStdin) {
    fail(
      "release notes are required. Have the agent run `node scripts/release.mjs context`, draft the changelog, and pass --notes-file <path> or --notes-stdin.",
    );
  }
  let raw = "";
  if (opts.notesFile) {
    const abs = path.resolve(opts.notesFile);
    if (!fs.existsSync(abs)) fail(`notes file not found: ${abs}`);
    raw = fs.readFileSync(abs, "utf8");
  } else {
    raw = fs.readFileSync(0, "utf8");
  }
  const trimmed = raw.trim();
  if (trimmed.replace(/\s+/g, "").length < MIN_NOTES_CHARS) {
    fail(`release notes must contain at least ${MIN_NOTES_CHARS} non-whitespace characters`);
  }
  return `${trimmed}\n`;
}

function updateChangelogContent(existing, version, dateIso, notes) {
  const header = "# Changelog\n\n";
  const section = `## v${version} (${dateIso})\n\n${notes.trim()}\n`;
  if (!existing || existing.trim() === "") {
    return `${header}${section}`;
  }

  const base = existing.replace(/\r\n/g, "\n");
  const verEsc = escapeRe(version);
  const existingRe = new RegExp(
    `^## v${verEsc}(?: \\([^\\n]*\\))?\\n[\\s\\S]*?(?=^## v\\d+\\.\\d+\\.\\d+|(?![\\s\\S]))`,
    "m",
  );
  if (existingRe.test(base)) {
    return `${base.replace(existingRe, `${section}\n`).trimEnd()}\n`;
  }

  const firstH2 = base.search(/^## /m);
  if (firstH2 !== -1) {
    const head = base.slice(0, firstH2).trimEnd();
    const rest = base.slice(firstH2).trimStart();
    return `${head}\n\n${section}\n${rest}`;
  }

  return `${base.trimEnd()}\n\n${section}`;
}

function parseArgs(argv) {
  const positional = [];
  const opts = {
    notesFile: null,
    notesStdin: false,
    version: null,
    dryRun: false,
    allowDirty: false,
    allowBranch: false,
    skipOg: false,
    skipCheck: false,
    noChangelog: false,
    deploy: false,
    prerelease: false,
    force: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--notes-file") {
      i += 1;
      if (i >= argv.length) fail("--notes-file requires a path");
      opts.notesFile = argv[i];
    } else if (arg === "--notes-stdin") {
      opts.notesStdin = true;
    } else if (arg === "--version") {
      i += 1;
      if (i >= argv.length) fail("--version requires X.Y.Z");
      opts.version = argv[i];
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--allow-dirty") {
      opts.allowDirty = true;
    } else if (arg === "--allow-branch") {
      opts.allowBranch = true;
    } else if (arg === "--skip-og") {
      opts.skipOg = true;
    } else if (arg === "--skip-check") {
      opts.skipCheck = true;
    } else if (arg === "--no-changelog") {
      opts.noChangelog = true;
    } else if (arg === "--deploy") {
      opts.deploy = true;
    } else if (arg === "--prerelease") {
      opts.prerelease = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg.startsWith("-")) {
      fail(`unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  return { positional, opts };
}

function cmdContext(targetArg) {
  const current = getCurrentVersion();
  const next = targetArg ? resolveTargetVersion(current, targetArg) : null;
  const prevTag = getPrevTag();
  const range = prevTag ? `${prevTag}..HEAD` : "HEAD";

  console.log(`current: ${current}`);
  if (next) console.log(`next: ${next} (tag v${next})`);
  console.log(`previous_tag: ${prevTag ?? "none"}`);
  console.log(`branch: ${getCurrentBranch()}`);
  console.log(`clean: ${isWorkingTreeClean()}`);

  console.log("\n--- commits ---");
  const commits = runCapture("git", ["log", "--oneline", range]);
  console.log(commits || "(no commits since previous tag)");

  console.log("\n--- changed packages ---");
  if (prevTag) {
    const files = runCapture("git", ["diff", "--name-only", range]);
    const pkgs = new Set();
    for (const f of files.split("\n")) {
      const m = /^pkg\/([^/]+)\//.exec(f);
      if (m) pkgs.add(m[1]);
    }
    console.log(pkgs.size > 0 ? Array.from(pkgs).sort().join("\n") : "(no pkg/ changes)");

    console.log("\n--- diff stat ---");
    console.log(runCapture("git", ["diff", "--stat", range]) || "(empty diff)");
  } else {
    console.log("(no previous tag found)");
  }
}

function cmdBump(targetArg, opts) {
  if (!targetArg) fail("bump requires a target (patch, minor, major, or X.Y.Z)");
  const prev = getCurrentVersion();
  const next = resolveTargetVersion(prev, targetArg);
  const tag = `v${next}`;

  if (!opts.allowDirty && !opts.dryRun && !isWorkingTreeClean()) {
    fail("working tree has uncommitted changes (commit/stash first or pass --allow-dirty)");
  }
  if (!opts.force) {
    if (localTagExists(tag)) fail(`tag ${tag} already exists locally (pass --force to override)`);
    if (!opts.dryRun && remoteTagExists(tag)) {
      fail(`tag ${tag} already exists on origin (pass --force to override)`);
    }
  }

  const edits = planBumpEdits(prev, next);
  const totalReplacements = edits.reduce((sum, e) => sum + e.count, 0);

  if (opts.dryRun) {
    console.log(`[dry-run] bump ${prev} -> ${next} (${edits.length} files, ${totalReplacements} replacements)`);
    for (const e of edits) {
      console.log(`  ${e.file} (${e.count})`);
    }
    if (!opts.skipOg) console.log(`  [would run] node ${OG_SCRIPT}`);
    if (!opts.skipCheck) {
      console.log("  [would run] blood check && blood test --release && blood lint pkg/");
      console.log("  [would run] pnpm --dir apps/web run typecheck && pnpm --dir apps/web exec cf build");
    }
    return next;
  }

  console.log(`Bumping ${prev} -> ${next} across ${edits.length} files...`);
  for (const e of edits) {
    writeText(e.file, e.content);
    console.log(`  updated ${e.file} (${e.count})`);
  }

  const stale = findStaleVersionRefs(prev, next);
  if (stale.length > 0) {
    fail(`stale version references remain:\n  ${stale.join("\n  ")}`);
  }

  if (!opts.skipOg) {
    console.log(`Regenerating OG image via ${OG_SCRIPT}...`);
    runStream("node", [OG_SCRIPT]);
  }

  if (!opts.skipCheck) {
    console.log("Running Blood verification...");
    runStream("blood", ["check"]);
    runStream("blood", ["test", "--release"]);
    runStream("blood", ["lint", "pkg/"]);
    console.log("Running web typecheck and build...");
    runStream("pnpm", ["--dir", "apps/web", "run", "typecheck"]);
    runStream("pnpm", ["--dir", "apps/web", "exec", "cf", "build"]);
  }

  console.log(`Bump to ${next} complete.`);
  return next;
}

function cmdPublish(opts, preloadedNotes = null, dryRunVersion = null) {
  const notes = preloadedNotes ?? readNotes(opts);
  const version = opts.dryRun && dryRunVersion ? dryRunVersion : getCurrentVersion();
  if (opts.version && opts.version !== version) {
    fail(`--version ${opts.version} does not match ${CORE_PKG} version ${version}`);
  }
  const tag = `v${version}`;
  const branch = getCurrentBranch();
  if (!opts.allowBranch && branch !== "main") {
    fail(`must publish from main branch (current: ${branch}; pass --allow-branch to override)`);
  }

  const dateIso = new Date().toISOString().slice(0, 10);

  if (opts.dryRun) {
    console.log(`[dry-run] publish ${tag} from branch ${branch}`);
    console.log(`  release notes: ${notes.trim().split("\n").length} lines`);
    if (!opts.noChangelog) {
      const action = fs.existsSync(path.join(ROOT, CHANGELOG_FILE)) ? "update" : "create";
      console.log(`  [would ${action}] ${CHANGELOG_FILE} with ## ${tag} (${dateIso})`);
    }
    console.log(`  [would run] git add -A && git commit -m "release: ${tag}" (if dirty)`);
    console.log(`  [would run] git tag -a ${tag} -m "Release ${tag}" (if not already at HEAD)`);
    console.log(`  [would run] git push origin ${branch}`);
    console.log(`  [would run] git push origin ${tag}`);
    console.log(
      `  [would run] gh release create/edit ${tag} --title "${tag}"${opts.prerelease ? " --prerelease" : ""} --notes-file <tmp>`,
    );
    if (opts.deploy) {
      console.log("  [would run] pnpm --dir apps/web exec cf deploy");
    }
    return;
  }

  if (!runOk("gh", ["auth", "status"])) {
    fail("gh CLI is not authenticated (run `gh auth login`)");
  }

  if (!opts.noChangelog) {
    const existing = fs.existsSync(path.join(ROOT, CHANGELOG_FILE))
      ? readText(CHANGELOG_FILE)
      : "";
    writeText(CHANGELOG_FILE, updateChangelogContent(existing, version, dateIso, notes));
    console.log(`Updated ${CHANGELOG_FILE} for ${tag}.`);
  }

  if (!isWorkingTreeClean()) {
    runStream("git", ["add", "-A"]);
    runStream("git", ["commit", "-m", `release: ${tag}`]);
  } else {
    console.log("Working tree already clean; skipping release commit.");
  }

  if (!tagPointsToHead(tag)) {
    if (localTagExists(tag)) {
      if (!opts.force) {
        fail(`tag ${tag} already exists locally and does not point to HEAD (pass --force to move it)`);
      }
      runStream("git", ["tag", "-f", "-a", tag, "-m", `Release ${tag}`]);
    } else {
      runStream("git", ["tag", "-a", tag, "-m", `Release ${tag}`]);
    }
  }

  runStream("git", ["push", "origin", branch]);
  runStream("git", ["push", ...(opts.force ? ["--force"] : []), "origin", tag]);

  const tmpNotes = path.join(os.tmpdir(), `cells-release-${tag}-${process.pid}.md`);
  fs.writeFileSync(tmpNotes, notes, "utf8");
  try {
    if (runOk("gh", ["release", "view", tag])) {
      console.log(`Updating existing GitHub Release ${tag}...`);
      const args = ["release", "edit", tag, "--title", tag, "--notes-file", tmpNotes];
      if (opts.prerelease) args.push("--prerelease");
      runStream("gh", args);
    } else {
      console.log(`Creating GitHub Release ${tag}...`);
      const args = ["release", "create", tag, "--title", tag, "--notes-file", tmpNotes];
      if (opts.prerelease) args.push("--prerelease");
      runStream("gh", args);
    }
  } finally {
    fs.rmSync(tmpNotes, { force: true });
  }

  if (opts.deploy) {
    console.log("Deploying cells-web...");
    runStream("pnpm", ["--dir", "apps/web", "exec", "cf", "deploy"]);
  }

  const url = runCapture("gh", ["release", "view", tag, "--json", "url", "--jq", ".url"]);
  console.log(`Published ${tag}: ${url}`);
}

function main() {
  const { positional, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || positional.length === 0) {
    console.log(USAGE);
    process.exit(opts.help ? 0 : 1);
  }

  const [command, arg] = positional;
  if (command === "context") {
    cmdContext(arg);
  } else if (command === "bump") {
    cmdBump(arg, opts);
  } else if (command === "publish") {
    cmdPublish(opts);
  } else if (command === "run") {
    const notes = readNotes(opts);
    const next = cmdBump(arg, opts);
    cmdPublish({ ...opts, version: opts.dryRun ? null : next }, notes, opts.dryRun ? next : null);
  } else {
    fail(`unknown command: ${command}\n\n${USAGE}`);
  }
}

main();
