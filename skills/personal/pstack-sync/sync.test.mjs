import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "sync.mjs");

function git(repo, args) {
  const result = spawnSync(
    "git",
    ["-C", repo, "-c", "user.email=test@example.com", "-c", "user.name=Test", ...args],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `git ${args.join(" ")}`);
  return result.stdout.trim();
}

function write(file, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.chmodSync(file, mode);
}

function marker(commit, skill) {
  return (
    "This folder is vendored from pstack. pstack-sync updates only folders that contain this file.\n" +
    "upstream: https://github.com/cursor/plugins\n" +
    `path: pstack/skills/${skill}\n` +
    `commit: ${commit}\n`
  );
}

function licenseMarker(commit) {
  return (
    "This file is vendored from pstack. It is the upstream license, not a skill folder, so the marker sits beside PSTACK-LICENSE.\n" +
    "upstream: https://github.com/cursor/plugins\n" +
    "path: pstack/LICENSE\n" +
    `commit: ${commit}\n`
  );
}

function upstreamRepo(dir) {
  const repo = path.join(dir, "upstream");
  fs.mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  write(path.join(repo, "pstack/skills/kept/SKILL.md"), "alpha\nbeta\ngamma\ndelta\nepsilon\n");
  write(path.join(repo, "pstack/skills/kept/note.md"), "note\n");
  write(path.join(repo, "pstack/skills/fast/SKILL.md"), "one\ntwo\n");
  write(path.join(repo, "pstack/skills/fast/old.md"), "old\n");
  write(path.join(repo, "pstack/skills/fast/run.sh"), "#!/bin/sh\necho base\n", 0o755);
  write(path.join(repo, "pstack/skills/gone/SKILL.md"), "gone\n");
  write(path.join(repo, "pstack/LICENSE"), "MIT\nbase\nmid\nend\ntail\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]);

  write(path.join(repo, "pstack/skills/kept/SKILL.md"), "alpha\nbeta\ngamma\ndelta\nupstream\n");
  write(path.join(repo, "pstack/skills/fast/SKILL.md"), "one\ntwo\nthree\n");
  fs.rmSync(path.join(repo, "pstack/skills/fast/old.md"));
  write(path.join(repo, "pstack/skills/fast/extra.md"), "extra\n");
  write(path.join(repo, "pstack/skills/fast/run.sh"), "#!/bin/sh\necho head\n", 0o755);
  fs.rmSync(path.join(repo, "pstack/skills/gone"), { recursive: true });
  write(path.join(repo, "pstack/skills/fresh/SKILL.md"), "fresh\n");
  write(path.join(repo, "pstack/skills/mine/SKILL.md"), "upstream mine\n");
  write(path.join(repo, "pstack/LICENSE"), "MIT\nbase\nmid\nend\nupstream\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "head"]);
  const head = git(repo, ["rev-parse", "HEAD"]);
  return { repo, base, head };
}

function localRepo(dir, base) {
  const root = path.join(dir, "local");
  const skills = path.join(root, ".claude/skills");
  write(path.join(skills, "kept/SKILL.md"), "alpha\nlocal\ngamma\ndelta\nepsilon\n");
  write(path.join(skills, "kept/note.md"), "note\n");
  write(path.join(skills, "kept/mine.txt"), "stay\n");
  write(path.join(skills, "kept/.pstack-origin"), marker(base, "kept"));
  write(path.join(skills, "fast/SKILL.md"), "one\ntwo\n");
  write(path.join(skills, "fast/old.md"), "old\n");
  write(path.join(skills, "fast/run.sh"), "#!/bin/sh\necho base\n", 0o755);
  write(path.join(skills, "fast/.pstack-origin"), marker(base, "fast"));
  write(path.join(skills, "gone/SKILL.md"), "gone\n");
  write(path.join(skills, "gone/.pstack-origin"), marker(base, "gone"));
  write(path.join(skills, "mine/SKILL.md"), "local mine\n");
  write(path.join(skills, "custom/SKILL.md"), "custom\n");
  write(path.join(skills, "PSTACK-LICENSE"), "MIT\nlocal\nmid\nend\ntail\n");
  write(path.join(skills, "PSTACK-LICENSE.origin"), licenseMarker(base));
  return root;
}

function run(root, upstream, dryRun) {
  const args = [script, "--repo", root, "--upstream", upstream];
  if (dryRun) args.push("--dry-run");
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

test("dry run changes nothing, apply merges, second run does not write", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pstack-sync-"));
  const { repo, base, head } = upstreamRepo(dir);
  const root = localRepo(dir, base);
  const skills = path.join(root, ".claude/skills");
  const before = fs.readFileSync(path.join(skills, "kept/SKILL.md"));

  const dry = run(root, repo, true);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /pstack-sync dry run/);
  assert.match(dry.stdout, new RegExp(`head: ${head}`));
  assert.match(dry.stdout, /merge, local edit kept: SKILL.md/);
  assert.match(dry.stdout, /take upstream: SKILL.md/);
  assert.match(dry.stdout, /delete, removed upstream: old.md/);
  assert.match(dry.stdout, /- fresh/);
  assert.match(dry.stdout, /- gone/);
  assert.match(dry.stdout, /Skipped \(no \.pstack-origin\):\ncustom, mine|mine, custom/);
  assert.deepEqual(fs.readFileSync(path.join(skills, "kept/SKILL.md")), before);
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  const applied = run(root, repo, false);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(fs.readFileSync(path.join(skills, "kept/SKILL.md"), "utf8"), "alpha\nlocal\ngamma\ndelta\nupstream\n");
  assert.equal(fs.readFileSync(path.join(skills, "kept/mine.txt"), "utf8"), "stay\n");
  assert.equal(fs.readFileSync(path.join(skills, "fast/SKILL.md"), "utf8"), "one\ntwo\nthree\n");
  assert.equal(fs.existsSync(path.join(skills, "fast/old.md")), false);
  assert.equal(fs.readFileSync(path.join(skills, "fast/extra.md"), "utf8"), "extra\n");
  assert.equal(fs.readFileSync(path.join(skills, "fast/run.sh"), "utf8"), "#!/bin/sh\necho head\n");
  assert.equal(fs.statSync(path.join(skills, "fast/run.sh")).mode & 0o111, 0o111);
  assert.equal(fs.readFileSync(path.join(skills, "gone/SKILL.md"), "utf8"), "gone\n");
  assert.equal(fs.existsSync(path.join(skills, "gone/.pstack-origin")), true);
  assert.equal(fs.readFileSync(path.join(skills, "fresh/SKILL.md"), "utf8"), "fresh\n");
  assert.match(fs.readFileSync(path.join(skills, "fresh/.pstack-origin"), "utf8"), new RegExp(`commit: ${head}`));
  assert.equal(fs.readFileSync(path.join(skills, "mine/SKILL.md"), "utf8"), "local mine\n");
  assert.equal(fs.existsSync(path.join(skills, "mine/.pstack-origin")), false);
  assert.equal(fs.readFileSync(path.join(skills, "custom/SKILL.md"), "utf8"), "custom\n");
  assert.equal(fs.readFileSync(path.join(skills, "PSTACK-LICENSE"), "utf8"), "MIT\nlocal\nmid\nend\nupstream\n");
  assert.match(fs.readFileSync(path.join(skills, "kept/.pstack-origin"), "utf8"), new RegExp(`commit: ${head}`));
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  const again = run(root, repo, true);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Take upstream \(no local edit\):\n\(none\)/);
  assert.match(again.stdout, /Merge \(upstream applied, local edits kept\):\n\(none\)/);
  assert.match(again.stdout, /Conflicts:\n\(none\)/);
  assert.match(again.stdout, /local edit kept, upstream unchanged: SKILL.md/);
  assert.match(again.stdout, /local edit kept, upstream unchanged: mine.txt/);
  assert.match(again.stdout, /- gone/);
});

test("a conflict writes nothing and exits 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pstack-sync-conflict-"));
  const repo = path.join(dir, "upstream");
  fs.mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  write(path.join(repo, "pstack/skills/clash/SKILL.md"), "red\nblue\n");
  write(path.join(repo, "pstack/skills/fast/SKILL.md"), "one\n");
  write(path.join(repo, "pstack/LICENSE"), "MIT\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]);
  write(path.join(repo, "pstack/skills/clash/SKILL.md"), "red\ngreen\n");
  write(path.join(repo, "pstack/skills/fast/SKILL.md"), "one\ntwo\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "head"]);

  const root = path.join(dir, "local");
  const skills = path.join(root, ".claude/skills");
  write(path.join(skills, "clash/SKILL.md"), "red\nyellow\n");
  write(path.join(skills, "clash/.pstack-origin"), marker(base, "clash"));
  write(path.join(skills, "fast/SKILL.md"), "one\n");
  write(path.join(skills, "fast/.pstack-origin"), marker(base, "fast"));
  write(path.join(skills, "PSTACK-LICENSE"), "MIT\n");
  write(path.join(skills, "PSTACK-LICENSE.origin"), licenseMarker(base));

  const dry = run(root, repo, true);
  assert.equal(dry.status, 2, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /Stopped: 1 conflict/);
  assert.match(dry.stdout, /conflict: SKILL.md \(both sides changed this file\)/);
  assert.equal(fs.readFileSync(path.join(skills, "fast/SKILL.md"), "utf8"), "one\n");

  const applied = run(root, repo, false);
  assert.equal(applied.status, 2, applied.stderr);
  assert.equal(fs.readFileSync(path.join(skills, "clash/SKILL.md"), "utf8"), "red\nyellow\n");
  assert.equal(fs.readFileSync(path.join(skills, "fast/SKILL.md"), "utf8"), "one\n");
  assert.match(fs.readFileSync(path.join(skills, "fast/.pstack-origin"), "utf8"), new RegExp(`commit: ${base}`));
});
