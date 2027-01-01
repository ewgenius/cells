import { useDocsWasm } from "./useDocsWasm.ts";
import { CodeBlock } from "./CodeBlock.tsx";
import { SonarLab } from "./labs/SonarLab.tsx";
import { LeviathanLab } from "./labs/LeviathanLab.tsx";
import { SectorLab } from "./labs/SectorLab.tsx";
import { SwarmLab } from "./labs/SwarmLab.tsx";

const TOC = [
  { id: "overview", label: "Overview" },
  { id: "install", label: "Install (v0.0.6)" },
  { id: "core", label: "Core Model" },
  { id: "sonar", label: "Abyssal Sonar" },
  { id: "relations", label: "Leviathan & Brood" },
  { id: "spatial-net", label: "Sector 09" },
  { id: "plasmascript", label: "Possessed Swarm" },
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
  ["/head", "Head 3D", "Anatomical 3D human head with 93 muscles, 11 joints, and FACS expressions."],
  ["/tornado", "Tornado 3D", "Volumetric EF0–EF5 tornado with Burgers-Rott/Sullivan physics, village destruction, ragdolls, and ColumnRing rewind."],
] as const;

export function DocsApp() {
  const wasmState = useDocsWasm();
  const wasm = wasmState.status === "ready" ? wasmState.wasm : null;

  const renderLabFallback = () => {
    if (wasmState.status === "error") {
      return <div className="lab-loading is-err">Failed to load /docs.wasm: {wasmState.error}</div>;
    }
    return <div className="lab-loading">Loading telemetry module (/docs.wasm)...</div>;
  };

  return (
    <div id="docs-shell">
      <nav id="site-nav" aria-label="Primary">
        <a className="nav-brand" href="/">
          <img src="/logo.svg" alt="" width="24" height="24" />
          <span className="nav-name">Cells</span>
          <span className="nav-pill">Blood</span>
        </a>
        <div className="nav-links">
          <a href="/docs" aria-current="page" className="is-current">Docs</a>
          <a href="/bloodstream">Bloodstream</a>
          <a href="/flock">Flock 3D</a>
          <a href="/neoncity">Neon City</a>
          <a href="/robot">Robot 3D</a>
          <a href="/tesseract">Tesseract 4D</a>
          <a href="/matrix">Matrix Time</a>
          <a href="/head">Head 3D</a>
          <a href="/tornado">Tornado 3D</a>
          <a href="https://github.com/ewgenius/cells" target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
        </div>
      </nav>

      <div className="docs-layout">
        <aside className="docs-toc" aria-label="Table of contents">
          <div className="toc-title">Telemetry Index</div>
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
            <div className="hero-kicker">Interactive Guide · v0.0.6</div>
            <h1>Cells ECS Documentation</h1>
            <p className="doc-lead">
              Cells is a modular Entity Component System framework written in Blood.
              Every showcase below runs a live <code>cells.World</code> compiled to WebAssembly.
              Click any entity in a viewport to inspect its real-time <code>EntityId</code>, archetype, and components.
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
            <p>Add the core package to your Blood project (<code>v0.0.6</code>):</p>
            <CodeBlock
              lang="sh"
              code={`blood pkg add github:ewgenius/cells@v0.0.6 --path=pkg/cells
blood pkg lock`}
            />
            <p>Add optional packages the same way:</p>
            <CodeBlock
              lang="sh"
              code={`blood pkg add github:ewgenius/cells@v0.0.6 --path=pkg/cells-physics
blood pkg add github:ewgenius/cells@v0.0.6 --path=pkg/cells-spatial
blood pkg add github:ewgenius/cells@v0.0.6 --path=pkg/cells-sched --caps=Scheduler`}
            />
            <p>Run the full workspace verification suite:</p>
            <CodeBlock
              lang="sh"
              code={`blood pkg lock
blood load .
blood check && blood test --release && blood lint`}
            />
          </section>

          <section id="core" className="doc-sec">
            <h2>Core Model</h2>
            <p>
              Every entity is a 64-bit generational handle (<code>flags</code> 4b, <code>generation</code> 28b, <code>index</code> 32b).
              When an entity despawns, its slot returns to a free list with a higher generation so stale handles fail <code>w.is_alive(id)</code>.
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
                    <td>Rare or toggled state (<code>pinged</code>, <code>dormant</code>)</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Queue structural edits inside a <code>CommandBuffer</code> during iteration or across parallel workers.
              Validate batches with <code>w.flush_commands_guarded</code> using <code>CommandHeader</code> and <code>CommandKind</code>:
            </p>
            <CodeBlock
              lang="blood"
              code={`let w = cells.World.new()
let c_pos = w.register_component(cells.ComponentSpec {
    key: "pos",
    storage: cells.StorageMode.Table,
    layout: cells.ColumnKind.Floats { lanes: 2u32 },
})?
let q = w.register_query(cells.QueryFilter {
    with_components: [c_pos],
    without_components: [c_dead],
})?

fn guard(w: cells.World, h: cells.CommandHeader, payload: [u8]) -> Option<cells.Error> {
    if (h.kind is cells.CommandKind.Despawn) {
        .Some(cells.Error.ValidationRejected { reason: "locked" })
    } else {
        .None
    }
}`}
            />
            <p>
              In <code>v0.0.5</code>, query filters use <code>with_components</code> / <code>without_components</code>, command types use <code>CommandHeader</code> / <code>CommandKind</code> (with <code>payload_offset</code>), relation edges use <code>(source, relation, target)</code>, and PlasmaScript uses <code>register_component_name</code>.
            </p>
          </section>

          <section id="sonar" className="doc-sec">
            <h2>Observers, Events &amp; Queries</h2>
            <p>
              Observers (<code>w.observe</code>) react to component lifecycle transitions wave-by-wave via <code>w.flush_observers</code> instead of polling every entity.
              Double-buffered <code>EventQueue&lt;E&gt;</code> carries contact blips safely to consumers on <code>swap()</code>.
              Click any echo in the scope to inspect its live <code>Sparse</code> tag, or click open water to emit a manual ping.
            </p>
            {wasm ? <SonarLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="relations" className="doc-sec">
            <h2>Relations, Hierarchies &amp; Prefabs</h2>
            <p>
              Relations are directed edges <code>(source, relation, target)</code> stored without fragmenting archetypes.
              <code>REL_CHILD_OF</code> enforces an exclusive, acyclic tree with cascade delete.
              <code>REL_IS_A</code> resolves inherited prefab components and copies fields flagged <code>COMP_FLAG_AUTO_OVERRIDE</code>.
            </p>
            {wasm ? <LeviathanLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="spatial-net" className="doc-sec">
            <h2>Spatial Hash Grid &amp; Rollback</h2>
            <p>
              <code>cells.spatial</code> provides 2D and 3D spatial hash grids, Morton ordering, and area-of-interest diffs so distant entities sleep.
              <code>cells.net</code> captures components flagged <code>COMP_FLAG_ROLLBACK</code> into a fixed-size <code>RollbackRing</code> with deterministic FNV-1a checksums.
            </p>
            {wasm ? <SectorLab wasm={wasm} /> : renderLabFallback()}
          </section>

          <section id="plasmascript" className="doc-sec">
            <h2>PlasmaScript</h2>
            <p>
              <code>plasmascript</code> is a small JavaScript subset running on a deterministic bytecode VM written in Blood.
              All per-entity script state lives in three <code>Sparse</code> ECS components, so rollback snapshots restore running scripts automatically.
              If a live edit fails to compile, the previous bytecode keeps running.
            </p>
            {wasm ? <SwarmLab wasm={wasm} /> : renderLabFallback()}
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
