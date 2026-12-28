import { useDocsWasm } from "./useDocsWasm.ts";
import { CodeBlock } from "./CodeBlock.tsx";
import { EntityLab } from "./labs/EntityLab.tsx";
import { ArchetypeLab } from "./labs/ArchetypeLab.tsx";
import { QueryLab } from "./labs/QueryLab.tsx";
import { CommandLab } from "./labs/CommandLab.tsx";
import { RelationLab } from "./labs/RelationLab.tsx";
import { ObserverEventLab } from "./labs/ObserverEventLab.tsx";
import { SpatialRollbackLab } from "./labs/SpatialRollbackLab.tsx";
import { PlasmaScriptLab } from "./labs/PlasmaScriptLab.tsx";

const TOC = [
  { id: "overview", label: "Overview" },
  { id: "install", label: "Install" },
  { id: "entities", label: "Entities" },
  { id: "archetypes", label: "Archetypes" },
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
              Every interactive lab below runs a real <code>cells.World</code> compiled to WebAssembly.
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
              When you despawn an entity, its index returns to a free list and its generation increases.
              Old handles fail <code>w.is_alive(id)</code> instead of hitting a recycled slot.
            </p>
            {wasm ? <EntityLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="archetypes" className="doc-sec">
            <h2>Components &amp; Archetypes</h2>
            <p>
              Register each component once with a <code>StorageMode</code> and <code>ColumnKind</code>.
              <code>Table</code> and <code>Tag</code> components pack entities into contiguous archetype trays.
              <code>Sparse</code> components attach on a side index without moving rows.
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>StorageMode</th>
                    <th>Memory Layout</th>
                    <th>Row Move</th>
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
                    <td>Rare or toggled state</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {wasm ? <ArchetypeLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="queries" className="doc-sec">
            <h2>Cached Queries &amp; Change Ticks</h2>
            <p>
              A <code>QueryFilter</code> matches entities by component presence, relations, enabled state, and change ticks.
              Call <code>w.advance_tick()</code> once per step to drive <code>changed_since</code> and <code>added_since</code>.
            </p>
            {wasm ? <QueryLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="commands" className="doc-sec">
            <h2>Deferred Commands (<code>CommandBuffer</code>)</h2>
            <p>
              Queue structural edits into a <code>CommandBuffer</code> during iteration or across parallel workers.
              <code>w.flush_commands</code> applies the batch at a sync point.
              <code>w.flush_commands_guarded</code> validates every command first and rejects bad batches cleanly.
            </p>
            {wasm ? <CommandLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="relations" className="doc-sec">
            <h2>Relations, Hierarchies &amp; Prefabs</h2>
            <p>
              Relations are directed edges <code>(src, rel, dst)</code> that do not fragment archetypes.
              <code>REL_CHILD_OF</code> enforces an exclusive, acyclic tree with cascade delete.
              <code>REL_IS_A</code> resolves inherited prefab components and copies fields flagged <code>COMP_FLAG_AUTO_OVERRIDE</code>.
            </p>
            {wasm ? <RelationLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="events" className="doc-sec">
            <h2>Observers &amp; Events</h2>
            <p>
              Observers (<code>w.observe</code>) react to component lifecycle transitions wave-by-wave via <code>w.flush_observers</code>.
              Double-buffered <code>EventQueue&lt;E&gt;</code> passes frame-scoped messages cleanly between systems.
            </p>
            {wasm ? <ObserverEventLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="spatial-net" className="doc-sec">
            <h2>Spatial Hash Grid &amp; Rollback</h2>
            <p>
              <code>cells.spatial</code> provides 2D and 3D spatial hash grids, Morton ordering, and area-of-interest diffs.
              <code>cells.net</code> captures components flagged <code>COMP_FLAG_ROLLBACK</code> into a fixed-size <code>RollbackRing</code> with FNV-1a checksums.
            </p>
            {wasm ? <SpatialRollbackLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="plasmascript" className="doc-sec">
            <h2>PlasmaScript</h2>
            <p>
              <code>plasmascript</code> is a small JavaScript subset running on a deterministic bytecode VM written in Blood.
              Script state lives in three <code>Sparse</code> ECS components, so rollback snapshots restore running scripts automatically.
              If a live edit fails to compile, the previous bytecode keeps running.
            </p>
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
