---
name: cells
description: Use the Cells ECS framework in Blood. Load when writing or editing Blood code that imports `cells`, `cells.derive`, `cells.spatial`, `cells.net`, `cells.tx`, `cells.sched`, `cells.physics`, or `plasmascript`, or when designing ECS components, queries, relations, command buffers, or hooks.
---

# Cells ECS

Pure-Blood, `caps: []` Entity Component System. Keep `pkg/cells` application-agnostic (no rendering, transport, persistence, or domain logic) and keep iteration order deterministic.

## Packages

Add packages with:

```sh
blood pkg add github:ewgenius/cells@v0.0.6 --path=pkg/cells
blood pkg lock
```

Pass `--caps=Scheduler` when adding `pkg/cells-sched`.

| Package | Path | Role |
|---|---|---|
| `cells` | `pkg/cells` | Core `World`, archetypes, queries, relations, `CommandBuffer`, hooks, `EventQueue`, JSON inspection |
| `cells.derive` | `pkg/cells-derive` | `@derive(cells.derive.Component)` and typed POD/SIMD bridge (`register_pod`, `set_pod`, `get_pod`) |
| `cells.spatial` | `pkg/cells-spatial` | 2D/3D spatial hash grid, Morton order, Roaring AOI, dormancy |
| `cells.net` | `pkg/cells-net` | Rollback snapshots, delta sync, rewind, checksums |
| `cells.tx` | `pkg/cells-tx` | Multi-actor undo/redo `Journal`, `OpId` dedup, overlay |
| `cells.sched` | `pkg/cells-sched` | Chunk-parallel query runners and deterministic `CommandBuffer` merge |
| `cells.physics` | `pkg/cells-physics` | 3D and 4D XPBD rigid-body and articulated physics |
| `plasmascript` | `pkg/plasmascript` | Embedded scripting VM with `ScriptEngine` ECS hooks |

## Minimal Pattern

```blood
let w = cells.World.new()

let c_id = w.register_component(cells.ComponentSpec {
    key: "entity_code",
    storage: cells.StorageMode.Table,
    layout: cells.ColumnKind.Words,
})?
let c_tag = w.register_component(cells.ComponentSpec {
    key: "active",
    storage: cells.StorageMode.Tag,
    layout: cells.ColumnKind.Tag,
})?

let q_active = w.register_query(cells.QueryFilter {
    with_components: [c_id, c_tag],
})?

let e0 = w.spawn()
w.set_word(e0, c_id, 100u64)?
w.add_tag(e0, c_tag)?

w.for_each_block_words_mut(q_active, c_id) { count, mut words =>
    for i in 0..count {
        words[i] += 1u64
    }
}?

let _ = w.advance_tick()
w.despawn(e0)?
```

## Components & Storage

- `ColumnKind`:
  - `Words` — single `u64` per entity.
  - `Floats { lanes }` — SoA `f32` lanes (`get_float_lane`, `set_floats`, `with_archetype_float_lane_mut`).
  - `Bytes { stride, align }` — fixed-size POD bytes.
  - `Blobs` — variable-length `[u8]`.
  - `Tag` — zero-size marker component (`add_tag`).
- `StorageMode`: use `Table` for dense hot-loop data, `Tag` for stable structural markers (zero-byte archetype column; moves rows on add/remove), and `Sparse` for rare or frequently toggled state (non-fragmenting).
- `ComponentFlags`: combine `COMP_FLAG_ENABLEABLE`, `COMP_FLAG_ROLLBACK`, `COMP_FLAG_REPLICATED`, `COMP_FLAG_PRESENCE`, `COMP_FLAG_LOCAL`, `COMP_FLAG_AUTO_OVERRIDE` via `ComponentFlags.none().with(...)`.
- Typed POD structs (`cells.derive`): annotate with `@derive(Copy, Eq, Show, cells.derive.Component)`, register with `register_pod<T>`, read/write with `get_pod` / `set_pod` (reusing a `buf<u8>` scratch buffer), and bridge columns via `sync_block_to_soa` / `sync_soa_to_block`.

## Queries & Zero-Alloc Hot Loops

- Register cached queries once with `w.register_query(cells.QueryFilter { with_components, without_components, any_of, with_relations, without_relations, changed_since, added_since, enabled_only })` and reuse the `QueryHandle` every tick; reserve `query_adhoc_*` for one-off lookups.
- Iterate dense columns in chunks (`for_each_block_words_mut`, `for_each_block_words_rw`, `for_each_block_bytes_mut`, `for_each_block_bytes_rw`, `for_each_archetype_floats_mut`, `with_archetype_float_lane_mut`) instead of per-entity `get_*` / `set_*` in hot loops. These iterators enforce archetype-level (`Table`/`Tag`) filters only and stamp block `changed_tick` / `dirty_mask`; use `query_for_each_entity` or `query_count` when filtering by `Sparse` components, relations, `enabled_only`, or `changed_since` / `added_since`.
- Call `w.advance_tick()` once per simulation step to drive `changed_since` and `added_since` filters.
- Reuse scratch `Vec` / `buf<u8>` via `.clear()` so steady-state ticks make zero heap allocations and buffer copies; prove hot loops in `*_tests.blood` with `@budget(max_heap_allocs: 0, max_buffer_copies: 0)`.
- Mark intentional wrapping arithmetic with `@overflow(wrap)`.

## Structural Mutations, Relations & Events

- **Deferred commands:** During iteration, record structural edits into `CommandBuffer.new(worker_id)` (`push_spawn`, `push_despawn`, `push_set_word`, `push_set_bytes`, `push_set_blob`, `push_add_tag`, `push_remove_component`, `push_set_enabled`, `push_link`, `push_unlink`), merge worker buffers deterministically with `merge_command_buffers`, and commit at sync points via `w.flush_commands(cb)` (or `flush_commands_guarded`).
- **Relations & prefabs:** Connect entities with `w.link(source, relation, target)` / `w.unlink(source, relation, target)`.
  - Built-in `RelationId.new(cells.REL_CHILD_OF)`: exclusive, acyclic, cascade-deletes children; traverse top-down with `w.for_each_depth_level` (or `children_of` / `parent_of`).
  - Built-in `RelationId.new(cells.REL_IS_A)`: instantiate via `w.instantiate_prefab(prefab)` and read inherited data via `has_component_resolved`, `get_word_resolved`, `get_bytes_resolved`, and `get_blob_resolved`.
  - Custom relations: `w.register_relation(cells.RelationSpec { key, exclusive, symmetric, acyclic, fragmenting, on_delete, on_delete_target })`.
- **Hooks & events:** Attach lifecycle observers via `w.observe(spec)` and drain them with `w.flush_observers(handler)`. Pass frame-scoped events through double-buffered `EventQueue.new<E>()` (`push`, `swap`, `read`).
- **Infallible lookups:** Use `try_get_word`, `try_get_bytes`, `try_get_blob`, `try_get_floats`, `try_get_float_lane`, `try_entity_components`, and `try_query_adhoc_entities` when missing entities/components are expected (avoids matching all `cells.Error` variants under `silent_catch`).
- **Transactions & spatial value semantics:** `cells.tx` supports atomic `Op.SpawnWith { components }` and `Op.SetFloats`, and `Journal.undo` / `redo` return `Diff` (`spawned`, `removed`, `restored`, `modified_components`). Mutate `cells.spatial.Grid2D` in place inside containers (e.g. `idx.grid[0].upsert(...)`) rather than copying it to a local.
- **Inspection:** Serialize debug state with `w.inspect_summary_json()`, `w.inspect_entity_json(raw)`, and `w.inspect_archetype_entities_json(arch_id, offset, limit)`.

## Exact Signatures, Examples & Verification

- Inspect live signatures directly: `blood map --sig pkg/<pkg>` and `blood show <symbol>`.
- Runnable reference examples live under `examples/`: `quickstart`, `derived-simd`, `hierarchy-prefabs`, `commands-events`, `spatial-aoi`, `rollback-deltas`, `transactions-overlay`.
- Verify changes with `blood test --release`, then `blood check && blood lint` before finishing.
