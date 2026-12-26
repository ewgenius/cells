# cells

Entity Component System written in Blood.

`cells` provides a modular ECS core with optional packages for derive macros, spatial indexing, networking, transactions, scheduling, physics, and scripting.

## Contents

- [Examples](examples/README.md): runnable examples and WebGPU demos.
- [Benchmarks](benches/README.md): benchmark suite and results.

## Packages

| Package | Path | Description |
|---|---|---|
| `cells` | `pkg/cells` | Core ECS world, archetypes, queries, relations, commands, and events. |
| `cells.derive` | `pkg/cells-derive` | Compile-time component derive macro. |
| `cells.spatial` | `pkg/cells-spatial` | 2D and 3D spatial hash grid, Morton order, and area-of-interest tracking. |
| `cells.net` | `pkg/cells-net` | Rollback snapshots, delta sync, rewind, and world checksums. |
| `cells.tx` | `pkg/cells-tx` | Multi-actor undo/redo journal, operation deduplication, and overlays. |
| `cells.sched` | `pkg/cells-sched` | Chunk-parallel runner and deterministic command buffer merge. |
| `cells.physics` | `pkg/cells-physics` | 3D and 4D XPBD rigid-body and articulated physics engine. |
| `plasmascript` | `pkg/plasmascript` | Embedded scripting VM with ECS hooks and coroutines. |

## Install

Add `cells` to your Blood project:

```sh
blood pkg add github:ewgenius/cells@v0.0.1 --path=pkg/cells
blood pkg lock
```

Add optional packages the same way:

```sh
blood pkg add github:ewgenius/cells@v0.0.1 --path=pkg/cells-physics
blood pkg add github:ewgenius/cells@v0.0.1 --path=pkg/cells-spatial
blood pkg add github:ewgenius/cells@v0.0.1 --path=pkg/cells-sched --caps=Scheduler
```

## Quickstart

Install [Blood](https://github.com/anomalyco/blood), lock dependencies, and run the tests:

```sh
blood pkg lock
blood load .
blood check && blood test --release && blood lint
```
