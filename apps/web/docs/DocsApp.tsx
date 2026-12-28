import { useDocsWasm } from "./useDocsWasm.ts";
import { CodeBlock } from "./CodeBlock.tsx";
import { EntityLab } from "./labs/EntityLab.tsx";
import { ArchetypeLab } from "./labs/ArchetypeLab.tsx";
import { QueryLab } from "./labs/QueryLab.tsx";
import { RelationLab } from "./labs/RelationLab.tsx";
import { SpatialRollbackLab } from "./labs/SpatialRollbackLab.tsx";
import { PlasmaScriptLab } from "./labs/PlasmaScriptLab.tsx";

const TOC = [
  { id: "overview", label: "Overview" },
  { id: "install", label: "Install" },
  { id: "entities", label: "Entities" },
  { id: "archetypes", label: "Components & Archetypes" },
  { id: "queries", label: "Queries & Ticks" },
  { id: "commands", label: "CommandBuffer" },
  { id: "relations", label: "Relations & Prefabs" },
  { id: "events", label: "Observers & Events" },
  { id: "spatial-net", label: "Spatial & Rollback" },
  { id: "plasmascript", label: "PlasmaScript" },
  { id: "demos", label: "Demos" },
];

const PACKAGES = [
  ["cells", "pkg/cells", "Core world, archetypes, queries, relations, commands, and events."],
  ["cells.derive", "pkg/cells-derive", "Compile-time component derive macro."],
  ["cells.spatial", "pkg/cells-spatial", "2D and 3D spatial hash grid, Morton order, and area-of-interest tracking."],
  ["cells.net", "pkg/cells-net", "Rollback snapshots, delta sync, rewind, and checksums."],
  ["cells.tx", "pkg/cells-tx", "Multi-actor undo/redo journal, deduplication, and overlays."],
  ["cells.sched", "pkg/cells-sched", "Chunk-parallel runner and deterministic command buffer merge."],
  ["cells.physics", "pkg/cells-physics", "3D and 4D XPBD rigid-body and articulated physics."],
  ["plasmascript", "pkg/plasmascript", "Embedded scripting VM with ECS hooks and coroutines."],
] as const;

const DEMOS = [
  ["/", "Artery Flow", "Up to 1M blood cells with a PIC/FLIP fluid solver and WebGPU rendering."],
  ["/bloodstream", "Bloodstream", "Playable vascular defense game built with Cells and WebGPU."],
  ["/flock", "Flock 3D", "Starling murmuration with spatial boids, audio, and WebGPU visuals."],
  ["/neoncity", "Neon City", "Isometric city simulation with chunk streaming and traffic."],
  ["/robot", "Robot 3D", "Articulated 3D android built on the XPBD physics package."],
  ["/tesseract", "Tesseract 4D", "Interactive 4D physics simulation rendered with WebGPU."],
  ["/matrix", "Matrix Time", "3D physics playground with bullet time and forked timelines."],
] as const;

export function DocsApp() {
  const wasmState = useDocsWasm();
  const wasm = wasmState.status === "ready" ? wasmState.wasm : null;

  const renderLabFallback = () => {
    if (wasmState.status === "error") {
      return <div className="lab-loading is-err">Failed to load /docs.wasm: {wasmState.error}</div>;
    }
    return <div className="lab-loading">Loading interactive WASM lab...</div>;
  };

  return (
    <div id="docs-shell">
      <nav id="site-nav" aria-label="Primary">
        <a className="nav-brand" href="/">
          <img src="/logo.svg" alt="" width="24" height="24" />
          <span className="nav-name">Cells</span>
          <span className="nav-pill">Docs</span>
        </a>
        <div className="nav-links">
          <a href="/">Home</a>
          <a href="/bloodstream">Bloodstream</a>
          <a href="/flock">Flock 3D</a>
          <a href="/neoncity">Neon City</a>
          <a href="/robot">Robot 3D</a>
          <a href="/tesseract">Tesseract 4D</a>
          <a href="/matrix">Matrix Time</a>
          <a href="https://github.com/ewgenius/cells" target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
        </div>
      </nav>

      <div className="docs-layout">
        <aside className="docs-toc" aria-label="Table of contents">
          <div className="toc-title">On this page</div>
          {TOC.map((item) => (
            <a key={item.id} href={`#${item.id}`} className="toc-link">
              {item.label}
            </a>
          ))}
          <div className="toc-meta">
            <span className="toc-dot" />
            <span>
              {wasmState.status === "ready"
                ? "docs.wasm ready"
                : wasmState.status === "error"
                  ? "wasm error"
                  : "loading wasm..."}
            </span>
          </div>
        </aside>

        <main className="docs-main">
          <section id="overview" className="doc-sec doc-hero">
            <div className="hero-kicker">Interactive Guide</div>
            <h1>Cells ECS Documentation</h1>
            <p className="doc-lead">
              Cells is a modular Entity Component System framework written in Blood.
              Every interactive lab on this page runs a real <code>cells.World</code> compiled to WebAssembly.
            </p>

            <h2>Packages</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Package</th>
                    <th>Path</th>
                    <th>Description</th>
                  </tr>
                </thead>
                <tbody>
                  {PACKAGES.map(([name, pkgPath, desc]) => (
                    <tr key={name}>
                      <td><code>{name}</code></td>
                      <td><code>{pkgPath}</code></td>
                      <td>{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section id="install" className="doc-sec">
            <h2>Install &amp; Quickstart</h2>
            <p>Add the core package to your Blood project:</p>
            <CodeBlock
              lang="sh"
              code={`blood pkg add github:ewgenius/cells@v0.0.4 --path=pkg/cells
blood pkg lock`}
            />
            <p>Add optional packages the same way:</p>
            <CodeBlock
              lang="sh"
              code={`blood pkg add github:ewgenius/cells@v0.0.4 --path=pkg/cells-physics
blood pkg add github:ewgenius/cells@v0.0.4 --path=pkg/cells-spatial
blood pkg add github:ewgenius/cells@v0.0.4 --path=pkg/cells-sched --caps=Scheduler`}
            />
            <p>Run the full workspace verification suite:</p>
            <CodeBlock
              lang="sh"
              code={`blood pkg lock
blood load .
blood check && blood test --release && blood lint`}
            />
          </section>

          <section id="entities" className="doc-sec">
            <h2>Entities (<code>EntityId</code>)</h2>
            <p>
              An entity is a 64-bit generational handle. It holds no data.
              It identifies one row across component storage.
            </p>
            <p>
              When you despawn an entity, its index returns to a free list and its generation increments (skipping <code>0</code>, the null sentinel).
              Any old handle fails <code>w.is_alive(id)</code> instead of referencing a recycled slot.
            </p>
            <CodeBlock
              lang="blood"
              code={`let w = cells.World.new()
let e0 = w.spawn()
let e1 = w.spawn()
w.despawn(e0)?
let recycled = w.spawn() // same index as e0, higher generation
assert !w.is_alive(e0)
assert w.is_alive(recycled)`}
            />
            {wasm ? <EntityLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="archetypes" className="doc-sec">
            <h2>Components &amp; Archetypes</h2>
            <p>
              Register each component once with a <code>StorageMode</code> and <code>ColumnKind</code>.
              <code>Table</code> and <code>Tag</code> components group entities into contiguous archetype tables with 64-row metadata blocks.
              <code>Sparse</code> components attach and detach without moving rows.
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>StorageMode</th>
                    <th>Memory Layout</th>
                    <th>Archetype Move</th>
                    <th>Best For</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><code>Table</code></td>
                    <td>Contiguous archetype columns</td>
                    <td>Yes</td>
                    <td>Dense data read every tick</td>
                  </tr>
                  <tr>
                    <td><code>Tag</code></td>
                    <td>Zero-byte archetype column</td>
                    <td>Yes</td>
                    <td>Stable markers (<code>active</code>, <code>unit</code>)</td>
                  </tr>
                  <tr>
                    <td><code>Sparse</code></td>
                    <td>Paged sparse-set lookup</td>
                    <td>No</td>
                    <td>Rare or frequently toggled state</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <CodeBlock
              lang="blood"
              code={`let c_pos = w.register_component(cells.ComponentSpec {
    key: "pos",
    storage: cells.StorageMode.Table,
    layout: cells.ColumnKind.Floats { lanes: 2u32 },
})?
let c_active = w.register_component(cells.ComponentSpec {
    key: "active",
    storage: cells.StorageMode.Tag,
    layout: cells.ColumnKind.Tag,
})?`}
            />
            {wasm ? <ArchetypeLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="queries" className="doc-sec">
            <h2>Cached Queries &amp; Change Ticks</h2>
            <p>
              A <code>QueryFilter</code> matches entities by component presence (<code>with_comps</code>, <code>without_comps</code>, <code>any_of</code>), relations, enabled state, and change ticks (<code>changed_since</code>, <code>added_since</code>).
              Call <code>w.advance_tick()</code> once per simulation step to advance change tracking.
            </p>
            <CodeBlock
              lang="blood"
              code={`let q = w.register_query(cells.QueryFilter {
    with_comps: [c_score, c_active],
    without_comps: [c_dead],
})?

w.for_each_block_words_mut(q, c_score) { count, mut scores =>
    for i in 0..count {
        scores[i] += 1u64
    }
}?
let _ = w.advance_tick()`}
            />
            <p>
              Block iterators operate on archetype-level (<code>Table</code> and <code>Tag</code>) matches and stamp block change metadata.
              Use <code>query_for_each_entity</code> or <code>query_count</code> when filtering by <code>Sparse</code> components, relations, or <code>changed_since</code>.
            </p>
            {wasm ? <QueryLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="commands" className="doc-sec">
            <h2>Deferred Commands (<code>CommandBuffer</code>)</h2>
            <p>
              Record structural edits (spawn, despawn, add/remove component, link/unlink) into a <code>CommandBuffer</code> during iteration or across parallel workers.
              <code>merge_command_buffers</code> sorts buffers by <code>worker_id</code>, and <code>w.flush_commands(cb)</code> validates the batch before applying mutations.
            </p>
            <CodeBlock
              lang="blood"
              code={`let cb = cells.CommandBuffer.new(0u32)
cb.push_despawn(expired)
cb.push_add_tag(target, c_active)
let spawned = w.flush_commands(cb)?`}
            />
          </section>

          <section id="relations" className="doc-sec">
            <h2>Relations, Hierarchies &amp; Prefabs</h2>
            <p>
              Relations are directed edges <code>(src, rel, dst)</code> stored without fragmenting archetypes.
              <code>REL_CHILD_OF</code> maintains an exclusive, acyclic tree with cascade delete.
              <code>REL_IS_A</code> resolves inherited prefab components and copies fields marked <code>COMP_FLAG_AUTO_OVERRIDE</code>.
            </p>
            <CodeBlock
              lang="blood"
              code={`let child_of = cells.RelationId.new(cells.REL_CHILD_OF)
let _ = w.link(child, child_of, root)?

let inst = w.instantiate_prefab(prefab)?
let hp = w.get_word_resolved(inst, c_hp)?`}
            />
            {wasm ? <RelationLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="events" className="doc-sec">
            <h2>Observers &amp; Events</h2>
            <p>
              Use observers (<code>w.observe(spec)</code>) to react to component add, change, remove, enable, or disable transitions wave-by-wave via <code>w.flush_observers(handler)</code>.
              Use double-buffered <code>EventQueue&lt;E&gt;</code> for frame-scoped messages between systems (<code>push</code>, <code>swap</code>, <code>read</code>).
            </p>
            <CodeBlock
              lang="text"
              label="Double-buffered queue"
              code={`Frame N:   systems -> push() -> [ write buf ]    [ read buf ] -> read()
                                      |                ^
                                      +--- swap() -----+`}
            />
          </section>

          <section id="spatial-net" className="doc-sec">
            <h2>Spatial Hash Grid &amp; Rollback</h2>
            <p>
              <code>cells.spatial</code> provides 2D and 3D spatial hash grids, Morton ordering, and Roaring area-of-interest diffs.
              <code>cells.net</code> captures only components flagged <code>COMP_FLAG_ROLLBACK</code> into a fixed-size <code>RollbackRing</code> and computes deterministic FNV-1a checksums.
            </p>
            <CodeBlock
              lang="blood"
              code={`let grid = cells.spatial.Grid2D.new(60.0f32)?
let vis = grid.query_aabb(min_x, min_y, max_x, max_y)

let ring = cells.net.RollbackRing.new(32u64)?
ring.capture(w)?
// ... advance ticks ...
ring.restore(mut w, saved_tick)?`}
            />
            {wasm ? <SpatialRollbackLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="plasmascript" className="doc-sec">
            <h2>PlasmaScript</h2>
            <p>
              <code>plasmascript</code> is a small JavaScript subset running on a deterministic bytecode VM written in Blood.
              All per-entity script state lives in three <code>Sparse</code> ECS components (<code>plasmascript.ref</code>, <code>plasmascript.vars</code>, <code>plasmascript.fiber</code>), so rollback snapshots restore running scripts automatically.
            </p>
            <p>
              Live edits compile through <code>upsert_script</code>. If a script fails to compile, the previous bytecode stays active.
            </p>
            <CodeBlock
              lang="blood"
              code={`let engine = plasmascript.ScriptEngine.new(mut w, plasmascript.Limits.default())?
engine.bind_float_lane("x", c_pos, 0u64)
engine.bind_word("hp", c_hp)
let sid = engine.register_script("demo", script_src)?
let _ = engine.attach(mut w, entity, sid)?`}
            />
            {wasm ? <PlasmaScriptLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="demos" className="doc-sec">
            <h2>Live WebGPU Demos</h2>
            <p>Explore the full demos built on the same workspace packages:</p>
            <div className="demo-grid">
              {DEMOS.map(([href, title, desc]) => (
                <a key={href} href={href} className="demo-card">
                  <div className="demo-card-head">
                    <strong>{title}</strong>
                    <span className="demo-card-path">{href}</span>
                  </div>
                  <p>{desc}</p>
                </a>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
