# pstack sync setup guide

How to make `/pstack-sync` work fully in a repository, and what to watch for.

## Overview

A repo is fully set up for pstack sync when it has the sync skill, a marker on every vendored skill folder, the license with its own marker, and the Claude Code adaptation files. Without the markers, `/pstack-sync` treats every folder as local and updates nothing.

pstack is Lauren Tan's skill pack in [cursor/plugins](https://github.com/cursor/plugins) under `pstack/`. The `pstack-sync` skill three-way-merges each marked folder: the base is the folder at its marker commit, ours is the repo, and theirs is upstream `main`. Local edits survive. Overlapping edits stop the whole run with exit code 2, and nothing is written.

| Path in the repo | What it is | Updated by the sync? |
| --- | --- | --- |
| `.claude/skills/pstack-sync/` | `SKILL.md`, `sync.mjs`, `sync.test.mjs`, this guide. The sync tool itself, with no marker | No |
| `.claude/skills/<name>/.pstack-origin` | One marker per vendored skill | Yes |
| `.claude/skills/PSTACK-LICENSE` + `PSTACK-LICENSE.origin` | Upstream `pstack/LICENSE` (MIT) and its marker | Yes |
| `.claude/pstack/README.md` | What was vendored, from which commit, and what was adapted | No, by hand |
| `.claude/pstack/claude-code.md` | Map from Cursor names (`Task`, `AskQuestion`, model slugs) to Claude Code names | No, by hand |
| `.claude/agents/poteto-agent.md`, `comment-sicko.md` | The two subagents pstack spawns | No, by hand |
| Adapted `poteto-mode`, `poteto-help`, `setup-pstack`, `automate-me` | Rewritten for Claude Code. They are marked, so the sync keeps the local edits | Yes, merged |

Copy these files from any repo that already has them set up.

## First-time setup in a new repository

Do this once per repo. After it, every later sync is the routine run in the next section. Work on a branch and open one PR.

1. **Copy the sync skill.** Copy this folder to `.claude/skills/pstack-sync/`. Run `node --test .claude/skills/pstack-sync/sync.test.mjs` to check it works.
2. **Run the dry run.** `node .claude/skills/pstack-sync/sync.mjs --dry-run` from the repo root. In a repo with no markers it lists every upstream skill under "New upstream skills" and names any blocked by an existing folder of the same name.
3. **Run the sync.** `node .claude/skills/pstack-sync/sync.mjs` adds each new skill with a `.pstack-origin` at upstream `main`. Folders that already exist without a marker are skipped. In one repo, `tdd` and `teach` were skipped this way because the repo's own skills use those names.
4. **Add the license by hand.** The script only updates the license once `PSTACK-LICENSE.origin` exists. Copy upstream `pstack/LICENSE` to `.claude/skills/PSTACK-LICENSE` and write the marker (format in [Marker file formats](#marker-file-formats)) at the same commit the sync used.
5. **Bring over the Claude Code adaptations.** From a repo that already has them, copy `.claude/pstack/`, `.claude/agents/poteto-agent.md`, `.claude/agents/comment-sicko.md`, and the four folders `poteto-mode`, `poteto-help`, `setup-pstack` and `automate-me`. Copy those four with their own `.pstack-origin` files, replacing the raw upstream versions. Their older marker commits are what let the merge treat the Claude Code text as a local edit.
6. **Sync again.** Run the dry run, then the sync. Adapted folders show up as Merge or Conflict. Resolve any conflict as in [Resolving conflicts](#resolving-conflicts).
7. **Fix repo-specific text.** In `.claude/pstack/README.md`: the source commit and date, the skill count, which upstream skills were skipped, and any link to a doc that only exists in the source repo. In `automate-me/SKILL.md`: the example transcript path names the repo (`/home/user/<repo>` becomes `-home-user-<repo>`).
8. **Confirm and open the PR.** A last dry run must show Take upstream, Merge, Conflicts and New upstream skills all `(none)`, and `License: unchanged`.

## Routine sync steps

Once a repo is set up, a sync is one command in Claude Code: type `/pstack-sync`. It runs these steps.

1. Read `.claude/skills/pstack-sync/SKILL.md` and `.claude/pstack/README.md`. The repo's `AGENTS.md` wins where they disagree.
2. Dry run: `node .claude/skills/pstack-sync/sync.mjs --dry-run`. Read the upstream commit, the folders it would change, the local edits it keeps, conflicts, new skills, and marked skills that upstream no longer has.
3. If it says `Stopped`, change nothing and resolve the conflicts first.
4. Branch off `main`.
5. Run `node .claude/skills/pstack-sync/sync.mjs`, then the dry run again. Take upstream, Merge and Conflicts must all be `(none)`.
6. Open one PR. Its body says what changed upstream, which local edits were kept, and any conflict.

Useful flags: `--upstream <path>` reads a local clone of cursor/plugins instead of cloning into a temp folder, and never writes to it. `node --test .claude/skills/pstack-sync/sync.test.mjs` tests the merge logic.

The script never deletes. A skill renamed upstream shows up as a missing marked skill plus a new one, and the old folder stays until you remove it.

## Resolving conflicts

When the dry run lists a conflict, look at what upstream changed before deciding. Most conflicts in the adapted skills are upstream editing Cursor or Gemini model slugs, which the Claude Code versions don't use.

1. Get the three versions of the file: base at the marker commit, theirs at upstream `main`, and ours from the repo. With a clone of cursor/plugins: `git show <marker-commit>:pstack/skills/<name>/SKILL.md > base` and `git show <head>:pstack/skills/<name>/SKILL.md > theirs`.
2. See what upstream changed: `git diff <marker-commit> <head> -- pstack/skills/<name>/`.
3. Merge by hand: `git merge-file -p ours base theirs > merged` and read each conflict block.
4. Decide each block:
   - Upstream only changed Cursor slugs, Gemini seats or Cursor-only features: keep ours.
   - Upstream changed real behaviour (a new step, a fixed rule): carry it into our text, in Claude Code names.
5. Write the result to the repo file, then set the `commit:` line in that folder's `.pstack-origin` to the upstream head commit. That records that this upstream version has been merged.
6. Run the dry run again. The folder now shows under "Local edits kept, upstream unchanged", and Conflicts is `(none)`.

In one real sync, `poteto-mode` and `setup-pstack` conflicted because upstream swapped `gemini-4-carbon-high` for `gemini-4-neon-xhigh`. Both adapted files use `inherit-parent` in place of Gemini, so the local text was kept and the markers were moved forward.

## Marker file formats

Both markers are four lines of plain text. The script reads the `upstream:`, `path:` and `commit:` lines.

A skill folder's `.pstack-origin`:

```
This folder is vendored from pstack. pstack-sync updates only folders that contain this file.
upstream: https://github.com/cursor/plugins
path: pstack/skills/<name>
commit: <40-character upstream commit>
```

`.claude/skills/PSTACK-LICENSE.origin`, beside `PSTACK-LICENSE`:

```
This file is vendored from pstack. It is the upstream license, not a skill folder, so the marker sits beside PSTACK-LICENSE.
upstream: https://github.com/cursor/plugins
path: pstack/LICENSE
commit: <40-character upstream commit>
```

The `commit:` is the merge base for the next sync. Set it only to an upstream commit whose content is fully merged into the folder. A commit that is too old makes the next sync replay changes; one that is too new silently drops upstream changes.

## Gotchas

- **No markers means no sync.** A repo whose skills were copied by hand has no `.pstack-origin` files. The sync then skips every folder and only adds skills it doesn't have yet. Add markers through the first-time setup, never by writing today's upstream commit onto old copies, which would hide every upstream change since they were copied.
- **Name clashes are skipped silently.** An upstream skill whose name matches one of your own folders is listed under "blocked by an unmarked folder" and never synced. Rename your folder if you want the upstream one.
- **The license is not automatic.** Without `PSTACK-LICENSE.origin` the report says `License: no PSTACK-LICENSE.origin` and copies nothing.
- **Adaptation files are copied by hand.** `.claude/pstack/` and `.claude/agents/` have no markers. After a big upstream change, diff upstream `pstack/agents/` and `pstack/docs/harness/claude-code.md` against them yourself.
- **Repo names leak into copied text.** `automate-me` and `.claude/pstack/README.md` name the repo they were adapted in. Fix them after copying.
- **Reading cursor/plugins from a cloud session.** `gh api` may be refused for repos outside the session's scope, but a plain `git clone https://github.com/cursor/plugins` works. Pass that clone with `--upstream` to avoid a second clone.
- **The first sync is large.** Expect about 57 skills and 650 files. `statechart` alone is about 4.8 MB. The script has no exclude list, so a skill folder you delete comes back under "New upstream skills" on the next run. To keep one out for good, leave an unmarked folder with that name, which blocks it.

## Checklist and prompt to hand to Claude

A repo is done when every box is ticked.

- [ ] `.claude/skills/pstack-sync/` is present and `node --test .claude/skills/pstack-sync/sync.test.mjs` passes
- [ ] Every vendored skill folder has a `.pstack-origin`
- [ ] `PSTACK-LICENSE` and `PSTACK-LICENSE.origin` are in `.claude/skills/`
- [ ] `.claude/pstack/README.md` and `claude-code.md` are present and name this repo, its sync commit and its skipped skills
- [ ] `.claude/agents/poteto-agent.md` and `comment-sicko.md` are present
- [ ] `poteto-mode`, `poteto-help`, `setup-pstack` and `automate-me` are the Claude Code versions
- [ ] The repo's `AGENTS.md` or `CLAUDE.md` points to `.claude/pstack/README.md` and `/pstack-sync`
- [ ] A dry run shows Take upstream, Merge, Conflicts and New upstream skills all `(none)`, and `License: unchanged`

Prompt for a new repo:

```
Set up pstack sync in this repo by following .claude/skills/pstack-sync/SETUP.md.
Copy the Claude Code adaptation files from <source repo>.
Resolve any conflict in the adapted skills as the guide says,
fix repo-specific text, and open one PR.
```

For a repo that is already set up, type `/pstack-sync`.
