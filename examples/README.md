# Examples

Runnable Blood programs that show `cells` core features, optional packages, and interactive demos.

## Run Examples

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
| [quickstart](./quickstart/main.blood) | `cells` | World setup, basic components, cached queries, and entity despawn. | `blood run --release examples.quickstart.main` |
| [derived-simd](./derived-simd/main.blood) | `cells`, `cells.derive` | Derived components, typed POD bridge, masked packing, and SIMD sync. | `blood run --release examples.derived_simd.main` |
| [hierarchy-prefabs](./hierarchy-prefabs/main.blood) | `cells` | Parent-child hierarchies, cycle checks, cascade deletion, and prefabs. | `blood run --release examples.hierarchy_prefabs.main` |
| [commands-events](./commands-events/main.blood) | `cells`, `cells.sched` | Deferred command buffers, validation guards, event queues, and parallel chunks. | `blood run --release examples.commands_events.main` |
| [spatial-aoi](./spatial-aoi/main.blood) | `cells`, `cells.spatial`, `bitmap` | 2D spatial grid, AABB queries, area-of-interest diffs, and dormant tags. | `blood run --release examples.spatial_aoi.main` |
| [rollback-deltas](./rollback-deltas/main.blood) | `cells`, `cells.net` | Rollback snapshot restore, delta sync, checksums, and history rewind. | `blood run --release examples.rollback_deltas.main` |
| [transactions-overlay](./transactions-overlay/main.blood) | `cells`, `cells.tx` | Multi-actor undo/redo journal, binary codec, and overlay reads. | `blood run --release examples.transactions_overlay.main` |
| [ecosystem-ui](./ecosystem-ui/main.blood) | `cells`, `cells.spatial`, `cells.net`, `bitmap`, `tui`, `terminal`, `ui.tokens` | Terminal ecosystem simulation with spatial queries, relations, and rewind. | `blood run --release examples.ecosystem_ui.main` |
| [rts-gpu](./rts-gpu/main.blood) | `cells`, `cells.spatial`, `cells.net`, `bitmap` | GPU RTS skirmish demo with HUD controls and timeline scrubbing. | `blood run --release examples.rts_gpu.main` |
| [bloodstream](./bloodstream/main.blood) | `cells`, `cells.spatial`, `cells.net`, `bitmap` | Interactive vascular simulation with WebGPU rendering, audio, and rollback. | `cd apps/web && pnpm dev` |
| [flock](./flock/main.blood) | `cells`, `plasmascript` | 3D starling murmuration demo with spatial boids, audio, and WebGPU visuals. | `cd apps/web && pnpm dev` |
| [neoncity](./neoncity/main.blood) | `cells`, `plasmascript` | Isometric city simulation with chunk streaming, traffic, and WebGPU visuals. | `cd apps/web && pnpm dev` |
| [robot](./robot/main.blood) | `cells`, `cells.physics`, `plasmascript` | 3D articulated robot lab built on the XPBD physics engine. | `cd apps/web && pnpm dev` |
| [tesseract](./tesseract/main.blood) | `cells`, `cells.physics`, `plasmascript` | Interactive 4D physics simulation rendered with WebGPU. | `cd apps/web && pnpm dev` |
| [matrix](./matrix/main.blood) | `cells`, `cells.physics`, `plasmascript` | 3D physics playground with bullet time, rewind, and forked timelines. | `cd apps/web && pnpm dev` |
| [artery](./artery/main.blood) | `cells`, `plasmascript` | Arterial blood-flow fluid simulation rendered with WebGPU. | `cd apps/web && pnpm dev` |

## Related

- [Project README](../README.md)
- [Benchmarks](../benches/README.md)
