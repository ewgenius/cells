import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { AbyssStage } from "../components/AbyssStage.tsx";
import type { AbyssTone, InspectorEntity } from "../components/AbyssStage.tsx";
import {
  ABYSS,
  clearAbyss,
  drawAbyssDepthGrid,
  drawDitherBlob,
  drawDitherGridCell,
  drawDitherRing,
  drawDitherSpecimen,
} from "../components/ditherFx.ts";
import { useStepLoop } from "../useDocsWasm.ts";
import type { DocsWasm, SpatialEntitySnap, SpatialRollbackSnap } from "../wasm.ts";
import "./SectorLab.css";

export interface SectorLabProps {
  wasm: DocsWasm;
}

const WORLD_W = 420;
const WORLD_H = 240;
const CELL_SIZE = 60;
const GRID_COLS = WORLD_W / CELL_SIZE; // 7
const GRID_ROWS = WORLD_H / CELL_SIZE; // 4
const SHOCK_DURATION = 10;
const LATE_INPUT_TICKS = 8;

const SECTOR_CODE = `let grid = cells.spatial.Grid2D.new(60.0f32)?
let vis = grid.query_aabb(min_x, min_y, max_x, max_y)
if (!vis.contains(e.index())) {
    w.set_word(e, c_dormant, 1u64)?
}
ring.capture(w)?
ring.restore(mut w, target_tick)?
d.shockwave(d.obs_x, d.obs_y)
let checksum = cells.net.rollback_checksum(w)?`;

const CELL_COORDS: ReadonlyArray<{ gx: number; gy: number; key: string }> = (() => {
  const list: Array<{ gx: number; gy: number; key: string }> = [];
  for (let gy = 0; gy < GRID_ROWS; gy += 1) {
    for (let gx = 0; gx < GRID_COLS; gx += 1) {
      list.push({ gx, gy, key: `${gx},${gy}` });
    }
  }
  return list;
})();

type ActionNote =
  | { kind: "live" }
  | { kind: "drag" }
  | { kind: "rewind"; tick: number }
  | { kind: "breach"; ticksBack: number }
  | { kind: "reset" };

interface DragState {
  pointerId: number;
  offsetX: number;
  offsetY: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function clientToWorld(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: WORLD_W * 0.5, y: WORLD_H * 0.5 };
  return {
    x: ((clientX - rect.left) / rect.width) * WORLD_W,
    y: ((clientY - rect.top) / rect.height) * WORLD_H,
  };
}

function isShockVisible(snap: SpatialRollbackSnap): boolean {
  if (snap.last_shock_tick <= 0) return false;
  if (snap.tick < snap.last_shock_tick) return false;
  return snap.tick - snap.last_shock_tick <= SHOCK_DURATION;
}

function buildInspector(entity: SpatialEntitySnap | null): InspectorEntity | null {
  if (entity === null) return null;
  const speed = Math.hypot(entity.vx, entity.vy);
  const velTone: AbyssTone = entity.dormant ? "dim" : speed > 95 ? "crimson" : "amber";
  return {
    label: entity.label,
    index: entity.index,
    gen: entity.gen,
    hex: entity.hex,
    archetype: entity.arch_label,
    tableFields: [
      {
        label: "pos",
        value: `(${entity.x.toFixed(1)}, ${entity.y.toFixed(1)})`,
        tone: entity.dormant ? "dim" : "phosphor",
      },
      {
        label: "vel",
        value: `(${entity.vx.toFixed(1)}, ${entity.vy.toFixed(1)})`,
        tone: velTone,
      },
      {
        label: "grid_cell",
        value: `(${entity.cx}, ${entity.cy})`,
        tone: entity.dormant ? "dim" : "amber",
      },
      {
        label: "state",
        value: entity.dormant ? "dormant" : "awake",
        tone: entity.dormant ? "dim" : "phosphor",
      },
    ],
    sparseTags: entity.dormant ? ["dormant"] : [],
  };
}

function drawSectorFrame(
  ctx: CanvasRenderingContext2D,
  snap: SpatialRollbackSnap,
  selectedRaw: string | null,
): void {
  clearAbyss(ctx, WORLD_W, WORLD_H);

  const minX = snap.obs_x - snap.obs_hw;
  const maxX = snap.obs_x + snap.obs_hw;
  const minY = snap.obs_y - snap.obs_hh;
  const maxY = snap.obs_y + snap.obs_hh;
  const shockActive = isShockVisible(snap);

  // Track which grid cells hold at least one awake anomaly for warm amber boost.
  const awakeCells = new Uint8Array(GRID_COLS * GRID_ROWS);
  for (let i = 0; i < snap.entities.length; i += 1) {
    const e = snap.entities[i];
    if (e.dormant) continue;
    if (e.cx >= 0 && e.cx < GRID_COLS && e.cy >= 0 && e.cy < GRID_ROWS) {
      awakeCells[e.cy * GRID_COLS + e.cx] = 1;
    }
  }

  // Paint lit grid cells overlapping the surveillance spotlight AABB.
  for (let gy = 0; gy < GRID_ROWS; gy += 1) {
    const cy0 = gy * CELL_SIZE;
    const cy1 = cy0 + CELL_SIZE;
    if (cy1 <= minY || cy0 >= maxY) continue;
    for (let gx = 0; gx < GRID_COLS; gx += 1) {
      const cx0 = gx * CELL_SIZE;
      const cx1 = cx0 + CELL_SIZE;
      if (cx1 <= minX || cx0 >= maxX) continue;

      const occupied = awakeCells[gy * GRID_COLS + gx] === 1;
      const cellColor = shockActive && occupied
        ? ABYSS.crimson
        : occupied
          ? ABYSS.amber
          : ABYSS.phosphor;

      ctx.save();
      ctx.globalAlpha = occupied ? 0.27 : 0.19;
      drawDitherGridCell(
        ctx,
        cx0 + 1,
        cy0 + 1,
        CELL_SIZE - 2,
        CELL_SIZE - 2,
        cellColor,
        occupied ? 0.5 : 0.42,
        2,
      );
      ctx.restore();

      ctx.fillStyle = occupied
        ? shockActive
          ? "rgba(242, 73, 87, 0.34)"
          : "rgba(245, 184, 65, 0.28)"
        : "rgba(62, 230, 197, 0.22)";
      ctx.fillRect(cx0, cy0, CELL_SIZE, 1);
      ctx.fillRect(cx0, cy0 + CELL_SIZE - 1, CELL_SIZE, 1);
      ctx.fillRect(cx0, cy0, 1, CELL_SIZE);
      ctx.fillRect(cx0 + CELL_SIZE - 1, cy0, 1, CELL_SIZE);
    }
  }

  drawAbyssDepthGrid(ctx, WORLD_W, WORLD_H, CELL_SIZE, CELL_SIZE);

  // Expanding Bayer-dithered breach shockwave ring.
  if (shockActive) {
    const age = snap.tick - snap.last_shock_tick;
    const progress = age / SHOCK_DURATION;
    const radius = 14 + progress * 145;
    const thickness = Math.max(4, 15 * (1 - progress * 0.52));
    const alpha = Math.max(0.22, 0.92 * (1 - progress * 0.68));
    drawDitherRing(
      ctx,
      snap.last_shock_x,
      snap.last_shock_y,
      radius,
      thickness,
      ABYSS.crimson,
      alpha,
    );
    if (age >= 1) {
      drawDitherRing(
        ctx,
        snap.last_shock_x,
        snap.last_shock_y,
        radius * 0.62,
        Math.max(3, thickness * 0.45),
        ABYSS.amber,
        alpha * 0.52,
      );
    }
  }

  // Dormant anomalies render first as dim submerged blue stippled blobs.
  for (let i = 0; i < snap.entities.length; i += 1) {
    const e = snap.entities[i];
    if (!e.dormant) continue;
    const isSelected = e.raw === selectedRaw;
    ctx.save();
    ctx.globalAlpha = isSelected ? 0.8 : 0.48;
    drawDitherBlob(ctx, e.x, e.y, 7.5, 6.5, ABYSS.deep, 0.9, e.index + 3, 2);
    ctx.restore();
  }

  // Awake anomalies render on top as oriented bio-crimson/phosphor specimens.
  for (let i = 0; i < snap.entities.length; i += 1) {
    const e = snap.entities[i];
    if (e.dormant) continue;
    const angle = Math.atan2(e.vy, e.vx);
    const speed = Math.hypot(e.vx, e.vy);
    const isSelected = e.raw === selectedRaw;
    const agitated = shockActive || speed > 92;
    const bodyColor = agitated ? ABYSS.crimson : ABYSS.phosphor;

    const glow = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, isSelected ? 20 : 15);
    glow.addColorStop(
      0,
      agitated ? "rgba(242, 73, 87, 0.34)" : "rgba(62, 230, 197, 0.3)",
    );
    glow.addColorStop(1, "rgba(5, 9, 12, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(e.x, e.y, isSelected ? 20 : 15, 0, Math.PI * 2);
    ctx.fill();

    drawDitherSpecimen(ctx, e.x, e.y, isSelected ? 10 : 8.5, angle, bodyColor, 2);
  }
}

export function SectorLab({ wasm }: SectorLabProps) {
  const [snap, setSnap] = useState<SpatialRollbackSnap>(() => wasm.srSnap());
  const [running, setRunning] = useState(true);
  const [selectedRaw, setSelectedRaw] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [actionNote, setActionNote] = useState<ActionNote>({ kind: "live" });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  useStepLoop(running, (dt) => {
    setSnap(wasm.srStep(dt));
  });

  // Default to the first anomaly so the Mini ECS Inspector is live immediately.
  const selectedEntity: SpatialEntitySnap | null =
    snap.entities.find((e) => e.raw === selectedRaw) ?? snap.entities[0] ?? null;
  const activeRaw = selectedEntity?.raw ?? null;

  // Synchronize imperative Canvas2D drawing buffer with the current WASM snapshot.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    drawSectorFrame(ctx, snap, activeRaw);
  }, [snap, activeRaw]);

  const totalCount = snap.entities.length;
  const dormantCount = Math.max(0, totalCount - snap.active_count);
  const pctSkipped = totalCount > 0 ? Math.round((dormantCount / totalCount) * 100) : 0;
  const shockVisible = isShockVisible(snap);

  const spotLeft = snap.obs_x - snap.obs_hw;
  const spotTop = snap.obs_y - snap.obs_hh;
  const spotW = snap.obs_hw * 2;
  const spotH = snap.obs_hh * 2;
  const spotLabelY = spotTop < 17 ? spotTop + 13 : spotTop - 5;

  const status = (() => {
    if (shockVisible || actionNote.kind === "breach") {
      return {
        badge: "BREACH REPLAY",
        tone: "crimson" as AbyssTone,
        text: snap.last_event,
      };
    }
    if (actionNote.kind === "drag" || dragging) {
      return {
        badge: "AOI SCAN",
        tone: "amber" as AbyssTone,
        text: `${snap.active_count} awake across ${snap.grid_cells} indexed cells; ${dormantCount} skipped by Sparse dormant filter.`,
      };
    }
    if (actionNote.kind === "rewind" && !running) {
      return {
        badge: "REWOUND",
        tone: "amber" as AbyssTone,
        text: snap.last_event,
      };
    }
    return {
      badge: running ? "TRACKING" : "PAUSED",
      tone: (running ? "phosphor" : "dim") as AbyssTone,
      text: snap.last_event,
    };
  })();

  const codeHighlightLine =
    shockVisible || actionNote.kind === "breach"
      ? 8
      : actionNote.kind === "rewind" && !running
        ? 7
        : dragging || actionNote.kind === "drag"
          ? 2
          : 4;

  const codeNote =
    shockVisible || actionNote.kind === "breach"
      ? "Late input rewinds the 32-tick RollbackRing, injects the shockwave, and replays deterministically."
      : actionNote.kind === "rewind" && !running
        ? "Every snapshot checksum matches rollback_checksum(w) after restoring the ring slot."
        : "Dormant anomalies stay tagged in Sparse storage so Grid2D.query_aabb skips them in the step loop.";

  const handleToggleRun = () => {
    setRunning((prev) => {
      const next = !prev;
      if (next) setActionNote({ kind: "live" });
      return next;
    });
  };

  const handleReset = () => {
    dragRef.current = null;
    setDragging(false);
    const next = wasm.srReset();
    setSnap(next);
    setSelectedRaw(next.entities[0]?.raw ?? null);
    setRunning(true);
    setActionNote({ kind: "reset" });
  };

  const handleScrub = (tick: number) => {
    setRunning(false);
    setSnap(wasm.srRestore(tick));
    setActionNote({ kind: "rewind", tick });
  };

  const handleBreach = () => {
    setSnap(wasm.srLateInput(LATE_INPUT_TICKS));
    setActionNote({ kind: "breach", ticksBack: LATE_INPUT_TICKS });
  };

  const handleSpotlightPointerDown = (ev: ReactPointerEvent<SVGGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    ev.stopPropagation();
    const pt = clientToWorld(svg, ev.clientX, ev.clientY);
    dragRef.current = {
      pointerId: ev.pointerId,
      offsetX: pt.x - snap.obs_x,
      offsetY: pt.y - snap.obs_y,
    };
    setDragging(true);
    setActionNote({ kind: "drag" });
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };

  const handleSpotlightPointerMove = (ev: ReactPointerEvent<SVGGElement>) => {
    const drag = dragRef.current;
    const svg = svgRef.current;
    if (!drag || drag.pointerId !== ev.pointerId || !svg) return;
    const pt = clientToWorld(svg, ev.clientX, ev.clientY);
    const nextX = clamp(pt.x - drag.offsetX, 30, 390);
    const nextY = clamp(pt.y - drag.offsetY, 30, 210);
    setSnap(wasm.srObserver(nextX, nextY, snap.obs_hw, snap.obs_hh));
  };

  const finishDrag = (ev: ReactPointerEvent<SVGGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== ev.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    }
  };

  const handleSelectEntity = (ev: ReactPointerEvent<SVGGElement>, raw: string) => {
    ev.stopPropagation();
    setSelectedRaw(raw);
  };

  const corner = 10;

  return (
    <AbyssStage
      codeTag="SECTOR 09"
      title="Containment Sector 09"
      brief="Drag the surveillance spotlight to wake dormant anomalies via cells.spatial.Grid2D, or scrub the 32-tick RollbackRing and replay a deterministic breach impulse."
      running={running}
      onToggleRun={handleToggleRun}
      onReset={handleReset}
      rewind={{
        ticks: snap.history.map((h) => h.tick),
        currentTick: snap.tick,
        checksum: snap.checksum,
        onScrub: handleScrub,
      }}
      status={status}
      tick={snap.tick}
      inspector={buildInspector(selectedEntity)}
      controls={
        <div className="sec-controls">
          <button
            type="button"
            className="abyss-btn is-crimson sec-breach-btn"
            onClick={handleBreach}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" fill="currentColor" />
              <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
            </svg>
            <span>Breach Impulse (-{LATE_INPUT_TICKS}t)</span>
          </button>
          <div className="sec-readout" aria-live="polite">
            <span className="sec-readout-val is-awake">{snap.active_count} awake</span>
            <span className="sec-readout-sep" aria-hidden="true">{"\u00b7"}</span>
            <span className="sec-readout-val is-dormant">{pctSkipped}% dormant</span>
            <span className="sec-readout-sep" aria-hidden="true">{"\u00b7"}</span>
            <span className="sec-readout-val is-cells">{snap.grid_cells} active cells</span>
          </div>
        </div>
      }
      code={SECTOR_CODE}
      codeLang="blood"
      codeHighlightLine={codeHighlightLine}
      codeNote={codeNote}
    >
      <div className="sec-stage">
        <canvas
          ref={canvasRef}
          className="sec-canvas"
          width={WORLD_W}
          height={WORLD_H}
          aria-hidden="true"
        />
        <svg
          ref={svgRef}
          className="sec-overlay"
          viewBox={`0 0 ${WORLD_W} ${WORLD_H}`}
          role="img"
          aria-label="Containment Sector 09 spatial grid and rollback radar"
        >
          {/* Faint sector grid coordinate markers */}
          <g className="sec-cell-labels" aria-hidden="true">
            {CELL_COORDS.map(({ gx, gy, key }) => (
              <text
                key={key}
                x={gx * CELL_SIZE + 4}
                y={gy * CELL_SIZE + 10}
                className="sec-cell-coord"
              >
                {key}
              </text>
            ))}
          </g>

          {/* Breach epicenter marker */}
          {shockVisible && (
            <g className="sec-shock-marker" aria-hidden="true">
              <line
                x1={snap.last_shock_x - 6}
                y1={snap.last_shock_y}
                x2={snap.last_shock_x + 6}
                y2={snap.last_shock_y}
                className="sec-shock-cross"
              />
              <line
                x1={snap.last_shock_x}
                y1={snap.last_shock_y - 6}
                x2={snap.last_shock_x}
                y2={snap.last_shock_y + 6}
                className="sec-shock-cross"
              />
              <text
                x={clamp(snap.last_shock_x, 38, WORLD_W - 38)}
                y={snap.last_shock_y < 22 ? snap.last_shock_y + 15 : snap.last_shock_y - 9}
                textAnchor="middle"
                className="sec-shock-label"
              >
                BREACH t{snap.last_shock_tick}
              </text>
            </g>
          )}

          {/* Draggable Surveillance Spotlight AABB */}
          <g
            className={`sec-spotlight${dragging ? " is-dragging" : ""}`}
            onPointerDown={handleSpotlightPointerDown}
            onPointerMove={handleSpotlightPointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
          >
            <rect
              x={spotLeft}
              y={spotTop}
              width={spotW}
              height={spotH}
              className="sec-spot-rect"
            />
            <path
              d={[
                `M ${spotLeft} ${spotTop + corner} V ${spotTop} H ${spotLeft + corner}`,
                `M ${spotLeft + spotW - corner} ${spotTop} H ${spotLeft + spotW} V ${spotTop + corner}`,
                `M ${spotLeft} ${spotTop + spotH - corner} V ${spotTop + spotH} H ${spotLeft + corner}`,
                `M ${spotLeft + spotW - corner} ${spotTop + spotH} H ${spotLeft + spotW} V ${spotTop + spotH - corner}`,
              ].join(" ")}
              className="sec-spot-handles"
            />
            <line
              x1={snap.obs_x - 5}
              y1={snap.obs_y}
              x2={snap.obs_x + 5}
              y2={snap.obs_y}
              className="sec-spot-cross"
            />
            <line
              x1={snap.obs_x}
              y1={snap.obs_y - 5}
              x2={snap.obs_x}
              y2={snap.obs_y + 5}
              className="sec-spot-cross"
            />
            <text
              x={spotLeft + 6}
              y={spotLabelY}
              className="sec-spot-label"
            >
              Drag spotlight
            </text>
          </g>

          {/* Clickable anomalies with target bracket on selection */}
          {snap.entities.map((e) => {
            const isSelected = e.raw === activeRaw;
            const b = e.dormant ? 10 : 12;
            const c = 4;
            const labelFlipX = e.x > WORLD_W - 76;
            const labelX = labelFlipX ? e.x - 14 : e.x + 14;
            const labelY = e.y < 18 ? e.y + 12 : e.y - 6;

            return (
              <g
                key={e.raw}
                className={`sec-entity${isSelected ? " is-selected" : ""}${e.dormant ? " is-dormant" : ""}`}
                onPointerDown={(ev) => handleSelectEntity(ev, e.raw)}
              >
                <circle cx={e.x} cy={e.y} r={13} className="sec-hit" />
                {!isSelected && (
                  <circle cx={e.x} cy={e.y} r={9} className="sec-hover-ring" />
                )}
                {isSelected && (
                  <g className="sec-bracket-group" aria-hidden="true">
                    <path
                      d={[
                        `M ${e.x - b} ${e.y - b + c} V ${e.y - b} H ${e.x - b + c}`,
                        `M ${e.x + b - c} ${e.y - b} H ${e.x + b} V ${e.y - b + c}`,
                        `M ${e.x - b} ${e.y + b - c} V ${e.y + b} H ${e.x - b + c}`,
                        `M ${e.x + b - c} ${e.y + b} H ${e.x + b} V ${e.y + b - c}`,
                      ].join(" ")}
                      className="sec-bracket"
                    />
                    <text
                      x={labelX}
                      y={labelY}
                      textAnchor={labelFlipX ? "end" : "start"}
                      className="sec-entity-tag"
                    >
                      {e.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </AbyssStage>
  );
}
