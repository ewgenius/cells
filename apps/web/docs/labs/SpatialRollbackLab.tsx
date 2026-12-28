import { useCallback, useRef, useState } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherStarfield, PALETTE } from "../components/dither.ts";
import type { DocsWasm, SpatialRollbackSnap } from "../wasm.ts";

interface SpatialRollbackLabProps {
  wasm: DocsWasm;
}

const ARENA_W = 420;
const ARENA_H = 220;
const CELL_SIZE = 60;

export function SpatialRollbackLab({ wasm }: SpatialRollbackLabProps) {
  const [tab, setTab] = useState<"spatial" | "rollback">("spatial");
  const [snap, setSnap] = useState<SpatialRollbackSnap>(() => wasm.srSnap());
  const [running, setRunning] = useState(false);
  const draggingRef = useRef(false);

  useStepLoop(running, (dt) => {
    setSnap(wasm.srStep(dt));
  });

  const moveObserver = (ev: React.PointerEvent<SVGSVGElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * ARENA_W;
    const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * ARENA_H;
    setSnap(wasm.srObserver(x, y, snap.obs_hw, snap.obs_hh));
  };

  const drawSector = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    clearVoid(ctx, w, h);
    drawDitherStarfield(ctx, w, h, 505, 0.0014);
  }, []);

  const minX = snap.obs_x - snap.obs_hw;
  const maxX = snap.obs_x + snap.obs_hw;
  const minY = snap.obs_y - snap.obs_hh;
  const maxY = snap.obs_y + snap.obs_hh;

  const minCx = Math.floor(minX / CELL_SIZE);
  const maxCx = Math.floor(maxX / CELL_SIZE);
  const minCy = Math.floor(minY / CELL_SIZE);
  const maxCy = Math.floor(maxY / CELL_SIZE);

  const skipped = snap.entities.length - snap.active_count;
  const pctSkipped = snap.entities.length > 0 ? Math.round((skipped / snap.entities.length) * 100) : 0;

  const code =
    tab === "spatial"
      ? `let grid = Grid2D.new(60.0f32)?
let vis = grid.query_aabb(
    min_x, min_y, max_x, max_y,
)
// ${snap.active_count} awake, ${skipped} skipped`
      : `let ring = RollbackRing.new(32u64)?
ring.capture(w)?
ring.restore(mut w, ${snap.tick}u64)?
let hash = rollback_checksum(w)?`;

  return (
    <LabFrame
      tabs={[
        { id: "spatial", label: "SPATIAL AOI" },
        { id: "rollback", label: "ROLLBACK" },
      ]}
      activeTab={tab}
      onTabChange={(id) => setTab(id as "spatial" | "rollback")}
      actions={
        tab === "spatial"
          ? [
              { label: running ? "pause" : "play", active: running, onClick: () => setRunning((v) => !v) },
              { label: "step", onClick: () => setSnap(wasm.srStep(0.032)) },
              {
                label: "reset",
                onClick: () => {
                  setRunning(false);
                  setSnap(wasm.srReset());
                },
              },
            ]
          : [
              { label: running ? "pause" : "play", active: running, onClick: () => setRunning((v) => !v) },
              { label: "shockwave", onClick: () => setSnap(wasm.srShockwave(snap.obs_x, snap.obs_y)) },
              {
                label: "late input (-6t)",
                onClick: () => {
                  setRunning(false);
                  setSnap(wasm.srLateInput(6));
                },
              },
              {
                label: "reset",
                onClick: () => {
                  setRunning(false);
                  setSnap(wasm.srReset());
                },
              },
            ]
      }
      prompt={
        tab === "spatial"
          ? "distant entities sleep outside active grid cells."
          : "a rollback ring rewinds to an exact checksum."
      }
      cue={
        tab === "spatial"
          ? "drag the scanner across the sector."
          : "drop a shockwave, step forward, then click any tick dot to rewind."
      }
      status={{
        badge: tab === "spatial" ? `${snap.active_count} AWAKE / ${pctSkipped}% SKIPPED` : `TICK ${snap.tick}`,
        tone: tab === "rollback" ? "red" : "neutral",
        text: tab === "rollback" ? `checksum ${snap.checksum} | ${snap.last_event}` : snap.last_event,
      }}
    >
      <div className="split-stage">
        <div className="visual-wrap is-compact">
          <DitherCanvas width={ARENA_W} height={ARENA_H} draw={drawSector} ariaLabel="Spatial sector and rollback ring" />
          <svg
            className="wire-overlay is-interactive"
            viewBox={`0 0 ${ARENA_W} ${ARENA_H}`}
            onPointerDown={(ev) => {
              draggingRef.current = true;
              ev.currentTarget.setPointerCapture(ev.pointerId);
              moveObserver(ev);
            }}
            onPointerMove={(ev) => {
              if (!draggingRef.current) return;
              moveObserver(ev);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
          >
            {Array.from({ length: 7 }, (_, cx) =>
              Array.from({ length: 4 }, (_, cy) => {
                const hit = cx >= minCx && cx <= maxCx && cy >= minCy && cy <= maxCy;
                return (
                  <rect
                    key={`${cx}-${cy}`}
                    x={cx * CELL_SIZE}
                    y={cy * CELL_SIZE}
                    width={CELL_SIZE}
                    height={CELL_SIZE}
                    fill={hit ? "rgba(229, 57, 69, 0.1)" : "transparent"}
                    stroke="rgba(255,255,255,0.07)"
                    strokeWidth="1"
                  />
                );
              }),
            )}

            <rect
              x={minX}
              y={minY}
              width={snap.obs_hw * 2}
              height={snap.obs_hh * 2}
              fill="rgba(229,57,69,0.05)"
              stroke={PALETTE.crimsonBright}
              strokeWidth="1.4"
              strokeDasharray="4 3"
            />

            {snap.last_shock_tick > 0 && snap.tick - snap.last_shock_tick <= 6 && (
              <circle
                cx={snap.last_shock_x}
                cy={snap.last_shock_y}
                r={18 + (snap.tick - snap.last_shock_tick) * 14}
                fill="none"
                stroke={PALETTE.crimsonBright}
                strokeWidth="1.4"
                opacity={0.75}
              />
            )}

            {snap.entities.map((e) => (
              <circle
                key={e.index}
                cx={e.x}
                cy={e.y}
                r={e.dormant ? 3.8 : 5.6}
                fill={e.dormant ? "#4d4d57" : PALETTE.crimson}
                stroke={e.dormant ? "#6a6a76" : PALETTE.ink}
                strokeWidth={e.dormant ? 0.8 : 1.2}
              />
            ))}
          </svg>
        </div>

        <LiveCode
          code={code}
          pills={
            tab === "spatial"
              ? [{ token: "query_aabb", tone: "red" }]
              : [{ token: "ring.restore", tone: "red" }]
          }
          annotations={
            tab === "rollback"
              ? { 4: snap.checksum }
              : {}
          }
        />
      </div>

      {snap.history.length > 1 && (
        <div className="timeline-rail is-dense" role="group" aria-label="Rollback ring ticks">
          <div className="timeline-track" />
          {snap.history.slice(-14).map((h) => (
            <button
              key={h.tick}
              type="button"
              className={`timeline-dot-btn ${h.tick === snap.tick ? "is-current" : h.tick < snap.tick ? "is-past" : ""}`}
              title={`tick ${h.tick} (${h.hash})`}
              onClick={() => {
                setRunning(false);
                setSnap(wasm.srRestore(h.tick));
              }}
            >
              <span className="timeline-dot" />
              <span className="timeline-lbl">{h.tick}</span>
            </button>
          ))}
        </div>
      )}
    </LabFrame>
  );
}
