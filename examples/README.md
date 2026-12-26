# Examples

Self-contained, runnable Blood programs demonstrating `cells` from core basics through each opt-in layer. Each example includes a sibling `main_tests.blood` verified by `blood test --release`.

## Running Examples

```sh
blood run --release <entry>
```

Run all example tests:

```sh
blood test examples --release
```

## Index

| Example | Packages | Description | Run Command |
|---|---|---|---|
| [quickstart](./quickstart/main.blood) | `cells` | Core `World` setup, `Words`/`Bytes`/`Tag` components, cached `QueryHandle` iteration, and despawn. | `blood run --release examples.quickstart.main` |
| [derived-simd](./derived-simd/main.blood) | `cells`, `cells.derive` | `@derive(Copy, Eq, Show, std.SoA, cells.derive.Component)`, typed POD bridge (`register_pod`/`set_pod`/`get_pod`), `diff_mask`/`pack_masked`/`unpack_masked`, and `std.simd.f32x8` block ↔ SoA sync. | `blood run --release examples.derived_simd.main` |
| [hierarchy-prefabs](./hierarchy-prefabs/main.blood) | `cells` | `ChildOf` depth hierarchy, subtree reparenting, `for_each_depth_level`, `Acyclic` cycle rejection, `Cascade` deletion, and `IsA` prefab inheritance with `COMP_FLAG_AUTO_OVERRIDE`. | `blood run --release examples.hierarchy_prefabs.main` |
| [commands-events](./commands-events/main.blood) | `cells`, `cells.sched` | Deferred `CommandBuffer` mutations, atomic validator guard rejection, double-buffered `EventQueue<E>`, and `par_mutate_chunks` / `par_record_and_flush` under `std.tasks.PoolTasks`. | `blood run --release examples.commands_events.main` |
| [spatial-aoi](./spatial-aoi/main.blood) | `cells`, `cells.spatial`, `bitmap` | Morton-keyed 2D grid (`Grid2D`), AABB queries, `AoiTracker` `bitmap.Roaring` enter/leave/`dirty_visible` diffs, and `Dormant` tag toggling with a `Without([dormant])` query. | `blood run --release examples.spatial_aoi.main` |
| [rollback-deltas](./rollback-deltas/main.blood) | `cells`, `cells.net` | Selective `RollbackRing` restore, `DeltaTracker` + `apply_delta` replica sync with `full_checksum`/`rollback_checksum`, and bounded `HistoryRing` rewind. | `blood run --release examples.rollback_deltas.main` |
| [transactions-overlay](./transactions-overlay/main.blood) | `cells`, `cells.tx` | Multi-actor `TurnId` undo/redo (`Journal`), `OpId` idempotency, binary journal codec (`encode_journal`/`decode_journal`), and `overlay_*` fallback reads. | `blood run --release examples.transactions_overlay.main` |
| [ecosystem-ui](./ecosystem-ui/main.blood) | `cells`, `cells.spatial`, `cells.net`, `bitmap`, `tui`, `terminal`, `ui.tokens` | Interactive truecolor Braille + Unicode retained-TUI 245-entity ecosystem showcasing planar `Floats` SoA, sparse `Alert`, `ChildOf` packs + `Hunting` relations, query algebra, lifecycle hooks, `Grid2D` + `AoiTracker`, and `RollbackRing` rewind (zero C; prints a 60-tick snapshot when piped). | `blood run --release examples.ecosystem_ui.main` |
| [rts-gpu](./rts-gpu/main.blood) | `cells`, `cells.spatial`, `cells.net`, `bitmap` | Hardware-accelerated RTS skirmish demo with day/night sun lighting, instanced units/buildings/beams, clickable tactical HUD, 5 interactive spawn/EMP tools, and live `RollbackRing` timeline scrubbing (`--headless` and `--smoke-frames` modes included). | `blood run --release examples.rts_gpu.main` |
| [bloodstream](./bloodstream/main.blood) | `cells`, `cells.spatial`, `cells.net`, `bitmap` | Zero-import WASM + HTML5 Canvas interactive circulatory & immune simulation of fused *"Them"* meat-cube creatures (`1`, `2`, `4`, `6`, `9` lobes) with X-ray skin opacity, live EKG oscilloscope, O₂/blood/inflammation telemetry, scalpel/bacteria/breath/surge tools, and `RollbackRing` timeline scrubbing. | `cd apps/web && pnpm dev` |
| [flock](./flock/main.blood) | `cells`, `plasmascript` | Zero-import WASM + WebGPU 3D starling murmuration around bare twilight lakeside trees with planar SoA updates, 3D spatial-hash boids, fish & fishing simulation, spatial audio, and opt-in Ultra GFX. | `blood run --release examples.flock.main` |
| [neoncity](./neoncity/main.blood) | `cells`, `plasmascript` | Zero-import WASM + WebGPU cyberpunk isometric whole-city diorama (`8×8` chunks, 3 flying traffic levels, ground cars, signals, pedestrians) with dynamic camera-scale chunk & layer offloading, spatial audio, and live PlasmaScript controllers. | `blood run --release examples.neoncity.main` |

## Related

- [Project README](../README.md)
- [Benchmarks](../benches/)
