import { useEffect, useRef, useState } from "react";
import { AbyssStage } from "../components/AbyssStage.tsx";
import type { AbyssTone, InspectorEntity } from "../components/AbyssStage.tsx";
import {
  ABYSS,
  clearAbyss,
  drawAbyssDepthGrid,
  drawDitherBlob,
  drawDitherRing,
  drawDitherSpecimen,
  drawScanlines,
} from "../components/ditherFx.ts";
import { useStepLoop } from "../useDocsWasm.ts";
import type {
  DocsWasm,
  PrefabInstanceSnap,
  RelationDemoSnap,
  TreeNodeSnap,
} from "../wasm.ts";
import "./LeviathanLab.css";

const VIEW_W = 440;
const VIEW_H = 280;
const HIVE_CX = 220;
const HIVE_CY = 140;
const ORBIT_R = 92;

type LabMode = "leviathan" | "hive";

const LAB_MODES: Array<{ id: LabMode; label: string }> = [
  { id: "leviathan", label: "Leviathan (ChildOf)" },
  { id: "hive", label: "Hive Brood (IsA)" },
];

const LEVIATHAN_CODE = `// Hierarchy links guard against cycles and cascade on despawn.
let spine_1 = w.spawn();
w.link(spine_1, child_of, head)?;
w.link(head, child_of, tail)?;    // Err(CycleDetected)
w.despawn(spine_1)?;              // Cascade deletes subtree`;

const HIVE_CODE = `// Prefab instances inherit components until overridden locally.
let brood = w.instantiate_prefab(hive_prefab)?;
w.set_word(hive_prefab, c_hp, 100)?; // Live for inheriting brood
w.set_word(brood, c_hp, 60)?;        // Snips tether (local override)`;

function findDefaultNode(tree: TreeNodeSnap[], selectedRaw: string | null): TreeNodeSnap | null {
  if (tree.length === 0) return null;
  if (selectedRaw !== null) {
    const match = tree.find((n) => n.raw === selectedRaw);
    if (match) return match;
  }
  return tree.find((n) => n.label === "spine_1") ?? tree[0];
}

function findDefaultBrood(
  instances: PrefabInstanceSnap[],
  selectedRaw: string | null,
): PrefabInstanceSnap | null {
  if (instances.length === 0) return null;
  if (selectedRaw !== null) {
    const match = instances.find((b) => b.raw === selectedRaw);
    if (match) return match;
  }
  return instances.find((b) => b.label === "brood_0") ?? instances[0];
}

function findDeepestNode(tree: TreeNodeSnap[]): TreeNodeSnap | null {
  if (tree.length === 0) return null;
  let deepest = tree[0];
  for (let i = 1; i < tree.length; i += 1) {
    if (tree[i].depth >= deepest.depth) {
      deepest = tree[i];
    }
  }
  return deepest;
}

function computeSegmentAngle(
  node: TreeNodeSnap,
  byRaw: Map<string, TreeNodeSnap>,
  childrenByParent: Map<string, TreeNodeSnap[]>,
): number {
  if (node.parent !== "0") {
    const parent = byRaw.get(node.parent);
    if (parent) {
      const dx = parent.x - node.x;
      const dy = parent.y - node.y;
      if (Math.hypot(dx, dy) > 0.01) {
        return Math.atan2(dy, dx);
      }
    }
  } else {
    const kids = childrenByParent.get(node.raw);
    if (kids && kids.length > 0) {
      const dx = node.x - kids[0].x;
      const dy = node.y - kids[0].y;
      if (Math.hypot(dx, dy) > 0.01) {
        return Math.atan2(dy, dx);
      }
    }
  }
  return 0;
}

function segmentRadius(node: TreeNodeSnap): number {
  if (node.label === "head") return 19;
  if (node.label === "fin_l") return 14;
  if (node.label === "tail") return 10;
  return Math.max(9.5, 14.5 - node.depth * 1.4);
}

function drawLeviathanCanvas(
  ctx: CanvasRenderingContext2D,
  snap: RelationDemoSnap,
  selectedRaw: string | null,
): void {
  const byRaw = new Map<string, TreeNodeSnap>();
  const childrenByParent = new Map<string, TreeNodeSnap[]>();
  for (const n of snap.tree) {
    byRaw.set(n.raw, n);
    if (n.parent !== "0") {
      const list = childrenByParent.get(n.parent);
      if (list) {
        list.push(n);
      } else {
        childrenByParent.set(n.parent, [n]);
      }
    }
  }

  // Submerged wake halo under the head
  const root = snap.tree.find((n) => n.parent === "0") ?? snap.tree[0];
  if (root) {
    const pulse = 26 + Math.sin(snap.tick * 0.08) * 6;
    drawDitherRing(
      ctx,
      root.x,
      root.y,
      pulse,
      5,
      snap.cycle_rejected ? ABYSS.crimson : ABYSS.phosphorDim,
      snap.cycle_rejected ? 0.55 : 0.42,
    );
  }

  // Spine bones: child -> parent
  ctx.save();
  ctx.lineCap = "round";
  for (const node of snap.tree) {
    if (node.parent === "0") continue;
    const parent = byRaw.get(node.parent);
    if (!parent) continue;

    const isFin = node.label === "fin_l";
    const baseColor = snap.cycle_rejected
      ? ABYSS.crimson
      : isFin
        ? ABYSS.amber
        : ABYSS.phosphor;

    ctx.strokeStyle = snap.cycle_rejected
      ? "rgba(242, 73, 87, 0.24)"
      : isFin
        ? "rgba(245, 184, 65, 0.22)"
        : "rgba(62, 230, 197, 0.2)";
    ctx.lineWidth = isFin ? 5 : 6.5;
    ctx.beginPath();
    ctx.moveTo(node.x, node.y);
    ctx.lineTo(parent.x, parent.y);
    ctx.stroke();

    ctx.strokeStyle = baseColor;
    ctx.lineWidth = isFin ? 1.5 : 2;
    ctx.beginPath();
    ctx.moveTo(node.x, node.y);
    ctx.lineTo(parent.x, parent.y);
    ctx.stroke();

    // Knuckle node pointing toward parent
    const mx = (node.x + parent.x) * 0.5;
    const my = (node.y + parent.y) * 0.5;
    ctx.fillStyle = ABYSS.bone;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(Math.round(mx - 1.5), Math.round(my - 1.5), 3, 3);
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  // Render segments deepest-first so head crest leads the body
  const ordered = [...snap.tree].sort((a, b) => b.depth - a.depth);
  for (const node of ordered) {
    const isHead = node.label === "head";
    const isFin = node.label === "fin_l";
    const isTail = node.label === "tail";
    const isSelected = node.raw === selectedRaw;
    const angle = computeSegmentAngle(node, byRaw, childrenByParent);
    const seed = node.index * 13.7 + 3.1;

    const color = snap.cycle_rejected
      ? isHead
        ? ABYSS.crimson
        : isFin
          ? ABYSS.amber
          : "#c73d49"
      : isFin
        ? ABYSS.amber
        : isSelected
          ? "#6cf0d5"
          : ABYSS.phosphor;

    if (isHead) {
      drawDitherBlob(ctx, node.x, node.y, 20, 15, color, 0.85, seed, 2);
      drawDitherSpecimen(ctx, node.x, node.y, 17, angle, snap.cycle_rejected ? ABYSS.crimson : ABYSS.phosphor, 2);
      // Bioluminescent sensor eye glint
      const ex = node.x + Math.cos(angle) * 6;
      const ey = node.y + Math.sin(angle) * 6;
      ctx.fillStyle = snap.cycle_rejected ? "#ffd0d4" : ABYSS.bone;
      ctx.fillRect(Math.round(ex - 1), Math.round(ey - 1), 2, 2);
    } else if (isFin) {
      // Flared pectoral fin pointing away from parent
      const finAngle = angle + Math.PI;
      drawDitherBlob(ctx, node.x, node.y, 14, 9, ABYSS.amber, 0.65, seed, 2);
      drawDitherSpecimen(ctx, node.x, node.y, 12.5, finAngle, ABYSS.amber, 2);
    } else if (isTail) {
      drawDitherSpecimen(ctx, node.x, node.y, 10.5, angle, color, 2);
    } else {
      const r = segmentRadius(node);
      drawDitherBlob(ctx, node.x, node.y, r, r * 0.82, color, 0.72, seed, 2);
      drawDitherSpecimen(ctx, node.x, node.y, r * 0.92, angle, color, 2);
    }

    if (isSelected) {
      drawDitherRing(
        ctx,
        node.x,
        node.y,
        segmentRadius(node) + 6,
        3,
        isFin ? ABYSS.amber : snap.cycle_rejected ? ABYSS.crimson : ABYSS.phosphor,
        0.52,
      );
    }
  }
}

function drawHiveCanvas(
  ctx: CanvasRenderingContext2D,
  snap: RelationDemoSnap,
  selectedRaw: string | null,
): void {
  const hpNorm = Math.min(1, Math.max(0, (snap.prefab_hp - 20) / 180));
  const breath = Math.sin(snap.tick * 0.06) * 2.5;
  const motherRx = 26 + hpNorm * 18 + breath;
  const motherRy = 22 + hpNorm * 15 + breath * 0.8;

  // Expanding pulse rings from Hive Mother
  const p1 = 36 + ((snap.tick * 0.9) % 58);
  const a1 = Math.max(0.08, 0.52 * (1 - (p1 - 36) / 58));
  drawDitherRing(ctx, HIVE_CX, HIVE_CY, p1, 4, ABYSS.phosphor, a1);

  // Outer brooding aura + inner carapace
  drawDitherBlob(ctx, HIVE_CX, HIVE_CY, motherRx + 7, motherRy + 6, ABYSS.phosphorDim, 0.78, 9.2, 2);
  drawDitherBlob(ctx, HIVE_CX, HIVE_CY, motherRx, motherRy, ABYSS.phosphor, 0.92, 4.7, 2);

  // Dark inner core cavity so the Hive Mother reads as a biological generator
  drawDitherBlob(ctx, HIVE_CX, HIVE_CY, motherRx * 0.36, motherRy * 0.36, ABYSS.void, 0.88, 12.4, 2);
  ctx.fillStyle = ABYSS.bone;
  ctx.globalAlpha = 0.78;
  ctx.fillRect(HIVE_CX - 2, HIVE_CY - 2, 4, 4);
  ctx.globalAlpha = 1;

  // Brood spawns
  for (const brood of snap.instances) {
    const isSelected = brood.raw === selectedRaw;
    const isOver = brood.hp_overridden;
    const color = isOver ? ABYSS.amber : ABYSS.phosphor;
    const broodHpNorm = Math.min(1, Math.max(0, (brood.hp - 20) / 180));
    const rad = 10.5 + broodHpNorm * 5.5;
    const tangent = Math.atan2(brood.y - HIVE_CY, brood.x - HIVE_CX) + Math.PI * 0.5;

    if (isOver || isSelected) {
      drawDitherRing(
        ctx,
        brood.x,
        brood.y,
        rad + (isSelected ? 7 : 5),
        isSelected ? 3.5 : 2.5,
        color,
        isSelected ? 0.62 : 0.42,
      );
    }

    drawDitherBlob(ctx, brood.x, brood.y, rad, rad * 0.85, color, 0.72, brood.index * 19.3, 2);
    drawDitherSpecimen(ctx, brood.x, brood.y, rad * 1.05, tangent, color, 2);
  }
}

function renderReticle(x: number, y: number, r: number, tone: AbyssTone) {
  const c = 6;
  const x0 = x - r;
  const y0 = y - r;
  const x1 = x + r;
  const y1 = y + r;
  const cls = tone === "amber" ? "lev-reticle is-amber" : tone === "crimson" ? "lev-reticle is-crimson" : "lev-reticle";
  return (
    <path
      className={cls}
      d={[
        `M${x0},${y0 + c} L${x0},${y0} L${x0 + c},${y0}`,
        `M${x1 - c},${y0} L${x1},${y0} L${x1},${y0 + c}`,
        `M${x0},${y1 - c} L${x0},${y1} L${x0 + c},${y1}`,
        `M${x1 - c},${y1} L${x1},${y1} L${x1},${y1 - c}`,
      ].join(" ")}
    />
  );
}

function buildCycleArc(from: TreeNodeSnap, to: TreeNodeSnap) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const lift = Math.min(72, Math.max(42, dist * 0.42));
  const cx = (from.x + to.x) * 0.5 + nx * lift;
  const cy = Math.max(24, Math.min(VIEW_H - 24, (from.y + to.y) * 0.5 + ny * lift));
  const path = `M${from.x.toFixed(1)},${from.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${to.x.toFixed(1)},${to.y.toFixed(1)}`;
  // Quadratic midpoint at t=0.5
  const lx = 0.25 * from.x + 0.5 * cx + 0.25 * to.x;
  const ly = Math.max(22, Math.min(VIEW_H - 18, 0.25 * from.y + 0.5 * cy + 0.25 * to.y));
  return { path, lx, ly };
}

function buildTether(bx: number, by: number, index: number) {
  const dx = bx - HIVE_CX;
  const dy = by - HIVE_CY;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const bow = (index % 2 === 0 ? 1 : -1) * 16;
  const cx = (HIVE_CX + bx) * 0.5 + nx * bow;
  const cy = (HIVE_CY + by) * 0.5 + ny * bow;
  const full = `M${HIVE_CX},${HIVE_CY} Q${cx.toFixed(1)},${cy.toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}`;
  const evalQ = (t: number) => {
    const inv = 1 - t;
    return {
      x: inv * inv * HIVE_CX + 2 * inv * t * cx + t * t * bx,
      y: inv * inv * HIVE_CY + 2 * inv * t * cy + t * t * by,
    };
  };
  const pA = evalQ(0.42);
  const pB = evalQ(0.58);
  const mid = evalQ(0.5);
  const stub1 = `M${HIVE_CX},${HIVE_CY} Q${((HIVE_CX + pA.x) * 0.5 + nx * bow * 0.35).toFixed(1)},${((HIVE_CY + pA.y) * 0.5 + ny * bow * 0.35).toFixed(1)} ${pA.x.toFixed(1)},${pA.y.toFixed(1)}`;
  const stub2 = `M${pB.x.toFixed(1)},${pB.y.toFixed(1)} Q${((pB.x + bx) * 0.5 + nx * bow * 0.35).toFixed(1)},${((pB.y + by) * 0.5 + ny * bow * 0.35).toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}`;
  return { full, stub1, stub2, mid };
}

function buildLeviathanInspector(
  node: TreeNodeSnap | null,
  tree: TreeNodeSnap[],
  cycleRejected: boolean,
): InspectorEntity | null {
  if (!node) return null;
  const parent = node.parent !== "0" ? tree.find((n) => n.raw === node.parent) ?? null : null;
  const tags = parent ? ["REL_CHILD_OF"] : ["ROOT"];
  if (cycleRejected) tags.push("CYCLE_GUARD");
  return {
    label: node.label,
    index: node.index,
    gen: node.gen,
    hex: node.hex,
    archetype: node.arch_label,
    tableFields: [
      {
        label: "parent",
        value: parent ? `${parent.label} (#${parent.index})` : "none (root)",
        tone: parent ? "phosphor" : "dim",
      },
      {
        label: "depth",
        value: String(node.depth),
        tone: node.depth >= 3 ? "amber" : undefined,
      },
      {
        label: "pos",
        value: `${node.x.toFixed(1)}, ${node.y.toFixed(1)}`,
      },
      {
        label: "relation",
        value: parent ? "REL_CHILD_OF" : "root",
        tone: cycleRejected ? "crimson" : parent ? "phosphor" : "dim",
      },
    ],
    sparseTags: tags,
  };
}

function buildHiveInspector(
  brood: PrefabInstanceSnap | null,
  prefabHp: number,
): InspectorEntity | null {
  if (!brood) return null;
  return {
    label: brood.label,
    index: brood.index,
    gen: brood.gen,
    hex: brood.hex,
    archetype: brood.arch_label,
    tableFields: [
      {
        label: "hp",
        value: String(brood.hp),
        tone: brood.hp_overridden ? "amber" : "phosphor",
      },
      {
        label: "source",
        value: brood.hp_overridden ? "override (local)" : `inherited (${prefabHp})`,
        tone: brood.hp_overridden ? "amber" : "phosphor",
      },
      {
        label: "armor",
        value: `${brood.armor} (AUTO_OVERRIDE)`,
        tone: "dim",
      },
      {
        label: "pos",
        value: `${brood.x.toFixed(1)}, ${brood.y.toFixed(1)}`,
      },
    ],
    sparseTags: brood.hp_overridden
      ? ["REL_IS_A", "HP_OVERRIDE"]
      : ["REL_IS_A", "INHERITING"],
  };
}

export function LeviathanLab({ wasm }: { wasm: DocsWasm }) {
  const [mode, setMode] = useState<LabMode>("leviathan");
  const [running, setRunning] = useState(true);
  const [snap, setSnap] = useState<RelationDemoSnap>(() => wasm.relSnap());
  const [selected, setSelected] = useState<{ leviathan: string | null; hive: string | null }>({
    leviathan: null,
    hive: null,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useStepLoop(running, (dt) => {
    setSnap(wasm.relStep(dt));
  });

  const selectedNode = findDefaultNode(snap.tree, selected.leviathan);
  const selectedBrood = findDefaultBrood(snap.instances, selected.hive);
  const activeSelectedRaw = mode === "leviathan" ? (selectedNode?.raw ?? null) : (selectedBrood?.raw ?? null);

  // Synchronize Canvas2D framebuffer with latest ECS relation snapshot.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    clearAbyss(ctx, VIEW_W, VIEW_H);
    drawAbyssDepthGrid(ctx, VIEW_W, VIEW_H, 40, 40);
    if (mode === "leviathan") {
      drawLeviathanCanvas(ctx, snap, activeSelectedRaw);
    } else {
      drawHiveCanvas(ctx, snap, activeSelectedRaw);
    }
    drawScanlines(ctx, VIEW_W, VIEW_H, 0.05);
  }, [snap, mode, activeSelectedRaw]);

  const rootNode = snap.tree.find((n) => n.parent === "0") ?? snap.tree[0] ?? null;
  const deepestNode = findDeepestNode(snap.tree);
  const showCycleArc =
    mode === "leviathan" &&
    snap.cycle_rejected &&
    rootNode !== null &&
    deepestNode !== null &&
    rootNode.raw !== deepestNode.raw;
  const cycleArc = showCycleArc ? buildCycleArc(deepestNode, rootNode) : null;

  const inspector =
    mode === "leviathan"
      ? buildLeviathanInspector(selectedNode, snap.tree, snap.cycle_rejected)
      : buildHiveInspector(selectedBrood, snap.prefab_hp);

  const statusTone: AbyssTone =
    mode === "leviathan"
      ? snap.cycle_rejected
        ? "crimson"
        : snap.tree.length === 0
          ? "amber"
          : "phosphor"
      : selectedBrood?.hp_overridden
        ? "amber"
        : "phosphor";

  const statusBadge =
    mode === "leviathan"
      ? snap.cycle_rejected
        ? "CYCLE_BLOCKED"
        : snap.tree.length === 0
          ? "SEVERED"
          : "REL_CHILD_OF"
      : selectedBrood?.hp_overridden
        ? "OVERRIDE"
        : "REL_IS_A";

  const statusText =
    mode === "leviathan" && snap.tree.length === 0
      ? "Entire Leviathan hierarchy despawned. Press Reset to respawn."
      : snap.last_event;

  const codeHighlightLine =
    mode === "leviathan"
      ? snap.cycle_rejected
        ? 4
        : 5
      : selectedBrood?.hp_overridden
        ? 4
        : 3;

  const handleReset = () => {
    setSnap(wasm.relReset());
    setSelected({ leviathan: null, hive: null });
  };

  const handleSever = () => {
    if (!selectedNode) return;
    setSnap(wasm.relDespawn(selectedNode.raw));
  };

  const handleTryCycle = () => {
    setSnap(wasm.relTryCycle());
  };

  const handlePrefabHp = (val: number) => {
    setSnap(wasm.relSetPrefabHp(val));
  };

  const handleToggleOverride = () => {
    if (!selectedBrood) return;
    setSnap(wasm.relOverrideHp(selectedBrood.raw, selectedBrood.hp_overridden ? 0 : 60));
  };

  const controls =
    mode === "leviathan" ? (
      <div className="lev-controls">
        <div className="lev-btn-row">
          <button
            type="button"
            className="abyss-btn is-crimson"
            disabled={!selectedNode}
            onClick={handleSever}
          >
            Sever Segment
          </button>
          <button
            type="button"
            className="abyss-btn is-amber"
            disabled={snap.tree.length < 2}
            onClick={handleTryCycle}
          >
            Test Loop (Cycle)
          </button>
        </div>
      </div>
    ) : (
      <div className="lev-controls">
        <div className="lev-slider-block">
          <div className="lev-slider-head">
            <span className="lev-slider-label">Brood Mutation (Prefab HP)</span>
            <span className="lev-slider-val">{snap.prefab_hp}</span>
          </div>
          <input
            type="range"
            className="abyss-range"
            aria-label="Brood Mutation Prefab HP"
            min={20}
            max={200}
            step={1}
            value={snap.prefab_hp}
            onChange={(e) => handlePrefabHp(Number(e.target.value))}
          />
        </div>
        <button
          type="button"
          className="abyss-btn is-amber lev-override-btn"
          disabled={!selectedBrood}
          onClick={handleToggleOverride}
        >
          {selectedBrood?.hp_overridden ? "Re-inherit" : "Mutate Locally"}
        </button>
      </div>
    );

  return (
    <AbyssStage
      codeTag="RELATIONS / DEPTH"
      title="The Leviathan & Brood"
      brief="Inspect animated REL_CHILD_OF hierarchy links with cycle protection and cascade despawn, or switch to REL_IS_A prefab inheritance with live local overrides."
      modes={LAB_MODES}
      activeMode={mode}
      onModeChange={(next) => setMode(next as LabMode)}
      running={running}
      onToggleRun={() => setRunning((r) => !r)}
      onReset={handleReset}
      status={{ badge: statusBadge, tone: statusTone, text: statusText }}
      tick={snap.tick}
      inspector={inspector}
      controls={controls}
      code={mode === "leviathan" ? LEVIATHAN_CODE : HIVE_CODE}
      codeLang="blood"
      codeHighlightLine={codeHighlightLine}
      codeNote={
        mode === "leviathan"
          ? "Click any segment to lock the reticle. Severing a parent cascade-despawns its attached subtree."
          : "Click any brood spawn to inspect inheritance. Overriding hp locally snips its prefab tether."
      }
    >
      <div className="lev-stage">
        <canvas
          ref={canvasRef}
          className="lev-canvas"
          width={VIEW_W}
          height={VIEW_H}
          aria-hidden="true"
        />

        <svg
          className="lev-overlay"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          role="group"
          aria-label={mode === "leviathan" ? "Leviathan hierarchy viewport" : "Hive brood prefab viewport"}
        >
          <defs>
            <marker
              id="lev-cycle-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M0,1 L9,5 L0,9 z" fill={ABYSS.crimson} />
            </marker>
          </defs>

          {/* Compact telemetry corner readout */}
          <text x="14" y="18" className="lev-hud-text">
            {mode === "leviathan" ? "REL: " : "PREFAB: "}
            <tspan
              className={`lev-hud-val${
                mode === "leviathan" && snap.cycle_rejected ? " is-crimson" : ""
              }`}
            >
              {mode === "leviathan" ? "CHILD_OF" : "IS_A"}
            </tspan>
            {"  "}
            {mode === "leviathan" ? `SEGMENTS: ${snap.tree.length}` : `HP: ${snap.prefab_hp}`}
          </text>

          {mode === "leviathan" ? (
            <>
              {cycleArc && (
                <g>
                  <path className="lev-cycle-glow" d={cycleArc.path} />
                  <path
                    className="lev-cycle-arc"
                    d={cycleArc.path}
                    markerEnd="url(#lev-cycle-arrow)"
                  />
                  <rect
                    className="lev-cycle-badge-bg"
                    x={cycleArc.lx - 52}
                    y={cycleArc.ly - 9}
                    width="104"
                    height="18"
                    rx="3"
                  />
                  <text
                    className="lev-cycle-badge-text"
                    x={cycleArc.lx}
                    y={cycleArc.ly + 3}
                    textAnchor="middle"
                  >
                    CYCLE REJECTED
                  </text>
                </g>
              )}

              {snap.tree.map((node) => {
                const isSelected = selectedNode?.raw === node.raw;
                const isFin = node.label === "fin_l";
                const retTone: AbyssTone = snap.cycle_rejected
                  ? "crimson"
                  : isFin
                    ? "amber"
                    : "phosphor";
                const labelOffsetY = isFin ? 23 : node.label === "head" ? -26 : -19;
                const labelCls = `lev-node-label${
                  isSelected
                    ? " is-selected"
                    : isFin
                      ? " is-amber"
                      : snap.cycle_rejected && node.label === "head"
                        ? " is-crimson"
                        : ""
                }`;
                return (
                  <g
                    key={node.raw}
                    className={`lev-hit${isFin ? " is-amber" : ""}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Select segment ${node.label}, depth ${node.depth}`}
                    aria-pressed={isSelected}
                    onClick={() =>
                      setSelected((prev) => ({ ...prev, leviathan: node.raw }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelected((prev) => ({ ...prev, leviathan: node.raw }));
                      }
                    }}
                  >
                    <circle
                      className="lev-hit-circle"
                      cx={node.x}
                      cy={node.y}
                      r={node.label === "head" ? 24 : 18}
                    />
                    {isSelected &&
                      renderReticle(node.x, node.y, segmentRadius(node) + 6, retTone)}
                    {(isSelected || node.label === "head" || node.label === "tail") && (
                      <text
                        className={labelCls}
                        x={node.label === "head" ? node.x + 28 : node.label === "tail" ? node.x - 24 : node.x}
                        y={Math.max(26, Math.min(VIEW_H - 10, node.y + (isSelected ? segmentRadius(node) + 22 : labelOffsetY)))}
                        textAnchor="middle"
                      >
                        {isSelected ? `${node.label} · d${node.depth}` : node.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </>
          ) : (
            <>
              <circle
                className="lev-orbit-ring"
                cx={HIVE_CX}
                cy={HIVE_CY}
                r={ORBIT_R}
              />

              {/* Tethers from Hive Mother to each brood spawn */}
              {snap.instances.map((brood, idx) => {
                const t = buildTether(brood.x, brood.y, idx);
                if (brood.hp_overridden) {
                  return (
                    <g key={`tether-${brood.raw}`}>
                      <path className="lev-tether-snip" d={t.stub1} />
                      <path className="lev-tether-snip" d={t.stub2} />
                      <line
                        className="lev-snip-mark"
                        x1={t.mid.x - 4}
                        y1={t.mid.y - 4}
                        x2={t.mid.x + 4}
                        y2={t.mid.y + 4}
                      />
                      <line
                        className="lev-snip-mark"
                        x1={t.mid.x + 4}
                        y1={t.mid.y - 4}
                        x2={t.mid.x - 4}
                        y2={t.mid.y + 4}
                      />
                    </g>
                  );
                }
                return (
                  <g key={`tether-${brood.raw}`}>
                    <path className="lev-tether-glow" d={t.full} />
                    <path className="lev-tether" d={t.full} />
                  </g>
                );
              })}

              {/* Hive Mother readout */}
              <g pointerEvents="none">
                <rect
                  className="lev-tag-bg"
                  x={HIVE_CX - 34}
                  y={HIVE_CY + 34}
                  width="68"
                  height="15"
                  rx="3"
                />
                <text
                  className="lev-tag-text"
                  x={HIVE_CX}
                  y={HIVE_CY + 44.5}
                  textAnchor="middle"
                >
                  {`HIVE · ${snap.prefab_hp}`}
                </text>
              </g>

              {/* Brood spawn interactive targets */}
              {snap.instances.map((brood) => {
                const isSelected = selectedBrood?.raw === brood.raw;
                const isOver = brood.hp_overridden;
                const tone: AbyssTone = isOver ? "amber" : "phosphor";
                const tagText = isOver ? `${brood.label} · ${brood.hp} OVR` : `${brood.label} · ${brood.hp}`;
                const tagW = isOver ? 82 : 66;
                const tagY = brood.y < HIVE_CY ? Math.max(18, brood.y - 31) : Math.min(VIEW_H - 22, brood.y + 18);
                return (
                  <g
                    key={brood.raw}
                    className={`lev-hit${isOver ? " is-amber" : ""}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Select ${brood.label}, hp ${brood.hp}, ${isOver ? "local override" : "inherited"}`}
                    aria-pressed={isSelected}
                    onClick={() =>
                      setSelected((prev) => ({ ...prev, hive: brood.raw }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelected((prev) => ({ ...prev, hive: brood.raw }));
                      }
                    }}
                  >
                    <circle
                      className="lev-hit-circle"
                      cx={brood.x}
                      cy={brood.y}
                      r={21}
                    />
                    {isSelected && renderReticle(brood.x, brood.y, 19, tone)}
                    <rect
                      className={`lev-tag-bg${isOver ? " is-amber" : ""}`}
                      x={Math.max(4, Math.min(VIEW_W - tagW - 4, brood.x - tagW * 0.5))}
                      y={tagY}
                      width={tagW}
                      height="15"
                      rx="3"
                    />
                    <text
                      className={`lev-tag-text${isOver ? " is-amber" : ""}`}
                      x={Math.max(4 + tagW * 0.5, Math.min(VIEW_W - 4 - tagW * 0.5, brood.x))}
                      y={tagY + 10.5}
                      textAnchor="middle"
                    >
                      {tagText}
                    </text>
                  </g>
                );
              })}
            </>
          )}
        </svg>
      </div>
    </AbyssStage>
  );
}
