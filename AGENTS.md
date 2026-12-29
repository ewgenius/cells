# cells

Entity Component System written in Blood.

## Setup

Link the Blood language skill on a fresh clone:

```sh
mkdir -p .agents/skills
ln -sfn ~/.blood/default/share/skill .agents/skills/blood
```

## Rules

- Keep `pkg/cells` application-agnostic. Do not add rendering, transport, persistence, or domain code to `pkg/cells`.
- Keep iteration order deterministic. Mark wrapping arithmetic explicitly where wrap behavior is intended.
- Keep steady-state hot loops free of heap allocations and buffer copies. Verify hot loops in `*_tests.blood`.

## Workspace Packages

```text
workspace.blood
├── pkg/cells          : core ECS
├── pkg/cells-derive   : component derive macro
├── pkg/cells-spatial  : spatial hash grid, Morton order, Roaring AOI
├── pkg/cells-net      : rollback snapshots, deltas, rewind, checksum
├── pkg/cells-tx       : undo/redo journal, OpId deduplication, overlay
├── pkg/cells-sched    : chunk-parallel runner and deterministic CommandBuffer merge
├── pkg/cells-physics  : 3D and 4D XPBD physics engine
└── pkg/plasmascript   : embedded scripting VM
```

## Build and Verification

- Run tests: `blood test --release` (or `blood test --engine vm` for logic-only tests).
- Run the full check before finishing: `blood check && blood test --release && blood lint`.
- Inspect workspace symbols: `blood map --sig ...`, `blood show <sym>`.
- Cut and publish releases with `node scripts/release.mjs` (see [.agents/skills/release/SKILL.md](.agents/skills/release/SKILL.md) for drafting the changelog).
