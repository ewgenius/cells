import { useState } from "react";
import type { DocsWasm, RelationDemoSnap, TreeNodeSnap } from "../wasm.ts";

interface RelationLabProps {
  wasm: DocsWasm;
}

interface PositionedNode {
  node: TreeNodeSnap;
  x: number;
  y: number;
}

function layoutTree(nodes: TreeNodeSnap[]): PositionedNode[] {
  const byDepth = new Map<number, TreeNodeSnap[]>();
  for (const n of nodes) {
    const list = byDepth.get(n.depth) ?? [];
    list.push(n);
    byDepth.set(n.depth, list);
  }
  const maxDepth = Math.max(0, ...Array.from(byDepth.keys()));
  const out: PositionedNode[] = [];
  for (let d = 0; d <= maxDepth; d += 1) {
    const row = byDepth.get(d) ?? [];
    const y = 34 + d * 64;
    row.forEach((node, idx) => {
      const x = ((idx + 1) / (row.length + 1)) * 420;
      out.push({ node, x, y });
    });
  }
  return out;
}

export function RelationLab({ wasm }: RelationLabProps) {
  const [snap, setSnap] = useState<RelationDemoSnap>(() => wasm.relSnap());
  const [selectedRaw, setSelectedRaw] = useState<string>(() => snap.tree[1]?.raw ?? snap.tree[0]?.raw ?? "0");
  const [reparentTarget, setReparentTarget] = useState<string>("");

  const positioned = layoutTree(snap.tree);
  const posByRaw = new Map(positioned.map((p) => [p.node.raw, p]));
  const selected = snap.tree.find((n) => n.raw === selectedRaw) ?? snap.tree[0] ?? null;

  const height = Math.max(190, Math.max(0, ...positioned.map((p) => p.y)) + 44);

  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-badge">LIVE WASM</span>
        <span className="lab-title">ChildOf hierarchy and IsA prefab inheritance</span>
        <span className="lab-stat">{snap.tree.length} tree nodes / {snap.instances.length} instances</span>
      </div>

      <div className="rel-split">
        <div className="rel-pane">
          <div className="rel-sub">ChildOf tree (acyclic, cascade delete)</div>
          <svg className="lab-svg" viewBox={`0 0 420 ${height}`} role="img" aria-label="ChildOf entity tree">
            {positioned.map((p) => {
              const parentPos = posByRaw.get(p.node.parent);
              if (!parentPos) return null;
              return (
                <line
                  key={`edge-${p.node.raw}`}
                  x1={parentPos.x}
                  y1={parentPos.y + 14}
                  x2={p.x}
                  y2={p.y - 14}
                  stroke="rgba(255, 92, 108, 0.48)"
                  strokeWidth="1.5"
                />
              );
            })}
            {positioned.map((p) => {
              const isSel = selected?.raw === p.node.raw;
              const isTarget = reparentTarget === p.node.raw;
              return (
                <g
                  key={p.node.raw}
                  transform={`translate(${p.x}, ${p.y})`}
                  className="svg-entity"
                  onClick={() => {
                    if (reparentTarget && reparentTarget !== p.node.raw) {
                      setSnap(wasm.relReparent(reparentTarget, p.node.raw));
                      setReparentTarget("");
                    } else {
                      setSelectedRaw(p.node.raw);
                    }
                  }}
                >
                  <rect
                    x="-42"
                    y="-14"
                    width="84"
                    height="28"
                    rx="4"
                    fill={isTarget ? "#59220e" : isSel ? "#4a0f18" : "#150408"}
                    stroke={isTarget ? "#ff9d3b" : isSel ? "#ff4c5c" : "rgba(255,120,132,0.34)"}
                    strokeWidth={isSel || isTarget ? 1.8 : 1}
                  />
                  <text y="4" textAnchor="middle" className="svg-node-lbl">
                    {p.node.label} (d{p.node.depth})
                  </text>
                </g>
              );
            })}
          </svg>
          <div className="lab-controls">
            <button
              type="button"
              className="lab-btn is-primary"
              disabled={!selected}
              onClick={() => selected && setSnap(wasm.relAddChild(selected.raw))}
            >
              Add child
            </button>
            <button
              type="button"
              className="lab-btn"
              disabled={!selected}
              onClick={() => {
                if (!selected) return;
                setReparentTarget(reparentTarget === selected.raw ? "" : selected.raw);
              }}
            >
              {reparentTarget ? "Pick new parent..." : "Reparent"}
            </button>
            <button type="button" className="lab-btn" onClick={() => setSnap(wasm.relTryCycle())}>
              Test cycle
            </button>
            <button
              type="button"
              className="lab-btn is-danger"
              disabled={!selected}
              onClick={() => {
                if (!selected) return;
                const next = wasm.relDespawn(selected.raw);
                setSnap(next);
                setReparentTarget("");
                setSelectedRaw(next.tree[0]?.raw ?? "0");
              }}
            >
              Cascade delete
            </button>
          </div>
        </div>

        <div className="rel-pane">
          <div className="rel-sub">IsA prefab (UnitPrefab)</div>
          <div className="prefab-box">
            <div className="prefab-head">
              <strong>UnitPrefab</strong>
              <span>armor: {snap.prefab_armor} (AUTO_OVERRIDE)</span>
            </div>
            <label className="prefab-slider">
              <span>prefab hp: <strong>{snap.prefab_hp}</strong></span>
              <input
                type="range"
                min={20}
                max={200}
                step={5}
                value={snap.prefab_hp}
                onChange={(ev) => setSnap(wasm.relSetPrefabHp(Number(ev.target.value)))}
              />
            </label>
          </div>

          <div className="inst-list">
            {snap.instances.map((inst) => (
              <div key={inst.raw} className="inst-row">
                <div className="inst-info">
                  <strong>{inst.label}</strong>
                  <span className={inst.hp_overridden ? "badge-ovr" : "badge-inh"}>
                    hp {inst.hp} ({inst.hp_overridden ? "override" : "inherited"})
                  </span>
                  <span className="inst-armor">armor {inst.armor}</span>
                </div>
                <button
                  type="button"
                  className="lab-chip is-small"
                  onClick={() => setSnap(wasm.relOverrideHp(inst.raw, inst.hp_overridden ? 0 : 60))}
                >
                  {inst.hp_overridden ? "Inherit" : "Override 60"}
                </button>
              </div>
            ))}
          </div>

          <div className="lab-controls">
            <button type="button" className="lab-btn is-primary" onClick={() => setSnap(wasm.relInstantiate())}>
              Instantiate
            </button>
            <button type="button" className="lab-btn" onClick={() => {
              const next = wasm.relReset();
              setSnap(next);
              setReparentTarget("");
              setSelectedRaw(next.tree[1]?.raw ?? next.tree[0]?.raw ?? "0");
            }}>
              Reset
            </button>
          </div>
        </div>
      </div>

      <div className="lab-log">{snap.last_event}</div>
    </div>
  );
}
