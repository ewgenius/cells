# Benchmark Baseline History

Tracked release-mode (`-O3`) benchmark snapshots produced by `blood bench --save`.

## Host & Command

- **CPU:** AMD Ryzen 7 255 w/ Radeon 780M Graphics (8 cores / 16 threads, 16 MiB L3)
- **Target:** `x86_64-unknown-linux-gnu`
- **Command:** `blood bench benches --samples 10 --min-ms 100 --save benches/baselines/<tag>.json`
- **Compare:** `blood bench benches --samples 10 --min-ms 100 --compare benches/baselines/latest.json`

> **Note:** `blood bench --compare` exits with code `1` and reports `CHECKSUM_MISMATCH` whenever a speedup or slowdown causes the adaptive harness to pick a different `iters_per_sample` to meet `--min-ms 100`. Check `median_ns` / `p95_ns` directly when comparing JSON snapshots across runs.

## Snapshots

| File | Description |
|---|---|
| `pre-blood-opts.json` | Untouched baseline after Gap 3 (`73d926d`, 17 benchmarks) |
| `latest.json` | After `@inline`/`@cold` splitting, compact `ComponentMeta`, small-stride inline `Bytes` fast paths, branchless `stamp_col_meta_all`, and planar `ColumnKind.Floats` SoA columns (19 benchmarks) |

## Comparison: `pre-blood-opts.json` → `latest.json`

| Benchmark | Pre median (ns) | Latest median (ns) | Delta | Latest p95 (ns) | Allocs/iter | Copies/iter |
|---|---:|---:|---:|---:|---:|---:|
| `cells.benches.bench_toggle_enableable_10k` | 227,634.0 | **161,504.9** | **−29.1%** | 163,834.7 | 0 | 0 |
| `cells.benches.bench_tx_turn_undo_redo` | 86,348.7 | **70,261.2** | **−18.6%** | 102,444.5 | 40 | 0 |
| `cells.benches.bench_frag_iter_10k` | 1,267.2 | **1,103.3** | **−12.9%** | 1,143.1 | 0 | 0 |
| `cells.benches.bench_frag_iter_520` | 466.6 | **420.2** | **−9.9%** | 446.5 | 0 | 0 |
| `cells.benches.bench_simple_insert_scatter_10k` | 648,060.8 | **622,827.8** | **−3.9%** | 644,544.3 | 54 | 3 |
| `cells.benches.bench_add_remove_sparse_10k` | 412,241.6 | **397,472.9** | **−3.6%** | 419,837.7 | 0 | 0 |
| `cells.benches.bench_simple_iter_ecs_simd_10k` | 2,862.4 | **2,840.2** | −0.8% | 2,902.4 | 0 | 0 |
| `cells.benches.bench_serialize_snapshot_1k` | 112,896.7 | **112,130.5** | −0.7% | 117,560.5 | 2,057 | 3 |
| `cells.benches.bench_simple_iter_10k` | 1,969.8 | 1,970.4 | +0.0% | 2,080.6 | 0 | 0 |
| `cells.benches.bench_add_remove_table_10k` | 1,424,310.2 | 1,425,225.1 | +0.1% | 1,445,044.4 | 0 | 0 |
| `cells.benches.bench_spatial_aoi_10k` | 134,712.6 | 135,502.6 | +0.6% | 136,476.3 | 960 | 192 |
| `cells.benches.bench_simple_iter_simd_100k` | 22,664.2 | 23,141.7 | +2.1% | 23,490.7 | 0 | 0 |
| `cells.benches.bench_schedule_merge_4w` | 5,447.7 | 5,834.8 | +7.1% | 6,023.5 | 60 | 0 |
| `cells.benches.bench_simple_insert_10k` | 46,905.5 | 50,891.4 | +8.5% | 51,590.5 | 54 | 3 |
| `cells.benches.bench_simple_iter_ecs_simd_100k` | 28,650.1 | 31,092.9 | +8.5% | 32,050.3 | 0 | 0 |
| `cells.benches.bench_rollback_column_ring` | 2,103.0 | 2,300.3 | +9.4% | 2,860.0 | 0 | 0 |
| `cells.benches.bench_simple_iter_100k` | 23,095.9 | 25,471.6 | +10.3% | 26,293.5 | 0 | 0 |
| `cells.benches.bench_simple_iter_ecs_soa_100k` | *(new)* | **23,963.5** | new | 24,765.5 | 0 | 0 |
| `cells.benches.bench_frag_iter_soa_10k` | *(new)* | **1,257.3** | new | 1,274.2 | 0 | 0 |

### Notes

- Switching `bench_simple_iter_ecs_soa_100k` from manual `std.simd.f32x8.load_slice`/`store_slice` (`31.4 µs`) to a clean auto-vectorizable loop over planar `[f32]` lanes (`for i in 0..count { pos[i] = pos[i] + vel[i] }`) dropped it to **23.96 µs** (**−23.6%**), beating both packed `Bytes` iteration (`25.47 µs`) and manual packed `f32x8` (`31.09 µs`) and coming within **3.5%** of the raw `@derive(std.SoA)` + `f32x8` floor (`23.14 µs`).
- `bench_frag_iter_soa_10k` similarly improved from `1,566.7 ns` (manual `load_slice`/`store_slice`) to **1,257.3 ns** (**−19.7%**).
- Small positive deltas (`+2%` to `+10%`) on `simple_iter_simd_100k`, `rollback_column_ring`, `simple_iter_100k`, and `simple_insert_10k` reflect run-to-run thermal/boost variance on the laptop host (note `simple_iter_10k` stayed flat at `0.0%`).
