# cells

General-purpose, pure-Blood (`0.0.21+`), zero-`unsafe`, `caps: []` Entity Component System.

## Context Pointers

- Blood language skill: `.agents/skills/blood/SKILL.md` (machine-local symlink; on a fresh clone after installing Blood, run `mkdir -p .agents/skills && ln -sfn ~/.blood/default/share/skill .agents/skills/blood`)

## Hard Invariants

- **Zero `unsafe` workspace-wide.** Use safe Blood stdlib intrinsics (`std.buf.*`, `std.bytes.*`, `std.simd.*`).
- **`pkg/cells` is `caps: []` and zero-dep** (runtime). Keep `cells-derive`, `cells-spatial`, `cells-net`, and `cells-tx` at `caps: []` as well.
- **Deterministic by construction.** Fixed iteration order and explicit `@overflow(wrap)` on wrapping arithmetic.
- **Zero-allocation steady-state loops.** Enforce hot-loop budgets with `@budget(max_heap_allocs: 0, max_buffer_copies: 0)` in `*_tests.blood` wrapper functions.
- **No domain leakage into core.** `pkg/cells` stays strictly application-agnostic—no rendering, transport, persistence, or domain-specific assumptions.

## Workspace Packages

```text
workspace.blood
├── pkg/cells          # caps: []           — zero-dep ECS core (test_dep: verify)
├── pkg/cells-derive   # caps: []           — @derive(cells.Component) via std.meta.DerivePlan
├── pkg/cells-spatial  # caps: []           — spatial hash grid, Morton order, Roaring AOI (dep: bitmap)
├── pkg/cells-net      # caps: []           — rollback snapshots, deltas, lag-comp rewind, checksum
├── pkg/cells-tx       # caps: []           — actor/turn undo-redo, OpId idempotency, 3-scope policy, overlay
└── pkg/cells-sched    # caps: [.Scheduler] — chunk-parallel runner & deterministic CommandBuffer merge
```

## Build & Verification

- **Inner loop:** `blood test --release` (or `blood test --engine vm` for pure-logic tests; note Linux `blood 0.0.19` default `--dev` native tests can hit a precompiled `std-store` TLS mismatch with `ld.bfd` on multi-package workspaces).
- **Finish gate:** `blood check && blood test --release && blood lint`
- **Inspect workspace:** `blood map --sig ...`, `blood show <sym>`
