# Benchmarks

19 release-mode (`-O3`) benchmarks covering strict `ecs_bench_suite` parity workloads, explicit ECS SIMD / planar SoA / bulk variants, and `cells` subsystem layers.

## Running & Comparing

Tracked baseline snapshots live in [`benches/baselines/`](baselines/) (see [`HISTORY.md`](baselines/HISTORY.md)). Lock files (`benches/baselines/*.lock`) are gitignored.

```bash
# Run the full suite
blood bench benches --samples 10 --min-ms 100

# Save a named git-tracked snapshot under benches/baselines/
blood bench benches --samples 10 --min-ms 100 --save benches/baselines/<tag>.json

# Compare current performance against the latest tracked baseline
blood bench benches --samples 10 --min-ms 100 --compare benches/baselines/latest.json
```

## Suite Overview & Latest Results (`-O3`)

All numbers below are from `benches/baselines/latest.json` (`blood bench benches --samples 10 --min-ms 100`, `peak RSS: 1.27 GiB`). No cross-machine external framework numbers are claimed here.

### Strict `ecs_bench_suite` Parity

Exact dataset sizes, component layouts, operations, and post-loop readback checksums to prevent dead-code elimination.

| Benchmark | Workload | Median (ns/iter) | p95 (ns/iter) |
|---|---|---:|---:|
| `bench_simple_insert_scatter_10k` | Spawn 10,000 entities with `(Transform 64B, Position 12B, Rotation 12B, Velocity 12B)` via `spawn_batch_with` + per-entity `set_bytes` scatter (non-zero + readback) | **622,828** | 644,544 |
| `bench_simple_iter_10k` | Scalar `pos += vel` over 10,000 `(Transform, Position, Rotation, Velocity)` entities (`for_each_archetype_bytes_rw` + readback) | **1,970.4** | 2,080.6 |
| `bench_simple_iter_100k` | Scalar `pos += vel` over 100,000 `(Transform, Position, Rotation, Velocity)` entities (`for_each_archetype_bytes_rw` + readback) | **25,472** | 26,294 |
| `bench_frag_iter_520` | 26 archetypes × 20 entities, each holding `Data(f32)` + distinct 4B component `A..Z`; `Data *= 2.0f32` (+ readback) | **420.2** | 446.5 |
| `bench_frag_iter_10k` | Scaled `frag_iter`: 26 archetypes × 400 entities = 10,400; `Data *= 2.0f32` (+ readback) | **1,103.3** | 1,143.1 |
| `bench_add_remove_table_10k` | 10,000 entities with 4B `f32` base component; add then remove 4B `f32` `.Table` component (`set_bytes` + `remove_component` + readback) | **1,425,225** | 1,445,044 |

### Explicit ECS SIMD, Planar SoA, Bulk & Sparse Variants

| Benchmark | Workload | Median (ns/iter) | p95 (ns/iter) |
|---|---|---:|---:|
| `bench_simple_insert_10k` | Same 10,000 × 4-component (`1 MB`) insert using column-major `with_archetype_bytes_mut` bulk writes (non-zero + readback) | **50,891** | 51,591 |
| `bench_simple_iter_ecs_soa_100k` | Planar `ColumnKind.Floats { lanes: 3 }` ECS iteration over 100,000 `(Transform, Position, Rotation, Velocity)` entities (`for_each_archetype_floats_rw` + readback) | **23,963** | 24,766 |
| `bench_frag_iter_soa_10k` | Planar `ColumnKind.Floats { lanes: 1 }` `frag_iter`: 26 archetypes × 400 = 10,400 entities (`for_each_archetype_floats_mut` + readback) | **1,257.3** | 1,274.2 |
| `bench_simple_iter_ecs_simd_10k` | Explicit `std.simd.f32x8` over packed `Bytes` columns, 10,000 `(Transform, Position, Rotation, Velocity)` entities (+ readback) | **2,840.2** | 2,902.4 |
| `bench_simple_iter_ecs_simd_100k` | Explicit `std.simd.f32x8` over packed `Bytes` columns, 100,000 `(Transform, Position, Rotation, Velocity)` entities (+ readback) | **31,093** | 32,050 |
| `bench_simple_iter_simd_100k` | Raw `@derive(std.SoA)` + `std.simd.f32x8` reference floor, 100,000 `(Position, Velocity)` entities (+ readback) | **23,142** | 23,491 |
| `bench_add_remove_sparse_10k` | 10,000 entities; add then remove 4B `f32` `.Sparse` (`DontFragment`) component (+ readback) | **397,473** | 419,838 |

### `cells` Subsystem Benchmarks

Internal regression benchmarks for `cells` features (not `ecs_bench_suite` `schedule`/`serialize` equivalents).

| Benchmark | Workload | Median (ns/iter) | p95 (ns/iter) |
|---|---|---:|---:|
| `bench_toggle_enableable_10k` | Bitmask enable/disable toggle on 10,000 entities (`COMP_FLAG_ENABLEABLE`, zero archetype move) | **161,505** | 163,835 |
| `bench_schedule_merge_4w` | Single-threaded 4-worker deterministic `CommandBuffer` merge + flush of 256 spawns (not a parallel multi-system DAG; `PoolTasks` dispatch is tested in `bench_tests.blood`) | **5,834.8** | 6,023.5 |
| `bench_serialize_snapshot_1k` | In-memory `full_checksum` + `SnapshotEntity` capture + `World.from_snapshot` hydration of 1,000 1-word entities (not wire JSON/binary serialization) | **112,131** | 117,561 |
| `bench_rollback_column_ring` | 128-tick zero-alloc `ColumnRing` capture + restore of a 64 KB state block | **2,300.3** | 2,860.0 |
| `bench_spatial_aoi_10k` | 10,000 entities in `Grid2D` + 32 `AoiTracker` observer updates + active query (90% dormant) | **135,503** | 136,476 |
| `bench_tx_turn_undo_redo` | Multi-op turn apply + undo + redo cycle with `Acyclic` relation checks | **70,261** | 102,445 |

## Key Takeaways

- **Planar `ColumnKind.Floats` matches raw SoA floor:** Clean auto-vectorizable loops over planar `[f32]` lanes (`bench_simple_iter_ecs_soa_100k`: **23.96 µs**) outperform packed `Bytes` (`25.47 µs`) and manual packed `f32x8` (`31.09 µs`), and land within **3.5%** of the raw `@derive(std.SoA)` + `f32x8` floor (**23.14 µs**).
- **`@inline`/`@cold` + compact `ComponentMeta` wins:** Relative to `pre-blood-opts.json`, `bench_toggle_enableable_10k` improved **−29.1%** (`227.6 → 161.5 µs`), `bench_tx_turn_undo_redo` **−18.6%** (`86.3 → 70.3 µs`), `bench_frag_iter_10k` **−12.9%** (`1.27 → 1.10 µs`), `bench_frag_iter_520` **−9.9%** (`466.6 → 420.2 ns`), `bench_simple_insert_scatter_10k` **−3.9%** (`648.1 → 622.8 µs`), and `bench_add_remove_sparse_10k` **−3.6%** (`412.2 → 397.5 µs`).
- **Bulk vs scatter insert:** Pre-creating the archetype with `spawn_batch_with` + column-major fill (**50.9 µs**) is ~12× faster than per-entity checked `set_bytes` scatter (**623 µs**).
- **Zero-alloc steady state:** Every iteration, fragment, add/remove, enable-toggle, and rollback benchmark runs at **0 heap allocs / 0 buffer copies** per iteration.
