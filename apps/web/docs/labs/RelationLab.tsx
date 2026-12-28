import { useCallback, useState } from "react";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherHull, drawDitherStarfield, PALETTE } from "../components/dither.ts";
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
    const y = 38 + d * 68;
    row.forEach((node, idx) => {
      const x = ((idx + 1) / (row.length + 1)) * 420;
      out.push({ node, x, y });
    });
  }
  return out;
}

export function RelationLab({ wasm }: RelationLabProps) {
  const [tab, setTab] = useState<"child" | "prefab">("child");
  const [snap, setSnap] = useState<RelationDemoSnap>(() => wasm.relSnap());
  const [selectedRaw, setSelectedRaw] = useState<string>(() => snap.tree[1]?.raw ?? snap.tree[0]?.raw ?? "0");

  const positioned = layoutTree(snap.tree);
  const posByRaw = new Map(positioned.map((p) => [p.node.raw, p]));
  const selected = snap.tree.find((n) => n.raw === selectedRaw) ?? snap.tree[0] ?? null;
  const rootPos = positioned[0] ?? null;
  const deepestPos = positioned.reduce<PositionedNode | null>(
    (best, cur) => (!best || cur.node.depth >= best.node.depth ? cur : best),
    null,
  );
  const treeH = Math.max(204, Math.max(0, ...positioned.map((p) => p.y)) + 44);

  const drawCraftBg = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    clearVoid(ctx, w, h);
    drawDitherStarfield(ctx, w, h, 404, 0.0018);
    drawDitherHull(ctx, w / 2, 42, 0.85, "#4a4a52");
  }, []);

  const code =
    tab === "child"
      ? `let child_of = cells.RelationId.new(cells.REL_CHILD_OF)
let _ = w.link(wing_l, child_of, core)?
let _ = w.link(thruster, child_of, wing_l)?
w.despawn(wing_l)? // cascades to children`
      : `let inst = w.instantiate_prefab(drone_prefab)?
let hp = w.get_word_resolved(inst, c_hp)?
// armor has COMP_FLAG_AUTO_OVERRIDE`;

  return (
    <LabFrame
      tabs={[
        { id: "child", label: "CHILD_OF" },
        { id: "prefab", label: "IS_A PREFAB" },
      ]}
      activeTab={tab}
      onTabChange={(id) => setTab(id as "child" | "prefab")}
      actions={
        tab === "child"
          ? [
              { label: "test cycle", onClick: () => setSnap(wasm.relTryCycle()) },
              {
                label: "reset",
                onClick: () => {
                  const next = wasm.relReset();
                  setSnap(next);
                  setSelectedRaw(next.tree[1]?.raw ?? next.tree[0]?.raw ?? "0");
                },
              },
            ]
          : [
              { label: "spawn drone", onClick: () => setSnap(wasm.relInstantiate()) },
              {
                label: "reset",
                onClick: () => {
                  const next = wasm.relReset();
                  setSnap(next);
                  setSelectedRaw(next.tree[1]?.raw ?? next.tree[0]?.raw ?? "0");
                },
              },
            ]
      }
      prompt={
        tab === "child"
          ? "children cascade-delete with their parent."
          : "instances inherit prefab values until overridden."
      }
      cue={
        tab === "child"
          ? "select a wing to add modules or sever its branch."
          : "drag blueprint hp, then override one drone."
      }
      status={{
        badge: snap.cycle_rejected
          ? "CYCLE REJECTED"
          : tab === "child"
            ? `${snap.tree.length} PARTS`
            : `${snap.instances.length} DRONES`,
        tone: snap.cycle_rejected ? "red" : "neutral",
        text: snap.last_event,
      }}
    >
      {tab === "child" ? (
        <div className="split-stage">
          <div className="visual-wrap is-compact">
            <DitherCanvas width={420} height={treeH} draw={drawCraftBg} ariaLabel="Spacecraft ChildOf hierarchy" />
            <svg className="wire-overlay" viewBox={`0 0 420 ${treeH}`}>
              {positioned.map((p) => {
                const parentPos = posByRaw.get(p.node.parent);
                if (!parentPos) return null;
                return (
                  <line
                    key={`edge-${p.node.raw}`}
                    x1={parentPos.x}
                    y1={parentPos.y + 13}
                    x2={p.x}
                    y2={p.y - 13}
                    stroke="rgba(228,228,234,0.45)"
                    strokeWidth="1.4"
                  />
                );
              })}
              {snap.cycle_rejected && rootPos && deepestPos && rootPos !== deepestPos && (
                <path
                  d={`M ${deepestPos.x} ${deepestPos.y} C ${deepestPos.x + 85} ${deepestPos.y}, ${rootPos.x + 95} ${rootPos.y}, ${rootPos.x + 42} ${rootPos.y}`}
                  fill="none"
                  stroke={PALETTE.crimsonBright}
                  strokeWidth="2"
                  strokeDasharray="5 3"
                />
              )}
              {positioned.map((p) => {
                const isSel = selected?.raw === p.node.raw;
                return (
                  <g
                    key={p.node.raw}
                    transform={`translate(${p.x}, ${p.y})`}
                    className="svg-click"
                    onClick={() => setSelectedRaw(p.node.raw)}
                  >
                    <rect
                      x="-44"
                      y="-13"
                      width="88"
                      height="26"
                      rx="3"
                      fill={isSel ? "#240c10" : "#111115"}
                      stroke={isSel ? PALETTE.crimsonBright : "rgba(228,228,234,0.34)"}
                      strokeWidth={isSel ? 1.6 : 1}
                    />
                    <text y="3.5" textAnchor="middle" className={isSel ? "svg-red-cap" : "svg-cap"}>
                      {p.node.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          <div className="side-col">
            <div className="inline-toggles">
              <button
                type="button"
                className="mini-toggle"
                disabled={!selected}
                onClick={() => selected && setSnap(wasm.relAddChild(selected.raw))}
              >
                + module on {selected?.label ?? "node"}
              </button>
              <button
                type="button"
                className="mini-toggle is-crimson"
                disabled={!selected}
                onClick={() => {
                  if (!selected) return;
                  const next = wasm.relDespawn(selected.raw);
                  setSnap(next);
                  setSelectedRaw(next.tree[0]?.raw ?? "0");
                }}
              >
                sever {selected?.label ?? "node"}
              </button>
            </div>
            <LiveCode
              code={code}
              pills={
                snap.cycle_rejected
                  ? [{ token: "REL_CHILD_OF", tone: "red" }]
                  : [{ token: "w.despawn(wing_l)?", tone: "dim" }]
              }
              annotations={
                snap.cycle_rejected
                  ? { 2: "Error.CycleDetected" }
                  : {}
              }
            />
          </div>
        </div>
      ) : (
        <div className="split-stage">
          <div className="prefab-stage">
            <div className="blueprint-card">
              <div className="blueprint-head">
                <strong>DroneBlueprint</strong>
                <span className="blueprint-meta">armor {snap.prefab_armor} (copied)</span>
              </div>
              <label className="blueprint-slider">
                <span>blueprint hp: <strong>{snap.prefab_hp}</strong></span>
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

            <div className="drone-grid">
              {snap.instances.map((inst) => (
                <div key={inst.raw} className={`drone-card ${inst.hp_overridden ? "is-override" : ""}`}>
                  <div className="drone-wire" aria-hidden="true">
                    {inst.hp_overridden ? "cut" : "IsA"}
                  </div>
                  <div className="drone-info">
                    <strong>{inst.label}</strong>
                    <span className={inst.hp_overridden ? "drone-ovr" : "drone-inh"}>
                      hp {inst.hp}
                    </span>
                    <span className="drone-arm">arm {inst.armor}</span>
                  </div>
                  <button
                    type="button"
                    className={`mini-toggle ${inst.hp_overridden ? "is-crimson is-on" : ""}`}
                    onClick={() => setSnap(wasm.relOverrideHp(inst.raw, inst.hp_overridden ? 0 : 60))}
                  >
                    {inst.hp_overridden ? "inherit" : "override 60"}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <LiveCode
            code={code}
            pills={[
              { token: "get_word_resolved", tone: "red" },
              { token: "COMP_FLAG_AUTO_OVERRIDE", tone: "dim" },
            ]}
          />
        </div>
      )}
    </LabFrame>
  );
}
