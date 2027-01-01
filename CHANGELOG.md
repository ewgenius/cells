# Changelog

## v0.0.6 (2027-01-01)

Cells v0.0.6 updates the workspace for Blood 0.0.30, rebuilds all WebAssembly demos with smaller binaries, ships the redesigned `/docs` showcases, and adds automated release tooling.

## Workspace

- Upgrade `package.lock` to Blood `0.0.30` (`c28f09053cb2`).
- Bump all workspace package versions and `cells.version()` to `0.0.6`.

## Examples & Games

- Migrate `examples/ecosystem-ui/render.blood` from `tui.Color` to `ui.tokens.PackedColor`.
- Migrate `examples/rts-gpu/package.blood` and `games/bloodstream-desktop/package.blood` from legacy platform `Link` fields to `Ffi.links`.
- Add the missing direct `ui.tokens` dependency to `games/bloodstream-desktop/package.blood`.
- Remove the unused CLI `main()` stub and `entry` from `games/bloodstream` so `bloodstream-game` serves cleanly as a shared library and WASM `cdylib` package.

## Web & Docs

- Rebuild all 8 WebAssembly demo modules (`artery`, `bloodstream-game`, `docs`, `flock`, `matrix`, `neoncity`, `robot`, `tesseract`) on Blood `0.0.30`.
- Rebuild `/docs` with the abyssal telemetry showcases (`SwarmLab`, `SectorLab`, `SonarLab`, `LeviathanLab`), dark-red palette, and header matching the main landing page.
- Update install snippets and regenerate `apps/web/public/og.png` for `v0.0.6`.

## Tooling

- Add `scripts/release.mjs` and `.agents/skills/release/SKILL.md` to automate version bumps, changelog updates, tagging, GitHub Release publishing, and optional `cells-web` deploys.

## Install

```sh
blood pkg add github:ewgenius/cells@v0.0.6 --path=pkg/cells
```
