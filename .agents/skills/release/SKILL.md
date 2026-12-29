---
name: release
description: Bump workspace versions, write the changelog, tag, push, publish a GitHub Release, and optionally deploy cells-web. Use when cutting or publishing a cells release.
---

# Release

Use [`scripts/release.mjs`](../../../scripts/release.mjs) for every release step except writing the changelog. You draft the changelog yourself from Git history.

## Steps

1. Inspect release scope:
   ```sh
   node scripts/release.mjs context <patch|minor|major|X.Y.Z>
   ```
   Confirm the current version, target version, previous tag, commit list, and changed `pkg/` paths.

2. Draft the changelog from those commits and write it to `/tmp/cells-release-notes.md`:
   - Open with one short sentence stating what the release delivers.
   - Group changes by package (`cells`, `cells.derive`, `cells.spatial`, `cells.net`, `cells.tx`, `cells.sched`, `cells.physics`, `plasmascript`) and `Docs` as needed.
   - Put breaking renames under `## Breaking renames` when bumping `0.0.x` APIs.
   - End with an `## Install` block using `blood pkg add github:ewgenius/cells@v<next> --path=pkg/cells`.
   - Use plain active sentences and standard ASCII dashes (`-`, never em-dashes).

3. Run the release script (add `--deploy` when deploying `cells-web`):
   ```sh
   node scripts/release.mjs run <patch|minor|major|X.Y.Z> --notes-file /tmp/cells-release-notes.md [--deploy]
   ```
   Preview first with `--dry-run` when cutting a major/minor bump or checking modified files.

4. Verify completion and clean up:
   - Confirm the printed GitHub Release URL exists and matches `v<next>`.
   - Delete `/tmp/cells-release-notes.md`.
   - If `--deploy` ran, verify `https://cells-web.hey-5fb.workers.dev/docs` serves HTTP 200.

## Done When

All `pkg/*/package.blood` versions, `pkg/cells/cells.blood`, version tests, install snippets, `apps/web/public/og.png`, `CHANGELOG.md`, Git tag `v<next>`, `origin/main`, and the GitHub Release match `<next>`, and `/tmp/cells-release-notes.md` is deleted.
