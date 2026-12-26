# cells

> General-purpose, pure-Blood (`0.0.21+`), zero-`unsafe`, `caps: []` Entity Component System.

`cells` is a general-purpose, high-performance, flexible pure-Blood ECS core with opt-in modular layers (`cells.derive`, `cells.spatial`, `cells.net`, `cells.tx`, `cells.sched`) built on one cohesive, zero-`unsafe` architecture.

## Documentation

- [examples/README.md](examples/README.md) — 7 runnable examples covering core & opt-in layers
- [benches/](benches/) — adopted conventional ECS benchmarks (`blood bench benches`)

## Workspace Layout

| Package | Path | Caps | Role |
|---|---|---|---|
| `cells` | `pkg/cells` | `[]` | Zero-dep ECS core (`test_dep: verify`) |
| `cells.derive` | `pkg/cells-derive` | `[]` | `@derive(cells.Component)` compile-time derive macro |
| `cells.spatial` | `pkg/cells-spatial` | `[]` | 2D/3D spatial hash grid, Morton order, `bitmap.Roaring` AOI |
| `cells.net` | `pkg/cells-net` | `[]` | Selective rollback snapshots, dirty deltas, rewind, checksum |
| `cells.tx` | `pkg/cells-tx` | `[]` | Actor/turn undo-redo journal, `OpId` idempotency, overlay view |
| `cells.sched` | `pkg/cells-sched` | `[.Scheduler]` | Chunk-parallel runner & deterministic `CommandBuffer` merge |

## Quickstart

Install Blood `0.0.21+` from [anomalyco/blood](https://github.com/anomalyco/blood), link the bundled skill, lock dependencies, and run the checks:

```sh
mkdir -p .agents/skills
ln -sfn ~/.blood/default/share/skill .agents/skills/blood

blood pkg lock
blood load .
blood check && blood test --release && blood lint
```
