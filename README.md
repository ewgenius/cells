# cells

Entity Component System written in Blood.

`cells` provides a modular ECS core with optional packages for derive macros, spatial indexing, networking, transactions, scheduling, physics, and scripting.

## Contents

- [Agent Skill](.agents/skills/cells/SKILL.md): concise reference for agents using the `cells` ECS framework.
- [Examples](examples/README.md): runnable examples and WebGPU demos.
- [Benchmarks](benches/README.md): benchmark suite, results, and [`ecs_bench_suite`](https://github.com/rust-gamedev/ecs_bench_suite) baseline references.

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

## Architecture

`cells` separates identity (**Entities**), data (**Components**), and iteration (**Queries**). All state lives in one `World` with deterministic iteration order and zero steady-state allocations in hot loops.

### Entities (`EntityId`)

An entity is a 64-bit generational handle. It holds no data; it identifies one row across component storage.

```text
 63..60       59..32               31..0
+-------+------------------+--------------------+
| flags |    generation    |       index        |
| 4 bit |      28 bit      |       32 bit       |
+-------+------------------+--------------------+
```

When an entity is despawned, its index returns to a free list and its generation increments (skipping `0`, the null sentinel). Any stale `EntityId` fails `w.is_alive(id)` instead of silently referencing a recycled slot.

### Components & Storage

Register each component schema once in the `World`'s `Registry` with a `StorageMode` and `ColumnKind`:

| `StorageMode` | Memory Layout | Archetype Move? | Best For |
|---|---|---|---|
| `Table` | Contiguous archetype columns | Yes | Dense data read every tick |
| `Tag` | Zero-byte archetype column | Yes | Stable structural markers (`active`, `unit`) |
| `Sparse` | Paged sparse-set lookup | No | Rare or frequently toggled state |

`ColumnKind` selects the physical layout: `Words` (`u64`), `Floats { lanes }` (SoA `f32` lanes), `Bytes { stride, align }` (fixed POD structs, also generated via `@derive(cells.derive.Component)`), `Blobs` (variable `[u8]`), or `Tag` (paired 1:1 with `StorageMode.Tag`).

```blood
let w = cells.World.new()
let c_pos = w.register_component(cells.ComponentSpec {
    key: "pos",
    storage: cells.StorageMode.Table,
    layout: cells.ColumnKind.Floats { lanes: 2u32 },
})?
let c_active = w.register_component(cells.ComponentSpec {
    key: "active",
    storage: cells.StorageMode.Tag,
    layout: cells.ColumnKind.Tag,
})?
```

### Archetypes & 64-Row Metadata Blocks

Entities with the same set of `Table` and `Tag` components live in one `Archetype`. Each component lives in a flat contiguous column (separate contiguous buffers per lane for `Floats`), tracked in 64-row logical blocks (`BlockMeta`: `added_tick`, `changed_tick`, `dirty_mask`, `enabled_mask`).

```text
Archetype A: [Pos, Vel]                Archetype B: [Pos, Vel, Health]
+-----------------------------+        +--------------------------------+
| entities: [e0, e2, e5, ...] |  add   | entities: [e1, e4, ...]        |
| Pos.x:    [x0, x2, x5, ...] | Health | Pos.x:    [x1, x4, ...]        |
| Pos.y:    [y0, y2, y5, ...] | =====> | Pos.y:    [y1, y4, ...]        |
| Vel.x:    [vx0, vx2, ...]   |  row   | Vel.x:    [vx1, vx4, ...]      |
| block[0]  meta (64 rows)    |  move  | Health:   [h1, h4, ...]        |
+-----------------------------+        +--------------------------------+
```

Adding or removing a `Table` or `Tag` component follows a cached graph edge to the destination archetype and swap-removes the old row in O(1). `Sparse` components attach and detach without moving rows.

### Cached Queries & Block Loops

A `QueryFilter` matches entities by component presence (`with_components`, `without_components`, `any_of`), relations (`with_relations`, `without_relations`), enabled state (`enabled_only`), and change ticks (`changed_since`, `added_since`, driven by `w.advance_tick()`).

```text
QueryFilter { with_components: [Score, Active], without_components: [Dead] }
        │
        ▼ (cached incrementally on register_query)
  [Archetype A] ──► block 0 (64 rows) ──► mut [u64]
  [Archetype C] ──► block 0 (64 rows) ──► mut [u64]
```

```blood
let q = w.register_query(cells.QueryFilter {
    with_components: [c_score, c_active],
    without_components: [c_dead],
})?

w.for_each_block_words_mut(q, c_score) { count, mut scores =>
    for i in 0..count {
        scores[i] += 1u64
    }
}?
let _ = w.advance_tick()
```

Dense slice iterators (`for_each_block_words_mut/rw`, `for_each_block_bytes_mut/rw`, `for_each_archetype_floats_mut/rw`, `with_archetype_float_lane_mut`) operate on archetype-level (`Table`/`Tag`) matches and stamp block `changed_tick` / `dirty_mask`. Use `query_for_each_entity` or `query_count` when filtering by `Sparse` components, relations, `enabled_only`, or `changed_since`/`added_since`.

### Deferred Commands (`CommandBuffer`)

Structural edits (spawn, despawn, add/remove component, link/unlink) recorded during iteration or across parallel workers go into a `CommandBuffer`. `merge_command_buffers` sorts buffers by `worker_id` into an output buffer, and `w.flush_commands(cb)` validates the batch atomically before mutating (advancing `w.tick` when non-empty).

```text
Worker 0 ──► CommandBuffer 0 ─┐
Worker 1 ──► CommandBuffer 1 ─┼─► merge_command_buffers ─► w.flush_commands()
Worker 2 ──► CommandBuffer 2 ─┘     (sorted by worker_id)
```

```blood
let cb = cells.CommandBuffer.new(0u32)
cb.push_despawn(expired)
cb.push_add_tag(target, c_active)
let spawned = w.flush_commands(cb)?
```

### Relations, Hierarchies & Prefabs

Relations are directed edges `(source, relation, target)` stored non-fragmentingly in `RelationStore` adjacency maps, with configurable rules (`exclusive`, `symmetric`, `acyclic`) and delete policies (`Remove`, `Cascade`, `Fail`).

```text
  ChildOf (exclusive, acyclic, cascade)      IsA (prefab inheritance)
          [root]  depth 0                      [UnitPrefab] (defaults)
          /    \                                  ▲      ▲
      [a]        [b]  depth 1                    IsA    IsA
      /                                           │      │
    [c]  depth 2                                [u0]   [u1] (overrides)
```

- `REL_CHILD_OF`: maintains a depth-indexed tree traversed top-down with `w.for_each_depth_level` (visits entities participating in `ChildOf` links).
- `REL_IS_A`: instantiates templates with `w.instantiate_prefab(prefab)` (copying components marked `COMP_FLAG_AUTO_OVERRIDE`) and reads inherited values via `has_component_resolved`, `get_word_resolved`, `get_bytes_resolved`, and `get_blob_resolved`.

### Observers & Events

- **Observers (Hooks):** subscribe to component lifecycle transitions (`w.observe(spec)`) and flush reactions wave-by-wave via `w.flush_observers(handler)`.
- **Events (`EventQueue<E>`):** double-buffered per-frame queues for decoupled system messages.

```text
  Frame N:   systems ──► push() ──► [ write buf ]    [ read buf ] ──► read()
                                          │                ▲
                                          └─── swap() ─────┘
```

### PlasmaScript (`plasmascript`)

`plasmascript` is a small JavaScript subset running on a minimal, deterministic bytecode VM written in pure Blood (`caps: []`, no external runtime). Because it needs no FFI or host JS engine, it compiles directly into zero-import **WebAssembly** builds alongside `cells` and enforces per-call execution caps (`Limits`: max steps, heap items, and call depth).

Scripts do not hold hidden state outside the `World`. `ScriptEngine` stores all per-entity script state in three `Sparse`, `COMP_FLAG_ROLLBACK` components:

```text
Entity
 ├── plasmascript.ref   (Sparse Bytes, 36 B) ─► up to 4 script IDs + enable flags
 ├── plasmascript.vars  (Sparse Blob)        ─► ctx.varGet / ctx.varSet state
 └── plasmascript.fiber (Sparse Blob)        ─► suspended async/await coroutine frame
```

Because variables and suspended coroutines live in ECS columns, `cells.net` snapshots and rollback rewind restore running scripts deterministically without special cases.

- **Typed field bindings:** the host exposes specific columns by name (`bind_word`, `bind_float_lane`, `bind_u8_byte`, `bind_u32_byte`, `bind_u32_bits`, `bind_tag`); scripts never touch raw pointers.
- **Lifecycle & scheduling hooks:** `watch_component` routes `cells` observers into `onAdd`, `onChange`, `onRemove`, `onEnable`, `onDisable`, alongside `onSpawn`, `onDespawn`, `onTick`, `onEvery` (`export const interval = N`), and `onEvent`.
- **Safe host effects & hot-reload:** `ctx.call(action, entity, val)` queues `PendingHostCall` entries applied after `engine.step(...)`; `upsert_script` keeps the previous bytecode if a live edit fails to compile.

```blood
// Host setup (Blood)
let engine = plasmascript.ScriptEngine.new(mut w, plasmascript.Limits.default())?
engine.bind_word("hp", c_hp)
engine.bind_float_lane("x", c_pos, 0u64)

let sid = engine.register_script("regen", script_src)?
let _ = engine.attach(mut w, entity, sid)?

let actions: Vec<plasmascript.PendingHostCall> = []
let _ = engine.step(mut w, dt, mut actions)
```

```js
// Periodic hook + host action (PlasmaScript)
export const interval = 3
function onEvery(ctx) {
    let hp = ctx.get("hp")
    if (hp < 100) {
        ctx.set("hp", hp + 5)
        ctx.call("heal_fx", ctx.self, hp + 5)
    }
}
```

```js
// Rollback-safe async coroutine suspended in `plasmascript.fiber`
async function onSpawn(ctx) {
    ctx.set("hp", 10)
    await ctx.waitTicks(5)
    let boost = await ctx.waitEvent("go")
    ctx.set("hp", ctx.get("hp") + boost)
}
```

## Install

Add `cells` to your Blood project:

```sh
blood pkg add github:ewgenius/cells@v0.0.5 --path=pkg/cells
blood pkg lock
```

Add optional packages the same way:

```sh
blood pkg add github:ewgenius/cells@v0.0.5 --path=pkg/cells-physics
blood pkg add github:ewgenius/cells@v0.0.5 --path=pkg/cells-spatial
blood pkg add github:ewgenius/cells@v0.0.5 --path=pkg/cells-sched --caps=Scheduler
```

## Quickstart

Install [Blood](https://github.com/anomalyco/blood), lock dependencies, and run the tests:

```sh
blood pkg lock
blood load .
blood check && blood test --release && blood lint
```
