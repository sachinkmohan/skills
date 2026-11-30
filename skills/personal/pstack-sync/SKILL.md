---
name: pstack-sync
description: "Use for /pstack-sync, \"sync pstack\", or updating the vendored pstack skills from upstream. Pulls upstream changes into marked folders, keeps local edits, and opens one PR."
disable-model-invocation: true
---

# pstack-sync

Pull changes from [cursor/plugins](https://github.com/cursor/plugins) `pstack/skills` into `.claude/skills/` and open one pull request. `sync.mjs` in this folder does the merge. Run it. Copying skill folders by hand drops the merge base the marker stores.

## What gets updated

A folder is vendored when it contains `.pstack-origin`. The marker records the upstream URL, the upstream path, and the commit last merged. The script updates only those folders.

A folder with no marker stays as it is. That covers this skill and any folder added in this repo. The script does not delete a folder.

## Merge

For each file in a marked folder, the base is that file at the marker commit, ours is this repo, and theirs is upstream `main`. The script keeps a local edit and applies upstream changes around it. When the two edits overlap, it stops and leaves that file unmerged. Any conflict exits 2 and writes nothing, including folders that would have merged cleanly.

An upstream skill that is not in this repo is added, with a marker at upstream `main`. If an unmarked folder already uses that name, the script reports it and leaves the folder alone.

A marked skill whose upstream path is gone is listed and kept. A rename upstream shows up as a missing skill plus a new one. The old folder stays until someone removes it.

Running the script again after a clean sync does not change file contents. Local edits upstream did not touch stay in the report.

## License

`PSTACK-LICENSE` is upstream `pstack/LICENSE`, copied here under that name. It is one file, so it has no `.pstack-origin`. A marker on `.claude/skills/` would cover every skill, including this one. `PSTACK-LICENSE.origin` records the same upstream, path, and commit, and the script merges that file the same way.

## Left out

`.claude/agents/` and `.claude/pstack/` stay as `.claude/pstack/README.md` describes them. This sync does not change them.

## Steps

First time in this repo, with no `.pstack-origin` markers yet? Follow [SETUP.md](./SETUP.md) instead.


1. Read this file and `.claude/pstack/README.md`. `AGENTS.md` wins where they disagree. The read is done when the marker rule and the conflict rule are the ones you are about to follow.
2. From the repo root, run `node .claude/skills/pstack-sync/sync.mjs --dry-run`. Done when the report names the upstream commit, each folder it would change, the local edits it would keep, any conflict, any new skill, and any marked skill upstream no longer has.
3. When the report says `Stopped`, leave every file as it is. Done when the reply lists each conflict path and the working tree matches the dry run.
4. When the dry run has no conflict, branch off `main`. Done when that branch is the one you will push, and `main` is unchanged.
5. Run `node .claude/skills/pstack-sync/sync.mjs`. Then run the dry run again. The second dry run is done when Take upstream, Merge, and Conflicts are all `(none)`.
6. Open one pull request against `main`. Done when the pull request is open and its body says what changed upstream, which local edits were kept, and any conflict from step 3. There is no Linear ticket unless one was named.

`node --test .claude/skills/pstack-sync/sync.test.mjs` checks the merge. `--upstream <checkout>` reads a local clone of `cursor/plugins` and does not write to it. Without that flag the script clones into a temp directory.
