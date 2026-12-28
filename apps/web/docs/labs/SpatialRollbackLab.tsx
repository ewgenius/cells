import { useRef, useState } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import type { DocsWasm, SpatialRollbackSnap } from "../wasm.ts";

interface SpatialRollbackLabProps {
  wasm: DocsWasm;
}

const ARENA_W = 420;
const ARENA_H = 240;
const CELL_SIZE = 60;

export function SpatialRollbackLab({ wasm }: SpatialRollbackLabProps) {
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

  const minX = snap.obs_x - snap.obs_hw;
  const maxX = snap.obs_x + snap.obs_hw;
  const minY = snap.obs_y - snap.obs_hh;
  const maxY = snap.obs_y + snap.obs_hh;

  const minCx = Math.floor(minX / CELL_SIZE);
  const maxCx = Math.floor(maxX / CELL_SIZE);
  const minCy = Math.floor(minY / CELL_SIZE);
  const maxCy = Math.floor(maxY / CELL_SIZE);

  const histIdx = snap.history.findIndex((h) => h.tick === snap.tick);
  const sliderVal = histIdx >= 0 ? histIdx : Math.max(0, snap.history.length - 1);

  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-badge">LIVE WASM</span>
        <span className="lab-title">Grid2D AOI dormancy and RollbackRing</span>
        <span className="lab-stat">
          {snap.active_count}/{snap.entities.length} awake / {snap.grid_cells} cells
        </span>
      </div>

      <svg
        className="lab-svg is-interactive"
        viewBox={`0 0 ${ARENA_W} ${ARENA_H}`}
        role="img"
        aria-label="Spatial hash grid and rollback observer"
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
        {/* Highlight spatial hash cells overlapping the observer AABB */}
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
                fill={hit ? "rgba(255, 53, 71, 0.11)" : "transparent"}
                stroke="rgba(255, 92, 108, 0.16)"
                strokeWidth="1"
              />
            );
          }),
        )}

        {/* Observer AABB */}
        <rect
          x={minX}
          y={minY}
          width={snap.obs_hw * 2}
          height={snap.obs_hh * 2}
          fill="rgba(255, 53, 71, 0.06)"
          stroke="#ff4c5c"
          strokeWidth="1.5"
          strokeDasharray="5 3"
        />

        {/* Entities */}
        {snap.entities.map((e) => (
          <circle
            key={e.index}
            cx={e.x}
            cy={e.y}
            r={e.dormant ? 4.5 : 6.2}
            fill={e.dormant ? "rgba(255, 178, 186, 0.25)" : "#ff3547"}
            stroke={e.dormant ? "rgba(255, 178, 186, 0.35)" : "#ffd6da"}
            strokeWidth={e.dormant ? 1 : 1.2}
          />
        ))}
      </svg>

      <div className="lab-controls">
        <button type="button" className={`lab-btn ${running ? "" : "is-primary"}`} onClick={() => setRunning((v) => !v)}>
          {running ? "Pause" : "Play"}
        </button>
        <button type="button" className="lab-btn" onClick={() => setSnap(wasm.srStep(0.032))}>
          Step tick
        </button>
        <button type="button" className="lab-btn" onClick={() => {
          setRunning(false);
          setSnap(wasm.srReset());
        }}>
          Reset
        </button>
        <span className="lab-spacer" />
        <span className="hash-pill" title="FNV-1a checksum over COMP_FLAG_ROLLBACK components">
          tick {snap.tick} / {snap.checksum}
        </span>
      </div>

      {snap.history.length > 1 && (
        <label className="scrub-bar">
          <span>RollbackRing</span>
          <input
            type="range"
            min={0}
            max={snap.history.length - 1}
            value={sliderVal}
            onChange={(ev) => {
              setRunning(false);
              const target = snap.history[Number(ev.target.value)];
              if (target) setSnap(wasm.srRestore(target.tick));
            }}
          />
          <span>
            {snap.history[0]?.tick}..{snap.history[snap.history.length - 1]?.tick}
          </span>
        </label>
      )}

      <div className="lab-log">{snap.last_event}</div>
    </div>
  );
}
