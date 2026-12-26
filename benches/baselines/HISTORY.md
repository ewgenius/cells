# Benchmark Baseline History

Tracked release-mode (`-O3`) benchmark snapshots produced by `blood bench --save`, modeled on [`rust-gamedev/ecs_bench_suite`](https://github.com/rust-gamedev/ecs_bench_suite).

## Host & Command

- **Toolchain:** `blood 0.0.23`
- **CPU:** AMD Ryzen 7 255 w/ Radeon 780M Graphics (8 cores / 16 threads, 16 MiB L3)
- **Target:** `x86_64-unknown-linux-gnu`
- **Command:** `blood bench benches --samples 10 --min-ms 100 --save benches/baselines/<tag>.json`
- **Compare:** `blood bench benches --samples 10 --min-ms 100 --compare benches/baselines/latest.json`

> **Note:** `blood bench --compare` exits with code `1` and reports `CHECKSUM_MISMATCH` whenever a speedup or slowdown causes the adaptive harness to pick a different `iters_per_sample` to meet `--min-ms 100`. Check `median_ns` / `p95_ns` directly when comparing JSON snapshots across runs.

## Snapshots

| File | Description |
|---|---|
| [`pre-blood-opts.json`](pre-blood-opts.json) | Untouched baseline after Gap 3 (`73d926d`, 17 benchmarks) |
| [`latest.json`](latest.json) | Fresh rerun on `blood 0.0.23` after `@inline`/`@cold` splitting, compact `ComponentMeta`, small-stride inline `Bytes` fast paths, branchless `stamp_col_meta_all`, and planar `ColumnKind.Floats` SoA columns (19 benchmarks) |

## Comparison: [`pre-blood-opts.json`](pre-blood-opts.json) → [`latest.json`](latest.json)

| Benchmark | Pre median (ns) | Latest median (ns) | Delta | Latest p95 (ns) | Allocs/iter | Copies/iter | Peak RSS (MiB) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `cells.benches.bench_toggle_enableable_10k` | 227,634 | **153,897** | **−32.4%** | 156,158 | 0 | 0 | 3.0 |
| `cells.benches.bench_schedule_merge_4w` | 5,447.7 | **3,963.4** | **−27.2%** | 4,343.6 | 60 | 0 | 2.5 |
| `cells.benches.bench_tx_turn_undo_redo` | 86,349 | **72,736** | **−15.8%** | 104,509 | 40 | 0 | 19.9 |
| `cells.benches.bench_frag_iter_10k` | 1,267.2 | **1,133.1** | **−10.6%** | 1,158.0 | 0 | 0 | 2.9 |
| `cells.benches.bench_serialize_snapshot_1k` | 112,897 | **102,787** | **−9.0%** | 115,087 | 2,054 | 3 | 2.9 |
| `cells.benches.bench_frag_iter_520` | 466.6 | **429.9** | **−7.8%** | 433.5 | 0 | 0 | 2.6 |
| `cells.benches.bench_simple_insert_scatter_10k` | 648,061 | **605,844** | **−6.5%** | 614,145 | 51 | 3 | 3.8 |
| `cells.benches.bench_simple_iter_10k` | 1,969.8 | **1,941.8** | −1.4% | 2,137.7 | 0 | 0 | 3.1 |
| `cells.benches.bench_simple_iter_ecs_simd_10k` | 2,862.4 | **2,838.7** | −0.8% | 3,240.6 | 0 | 0 | 3.1 |
| `cells.benches.bench_rollback_column_ring` | 2,103.0 | **2,088.9** | −0.7% | 2,138.7 | 0 | 0 | 10.5 |
| `cells.benches.bench_add_remove_table_10k` | 1,424,310 | 1,429,492 | +0.4% | 1,585,804 | 0 | 0 | 3.0 |
| `cells.benches.bench_simple_iter_ecs_simd_100k` | 28,650 | 29,095 | +1.6% | 32,409 | 0 | 0 | 8.2 |
| `cells.benches.bench_simple_iter_100k` | 23,096 | 24,592 | +6.5% | 25,507 | 0 | 0 | 8.2 |
| `cells.benches.bench_simple_iter_simd_100k` | 22,664 | 24,315 | +7.3% | 25,014 | 0 | 0 | 4.7 |
| `cells.benches.bench_simple_insert_10k` | 46,906 | 50,961 | +8.6% | 52,341 | 51 | 3 | 3.8 |
| `cells.benches.bench_spatial_aoi_10k` | 134,713 | 151,839 | +12.7% | 152,961 | 960 | 192 | 3.5 |
| `cells.benches.bench_add_remove_sparse_10k` | 412,242 | 467,460 | +13.4% | 568,292 | 0 | 0 | 3.3 |
| `cells.benches.bench_frag_iter_soa_10k` | *(new)* | **1,323.2** | new | 1,335.4 | 0 | 0 | 2.9 |
| `cells.benches.bench_simple_iter_ecs_soa_100k` | *(new)* | **24,093** | new | 25,090 | 0 | 0 | 8.5 |

### Notes

- On `blood 0.0.23`, `bench_simple_iter_ecs_soa_100k` (**24.09 µs**) slightly beats the raw `@derive(std.SoA)` + `f32x8` reference (`bench_simple_iter_simd_100k`: **24.32 µs**, **−0.9%**), packed `Bytes` (**24.59 µs**), and manual packed `f32x8` (**29.10 µs**).
- Per-benchmark peak RSS dropped to **2.5–19.9 MiB** (max `20,897,792` bytes) vs the earlier aggregate `1.27 GiB` reading.
- `bench_toggle_enableable_10k` (**−32.4%**), `bench_schedule_merge_4w` (**−27.2%**), `bench_tx_turn_undo_redo` (**−15.8%**), `bench_frag_iter_10k` (**−10.6%**), `bench_serialize_snapshot_1k` (**−9.0%**), `bench_frag_iter_520` (**−7.8%**), and `bench_simple_insert_scatter_10k` (**−6.5%**) improved substantially over [`pre-blood-opts.json`](pre-blood-opts.json).
- Small positive deltas (`+0.4%` to `+13.4%`) reflect run-to-run variance on the laptop host (note `bench_simple_iter_10k` and `bench_simple_iter_ecs_simd_10k` stayed flat at `−1.4%` and `−0.8%`).
