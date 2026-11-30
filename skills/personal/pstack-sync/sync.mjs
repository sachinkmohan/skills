#!/usr/bin/env node
// Three-way merge of vendored pstack skills. Reads markers. Does not delete folders.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UPSTREAM_URL = "https://github.com/cursor/plugins";
const SKILLS_PREFIX = "pstack/skills";
const LICENSE_PATH = "pstack/LICENSE";
const MARKER = ".pstack-origin";
const LICENSE_MARKER = "PSTACK-LICENSE.origin";
const FOLDER_BLURB =
  "This folder is vendored from pstack. pstack-sync updates only folders that contain this file.";
const LICENSE_BLURB =
  "This file is vendored from pstack. It is the upstream license, not a skill folder, so the marker sits beside PSTACK-LICENSE.";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function git(repo, args, encoding = "utf8") {
  const result = spawnSync("git", ["-C", repo, "-c", "core.quotepath=false", ...args], {
    encoding,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const err = Buffer.isBuffer(result.stderr) ? result.stderr.toString("utf8") : result.stderr;
    throw new Error((err || `git ${args.join(" ")} failed`).trim());
  }
  return result.stdout;
}

function tryGit(repo, args, encoding = "utf8") {
  const result = spawnSync("git", ["-C", repo, "-c", "core.quotepath=false", ...args], {
    encoding,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  return result.stdout;
}

function parseArgs(argv) {
  const opts = { dryRun: false, upstream: null, repo: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--upstream") opts.upstream = argv[++i];
    else if (arg === "--repo") opts.repo = argv[++i];
    else if (arg === "--help") opts.help = true;
    else fail(`Unknown argument: ${arg}`);
  }
  if (opts.upstream === undefined || opts.repo === undefined) fail("Missing value for argument");
  return opts;
}

function parseMarker(text, file) {
  const fields = {};
  for (const line of text.split("\n")) {
    const match = /^([a-z][a-z0-9-]*): (.+)$/.exec(line.trim());
    if (match) fields[match[1]] = match[2].trim();
  }
  if (!fields.upstream || !fields.path || !/^[0-9a-f]{40}$/.test(fields.commit || "")) {
    fail(`Could not read ${file}. Expected upstream, path, and a 40-character commit.`);
  }
  if (fields.upstream !== UPSTREAM_URL) {
    fail(`${file} records upstream ${fields.upstream}. This sync only reads ${UPSTREAM_URL}.`);
  }
  return fields;
}

function markerText(blurb, markerPath, commit) {
  return `${blurb}\nupstream: ${UPSTREAM_URL}\npath: ${markerPath}\ncommit: ${commit}\n`;
}

function modeFromGit(mode) {
  return mode === "100755" ? 0o755 : 0o644;
}

function modeFromStat(stat) {
  return stat.mode & 0o111 ? 0o755 : 0o644;
}

function walkLocal(dir, prefix, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === MARKER) continue;
    const abs = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const stat = fs.lstatSync(abs);
    if (stat.isDirectory()) walkLocal(abs, rel, out);
    else if (stat.isFile()) out.set(rel, { abs, mode: modeFromStat(stat) });
  }
  return out;
}

function readTree(repo, commit, dirPath) {
  const spec = `${commit}:${dirPath}`;
  if (tryGit(repo, ["cat-file", "-e", spec]) === null) return null;
  const listing = git(repo, ["ls-tree", "-r", spec]);
  const map = new Map();
  if (!listing.trim()) return map;
  for (const line of listing.trim().split("\n")) {
    const tab = line.indexOf("\t");
    const [mode, type, sha] = line.slice(0, tab).split(" ");
    if (type !== "blob") continue;
    map.set(line.slice(tab + 1), { mode: modeFromGit(mode), sha });
  }
  return map;
}

function readBlob(repo, commit, filePath) {
  const listing = tryGit(repo, ["ls-tree", commit, filePath]);
  if (!listing || !listing.trim()) return null;
  const [meta] = listing.trim().split("\t");
  const [mode, type, sha] = meta.split(" ");
  if (type !== "blob") return null;
  return { mode: modeFromGit(mode), sha, content: git(repo, ["cat-file", "blob", sha], "buffer") };
}

function blob(repo, sha) {
  return git(repo, ["cat-file", "blob", sha], "buffer");
}

function hashFile(scratch, file) {
  return git(scratch, ["hash-object", file]).trim();
}

function sameBytes(a, b) {
  return a.length === b.length && a.equals(b);
}

function pickMode(base, ours, theirs) {
  if (ours === theirs) return ours;
  if (ours === base) return theirs;
  if (theirs === base) return ours;
  return null;
}

function mergeBytes(ours, base, theirs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pstack-merge-"));
  const oursPath = path.join(dir, "ours");
  const basePath = path.join(dir, "base");
  const theirsPath = path.join(dir, "theirs");
  fs.writeFileSync(oursPath, ours);
  fs.writeFileSync(basePath, base);
  fs.writeFileSync(theirsPath, theirs);
  const result = spawnSync("git", ["merge-file", "-p", "-q", oursPath, basePath, theirsPath], {
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  if (result.error) throw result.error;
  if (result.status === 0) return { ok: true, content: result.stdout };
  if (result.status > 0) return { ok: false };
  const err = result.stderr ? result.stderr.toString("utf8") : "";
  throw new Error(err.trim() || "git merge-file failed");
}

function entryContent(repo, entry) {
  if (entry.content) return entry.content;
  if (entry.abs) entry.content = fs.readFileSync(entry.abs);
  else entry.content = blob(repo, entry.sha);
  return entry.content;
}

function decideFile(repo, baseEnt, oursEnt, theirsEnt) {
  const load = (entry) => (entry ? { ...entry, content: entryContent(repo, entry) } : null);
  if (!baseEnt && !oursEnt && !theirsEnt) return { action: "keep" };
  if (!baseEnt && oursEnt && !theirsEnt) return { action: "keep", local: true };
  if (!baseEnt && !oursEnt && theirsEnt) {
    const theirs = load(theirsEnt);
    return { action: "write", content: theirs.content, mode: theirs.mode, upstream: true };
  }
  if (baseEnt && !oursEnt && !theirsEnt) return { action: "keep" };
  if (baseEnt && oursEnt && !theirsEnt) {
    if (oursEnt.sha === baseEnt.sha && oursEnt.mode === baseEnt.mode) {
      return { action: "delete", upstream: true };
    }
    return { action: "conflict", reason: "edited locally and deleted upstream" };
  }
  if (baseEnt && !oursEnt && theirsEnt) {
    if (theirsEnt.sha === baseEnt.sha && theirsEnt.mode === baseEnt.mode) return { action: "keep" };
    return { action: "conflict", reason: "deleted locally and changed upstream" };
  }
  if (!baseEnt && oursEnt && theirsEnt) {
    if (oursEnt.sha === theirsEnt.sha && oursEnt.mode === theirsEnt.mode) return { action: "keep" };
    return { action: "conflict", reason: "added locally and added upstream" };
  }
  if (oursEnt.sha === theirsEnt.sha && oursEnt.mode === theirsEnt.mode) return { action: "keep" };
  if (oursEnt.sha === baseEnt.sha && oursEnt.mode === baseEnt.mode) {
    const theirs = load(theirsEnt);
    return { action: "write", content: theirs.content, mode: theirs.mode, upstream: true };
  }
  if (theirsEnt.sha === baseEnt.sha && theirsEnt.mode === baseEnt.mode) {
    return { action: "keep", local: true };
  }
  const base = load(baseEnt);
  const ours = load(oursEnt);
  const theirs = load(theirsEnt);
  if ([base.content, ours.content, theirs.content].some((content) => content.includes(0))) {
    return { action: "conflict", reason: "binary file changed on both sides" };
  }
  const contentSame = sameBytes(ours.content, theirs.content);
  if (!contentSame) {
    const merged = mergeBytes(ours.content, base.content, theirs.content);
    if (!merged.ok) return { action: "conflict", reason: "both sides changed this file" };
    const mode = pickMode(base.mode, ours.mode, theirs.mode);
    if (mode === null) return { action: "conflict", reason: "executable bit differs" };
    const local = !sameBytes(merged.content, theirs.content) || mode !== theirs.mode;
    return { action: "write", content: merged.content, mode, upstream: true, local };
  }
  const mode = pickMode(base.mode, ours.mode, theirs.mode);
  if (mode === null) return { action: "conflict", reason: "executable bit differs" };
  if (mode === ours.mode) return { action: "keep", local: mode !== base.mode };
  return { action: "write", content: ours.content, mode, upstream: true, local: ours.mode !== base.mode };
}

function planFolder(repo, scratch, name, marker, head) {
  if (marker.path !== `${SKILLS_PREFIX}/${name}`) {
    fail(`${name} marker path is ${marker.path}. Expected ${SKILLS_PREFIX}/${name}.`);
  }
  const baseTree = readTree(repo, marker.commit, marker.path);
  if (!baseTree) fail(`${name} marker commit ${marker.commit} has no ${marker.path}.`);
  const headTree = readTree(repo, head, marker.path);
  const removed = headTree === null;
  const localDir = marker.localDir;
  const local = new Map();
  walkLocal(localDir, "", local);
  for (const [rel, file] of local) file.sha = hashFile(scratch, file.abs);

  const ops = [];
  const notes = [];
  const conflicts = [];
  if (!removed) {
    const paths = new Set([...baseTree.keys(), ...local.keys(), ...headTree.keys()]);
    for (const rel of [...paths].sort()) {
      const decision = decideFile(repo, baseTree.get(rel) || null, local.get(rel) || null, headTree.get(rel) || null);
      if (decision.action === "conflict") conflicts.push({ rel, reason: decision.reason });
      else if (decision.action === "write") {
        ops.push({ rel, action: "write", content: decision.content, mode: decision.mode });
        notes.push({ rel, note: decision.local ? "merge, local edit kept" : "take upstream" });
      } else if (decision.action === "delete") {
        ops.push({ rel, action: "delete" });
        notes.push({ rel, note: "delete, removed upstream" });
      } else if (decision.local) notes.push({ rel, note: "local edit kept, upstream unchanged" });
    }
  }
  return {
    kind: "folder",
    name,
    localDir,
    removed,
    conflicts,
    ops,
    notes,
    markerCommit: marker.commit,
    markerPath: marker.path,
  };
}

function planLicense(repo, skillsDir, head) {
  const markerFile = path.join(skillsDir, LICENSE_MARKER);
  const licenseFile = path.join(skillsDir, "PSTACK-LICENSE");
  if (!fs.existsSync(markerFile)) {
    return { kind: "license", missingMarker: true, conflicts: [], ops: [], notes: [] };
  }
  const marker = parseMarker(fs.readFileSync(markerFile, "utf8"), markerFile);
  if (marker.path !== LICENSE_PATH) fail(`${LICENSE_MARKER} path is ${marker.path}. Expected ${LICENSE_PATH}.`);
  const base = readBlob(repo, marker.commit, LICENSE_PATH);
  if (!base) fail(`License marker commit ${marker.commit} has no ${LICENSE_PATH}.`);
  const theirs = readBlob(repo, head, LICENSE_PATH);
  let ours = null;
  if (fs.existsSync(licenseFile)) {
    const stat = fs.statSync(licenseFile);
    ours = { mode: modeFromStat(stat), content: fs.readFileSync(licenseFile) };
  }
  return { kind: "license", marker, base, theirs, ours, licenseFile, markerFile };
}

function hashStdin(scratch, content) {
  const result = spawnSync("git", ["-C", scratch, "hash-object", "--stdin"], {
    input: content,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr || "hash-object failed");
  return result.stdout.trim();
}

function finishLicense(repo, draft, scratch) {
  if (draft.missingMarker) return draft;
  const base = draft.base;
  const theirs = draft.theirs;
  const ours = draft.ours ? { ...draft.ours, sha: hashStdin(scratch, draft.ours.content) } : null;
  const decision = decideFile(repo, base, ours, theirs);
  const item = {
    kind: "license",
    conflicts: [],
    ops: [],
    notes: [],
    markerCommit: draft.marker.commit,
    markerPath: LICENSE_PATH,
    licenseFile: draft.licenseFile,
    localDir: path.dirname(draft.licenseFile),
  };
  if (decision.action === "conflict") item.conflicts.push({ rel: "PSTACK-LICENSE", reason: decision.reason });
  else if (decision.action === "write") {
    item.ops.push({ rel: "PSTACK-LICENSE", action: "write", content: decision.content, mode: decision.mode });
    item.notes.push({
      rel: "PSTACK-LICENSE",
      note: decision.local ? "merge, local edit kept" : "take upstream",
    });
  } else if (decision.action === "delete") {
    item.conflicts.push({ rel: "PSTACK-LICENSE", reason: "upstream license is missing" });
  } else if (decision.local) item.notes.push({ rel: "PSTACK-LICENSE", note: "local edit kept, upstream unchanged" });
  return item;
}

function listUpstreamSkills(repo, head) {
  const listing = git(repo, ["ls-tree", `${head}:${SKILLS_PREFIX}`]);
  const names = [];
  if (!listing.trim()) return names;
  for (const line of listing.trim().split("\n")) {
    const tab = line.indexOf("\t");
    const type = line.slice(0, tab).split(" ")[1];
    if (type === "tree") names.push(line.slice(tab + 1));
  }
  return names.sort();
}

function classify(item) {
  if (item.removed) return "removed";
  if (item.conflicts.length) return "conflict";
  const takes = item.notes.some((note) => note.note === "take upstream" || note.note === "delete, removed upstream");
  const merges = item.notes.some((note) => note.note === "merge, local edit kept");
  const local = item.notes.some((note) => note.note.startsWith("local edit"));
  if (merges || (takes && local)) return "merge";
  if (takes) return "take";
  if (local) return "local";
  return "unchanged";
}

function buildPlan(repo, skillsDir, head) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pstack-hash-"));
  git(scratch, ["init", "-q"]);
  const names = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const marked = [];
  const skipped = [];
  for (const name of names) {
    const localDir = path.join(skillsDir, name);
    const markerFile = path.join(localDir, MARKER);
    if (!fs.existsSync(markerFile)) {
      skipped.push(name);
      continue;
    }
    const marker = parseMarker(fs.readFileSync(markerFile, "utf8"), markerFile);
    marked.push(planFolder(repo, scratch, name, { ...marker, localDir }, head));
  }
  const upstreamNames = new Set(listUpstreamSkills(repo, head));
  const localNames = new Set(names);
  const added = [];
  const blocked = [];
  for (const name of upstreamNames) {
    if (marked.some((item) => item.name === name)) continue;
    if (localNames.has(name)) blocked.push(name);
    else added.push(name);
  }
  const license = finishLicense(repo, planLicense(repo, skillsDir, head), scratch);
  fs.rmSync(scratch, { recursive: true, force: true });
  return { head, marked, skipped, added, blocked, license };
}

function render(plan, dryRun) {
  const lines = [];
  lines.push(dryRun ? "pstack-sync dry run" : "pstack-sync apply");
  lines.push(`upstream: ${UPSTREAM_URL}`);
  lines.push(`head: ${plan.head}`);
  const groups = { unchanged: [], take: [], merge: [], local: [], conflict: [], removed: [] };
  for (const item of plan.marked) groups[classify(item)].push(item);
  const conflictCount = groups.conflict.length + plan.license.conflicts.length;
  if (conflictCount) {
    lines.push(`Stopped: ${conflictCount} conflict${conflictCount === 1 ? "" : "s"}. No files written.`);
  }
  lines.push("");
  lines.push(`Unchanged: ${groups.unchanged.length} folder${groups.unchanged.length === 1 ? "" : "s"}`);
  if (groups.unchanged.length) lines.push(groups.unchanged.map((item) => item.name).join(", "));
  const section = (title, items) => {
    lines.push("");
    lines.push(title);
    if (!items.length) lines.push("(none)");
    for (const item of items) {
      lines.push(`- ${item.name}`);
      if (!item.conflicts.length) {
        for (const note of item.notes) lines.push(`  ${note.note}: ${note.rel}`);
      }
      for (const conflict of item.conflicts) lines.push(`  conflict: ${conflict.rel} (${conflict.reason})`);
      if (item.removed) lines.push("  upstream path is gone. Folder kept.");
      if (!item.removed && item.markerCommit !== plan.head && !item.conflicts.length) {
        lines.push(`  marker: ${item.markerCommit} -> ${plan.head}`);
      }
    }
  };
  section("Take upstream (no local edit):", groups.take);
  section("Merge (upstream applied, local edits kept):", groups.merge);
  section("Local edits kept, upstream unchanged:", groups.local);
  section("Conflicts:", groups.conflict);
  lines.push("");
  lines.push("New upstream skills:");
  lines.push(plan.added.length ? plan.added.map((name) => `- ${name}`).join("\n") : "(none)");
  lines.push("");
  lines.push("New upstream skills blocked by an unmarked folder:");
  lines.push(plan.blocked.length ? plan.blocked.map((name) => `- ${name}`).join("\n") : "(none)");
  section("Marked skills missing upstream (not deleted):", groups.removed);
  lines.push("");
  lines.push("Skipped (no .pstack-origin):");
  lines.push(plan.skipped.length ? plan.skipped.join(", ") : "(none)");
  lines.push("");
  if (plan.license.missingMarker) lines.push("License: no PSTACK-LICENSE.origin, file left untouched");
  else if (plan.license.conflicts.length) {
    lines.push(
      `License: conflict: ${plan.license.conflicts.map((item) => `${item.rel} (${item.reason})`).join("; ")}`,
    );
  } else if (plan.license.notes.length) {
    lines.push(`License: ${plan.license.notes.map((note) => `${note.note}: ${note.rel}`).join("; ")}`);
    if (plan.license.markerCommit !== plan.head) {
      lines.push(`License marker: ${plan.license.markerCommit} -> ${plan.head}`);
    }
  } else lines.push("License: unchanged");
  return `${lines.join("\n")}\n`;
}

function writeFile(abs, content, mode) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  fs.chmodSync(abs, mode);
}

function pruneEmpty(dir, root) {
  if (dir === root) return;
  if (!fs.existsSync(dir)) return;
  const names = fs.readdirSync(dir);
  if (names.length === 0) {
    fs.rmdirSync(dir);
    pruneEmpty(path.dirname(dir), root);
  }
}

function applyFolder(repo, item, head) {
  for (const op of item.ops) {
    const abs = path.join(item.localDir, op.rel);
    if (op.action === "write") writeFile(abs, op.content, op.mode);
    else if (op.action === "delete") {
      fs.rmSync(abs, { force: true });
      pruneEmpty(path.dirname(abs), item.localDir);
    }
  }
  if (item.markerCommit !== head || item.ops.length) {
    fs.writeFileSync(
      path.join(item.localDir, MARKER),
      markerText(FOLDER_BLURB, item.markerPath, head),
    );
  }
}

function applyAdded(repo, skillsDir, name, head) {
  const tree = readTree(repo, head, `${SKILLS_PREFIX}/${name}`);
  const localDir = path.join(skillsDir, name);
  fs.mkdirSync(localDir, { recursive: true });
  for (const [rel, entry] of tree) {
    writeFile(path.join(localDir, rel), blob(repo, entry.sha), entry.mode);
  }
  fs.writeFileSync(
    path.join(localDir, MARKER),
    markerText(FOLDER_BLURB, `${SKILLS_PREFIX}/${name}`, head),
  );
}

function applyLicense(item, head) {
  for (const op of item.ops) {
    if (op.action === "write") writeFile(item.licenseFile, op.content, op.mode);
  }
  if (item.markerCommit !== head || item.ops.length) {
    fs.writeFileSync(
      path.join(item.localDir, LICENSE_MARKER),
      markerText(LICENSE_BLURB, LICENSE_PATH, head),
    );
  }
}

function ensureUpstream(cache) {
  if (fs.existsSync(path.join(cache, ".git"))) {
    git(cache, ["fetch", "--filter=blob:none", "origin", "main"]);
    git(cache, ["checkout", "-q", "main"]);
    git(cache, ["reset", "--hard", "origin/main"]);
    return cache;
  }
  fs.rmSync(cache, { recursive: true, force: true });
  const result = spawnSync(
    "git",
    ["clone", "--filter=blob:none", "--branch", "main", UPSTREAM_URL, cache],
    { encoding: "utf8" },
  );
  if (result.status !== 0) fail((result.stderr || "git clone failed").trim());
  return cache;
}

function defaultRepo() {
  return path.resolve(scriptDir, "../../..");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      "Usage: node sync.mjs [--dry-run] [--repo <root>] [--upstream <checkout>]\n",
    );
    return;
  }
  const repoRoot = path.resolve(opts.repo || defaultRepo());
  const skillsDir = path.join(repoRoot, ".claude", "skills");
  if (!fs.existsSync(skillsDir)) fail(`No skills directory at ${skillsDir}`);
  const upstream = opts.upstream
    ? path.resolve(opts.upstream)
    : ensureUpstream(path.join(os.tmpdir(), "pstack-sync-upstream"));
  if (!fs.existsSync(path.join(upstream, ".git"))) fail(`Not a git checkout: ${upstream}`);
  const head = git(upstream, ["rev-parse", "HEAD"]).trim();
  const plan = buildPlan(upstream, skillsDir, head);
  process.stdout.write(render(plan, opts.dryRun));
  const conflicted =
    plan.marked.some((item) => item.conflicts.length) || plan.license.conflicts.length > 0;
  if (conflicted) process.exit(2);
  if (opts.dryRun) return;
  for (const item of plan.marked) {
    if (!item.removed) applyFolder(upstream, item, head);
  }
  for (const name of plan.added) applyAdded(upstream, skillsDir, name, head);
  if (!plan.license.missingMarker) applyLicense(plan.license, head);
}

main();
