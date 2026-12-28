import { useReducer, useRef } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardOutcome } from "../components/LabCard.tsx";
import type { DocsWasm, RollbackHistoryEntry, SpatialRollbackSnap } from "../wasm.ts";
import "./SpatialRollbackLab.css";

export interface SpatialRollbackLabProps {
  wasm: DocsWasm;
}

type LabMode = "spatial" | "rollback";

type LastAction =
  | { kind: "init" }
  | { kind: "mode"; mode: LabMode }
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "drag" }
  | { kind: "rewind"; tick: number; matched: boolean }
  | { kind: "late"; fromTick: number; toTick: number; shotTick: number }
  | { kind: "reset" };

interface LabState {
  mode: LabMode;
  snap: SpatialRollbackSnap;
  running: boolean;
  dragging: boolean;
  shotSeq: number;
  lastAction: LastAction;
}

type LabEvent =
  | { type: "mode"; mode: LabMode }
  | { type: "toggle_run" }
  | { type: "step"; snap: SpatialRollbackSnap }
  | { type: "drag_start" }
  | { type: "drag_move"; snap: SpatialRollbackSnap }
  | { type: "drag_end" }
  | { type: "rewind"; snap: SpatialRollbackSnap; tick: number }
  | { type: "late"; snap: SpatialRollbackSnap; fromTick: number }
  | { type: "reset"; snap: SpatialRollbackSnap };

const SVG_W = 420;
const SVG_H = 220;
const WORLD_H = 240;
const SCALE_Y = SVG_H / WORLD_H;
const CELL_SIZE = 60;
const CELL_H = CELL_SIZE * SCALE_Y;
const GRID_COLS = 7;
const GRID_ROWS = 4;

// Deterministic meadow grass tufts & firefly-night ambience
const GRASS_TUFTS = [
  { x: 26, y: 196, s: 1.0 },
  { x: 84, y: 42, s: 0.8 },
  { x: 138, y: 184, s: 0.9 },
  { x: 192, y: 36, s: 0.75 },
  { x: 262, y: 192, s: 1.05 },
  { x: 318, y: 50, s: 0.85 },
  { x: 366, y: 176, s: 0.95 },
  { x: 394, y: 92, s: 0.7 },
  { x: 48, y: 112, s: 0.8 },
  { x: 224, y: 138, s: 0.75 },
  { x: 112, y: 92, s: 0.7 },
  { x: 344, y: 128, s: 0.85 },
];

const MEADOW_STARS = [
  { x: 18, y: 18, r: 0.9, o: 0.45 },
  { x: 74, y: 14, r: 0.7, o: 0.35 },
  { x: 168, y: 22, r: 0.85, o: 0.4 },
  { x: 288, y: 16, r: 0.9, o: 0.5 },
  { x: 356, y: 28, r: 0.75, o: 0.35 },
  { x: 404, y: 46, r: 0.8, o: 0.42 },
  { x: 32, y: 158, r: 0.65, o: 0.25 },
  { x: 386, y: 204, r: 0.7, o: 0.28 },
];

// Vibrant glossy pool-ball palette for 18 pucks
const BALL_COLORS = [
  "#f4b942",
  "#5fa8ff",
  "#f2545b",
  "#8c7ae6",
  "#ff8a4c",
  "#3ec9a7",
  "#e86c9a",
  "#f2f4f8",
  "#f7c95e",
  "#4c8ef7",
  "#ff6b72",
  "#a29bfe",
  "#ffa46b",
  "#52d4b4",
  "#f08cb3",
  "#68d8f0",
  "#f6d878",
  "#ff7e6b",
];

// Rail diamond sights along top/bottom and left/right cushions
const DIAMOND_XS = [68, 118, 168, 252, 302, 352];
const DIAMOND_YS = [62, 110, 158];

function toSvgY(worldY: number): number {
  return worldY * SCALE_Y;
}

function toWorldY(svgY: number): number {
  return svgY / SCALE_Y;
}

function findHistoryEntry(history: RollbackHistoryEntry[], tick: number): RollbackHistoryEntry | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].tick === tick) return history[i];
  }
  return undefined;
}

function createInitialState(wasm: DocsWasm): LabState {
  return {
    mode: "spatial",
    snap: wasm.srSnap(),
    running: true,
    dragging: false,
    shotSeq: 0,
    lastAction: { kind: "init" },
  };
}

function reducer(state: LabState, event: LabEvent): LabState {
  switch (event.type) {
    case "mode":
      return {
        ...state,
        mode: event.mode,
        running: event.mode === "spatial",
        dragging: false,
        lastAction: { kind: "mode", mode: event.mode },
      };
    case "toggle_run": {
      const nextRun = !state.running;
      return {
        ...state,
        running: nextRun,
        lastAction: { kind: nextRun ? "play" : "pause" },
      };
    }
    case "step":
      return {
        ...state,
        snap: event.snap,
      };
    case "drag_start":
      return {
        ...state,
        dragging: true,
        lastAction: { kind: "drag" },
      };
    case "drag_move":
      return {
        ...state,
        snap: event.snap,
        lastAction: { kind: "drag" },
      };
    case "drag_end":
      return {
        ...state,
        dragging: false,
      };
    case "rewind": {
      const saved = findHistoryEntry(event.snap.history, event.tick);
      const matched = saved !== undefined && saved.hash === event.snap.checksum;
      return {
        ...state,
        running: false,
        snap: event.snap,
        lastAction: { kind: "rewind", tick: event.tick, matched },
      };
    }
    case "late":
      return {
        ...state,
        running: false,
        snap: event.snap,
        shotSeq: state.shotSeq + 1,
        lastAction: {
          kind: "late",
          fromTick: event.fromTick,
          toTick: event.snap.tick,
          shotTick: event.snap.last_shock_tick,
        },
      };
    case "reset":
      return {
        ...state,
        snap: event.snap,
        running: state.mode === "spatial",
        dragging: false,
        lastAction: { kind: "reset" },
      };
  }
}

export function SpatialRollbackLab({ wasm }: SpatialRollbackLabProps) {
  const [state, dispatch] = useReducer(reducer, wasm, createInitialState);
  const draggingRef = useRef(false);
  const { mode, snap, running, dragging, shotSeq, lastAction } = state;

  useStepLoop(running, (dt) => {
    dispatch({ type: "step", snap: wasm.srStep(dt) });
  });

  const moveLantern = (ev: React.PointerEvent<SVGSVGElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const svgX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * SVG_W;
    const svgY = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * SVG_H;
    const nextSnap = wasm.srObserver(svgX, toWorldY(svgY), snap.obs_hw, snap.obs_hh);
    dispatch({ type: "drag_move", snap: nextSnap });
  };

  const handleReset = () => {
    dispatch({ type: "reset", snap: wasm.srReset() });
  };

  const handleRewind = (tick: number) => {
    dispatch({ type: "rewind", snap: wasm.srRestore(tick), tick });
  };

  const handleLateShot = () => {
    const fromTick = snap.tick;
    const nextSnap = wasm.srLateInput(6);
    dispatch({ type: "late", snap: nextSnap, fromTick });
  };

  const total = snap.entities.length;
  const skipped = total - snap.active_count;
  const pctSkipped = total > 0 ? Math.round((skipped / total) * 100) : 0;

  // Spatial grid bounds matched directly to Grid2D(60.0) cell coordinates
  const minX = snap.obs_x - snap.obs_hw;
  const maxX = snap.obs_x + snap.obs_hw;
  const minY = snap.obs_y - snap.obs_hh;
  const maxY = snap.obs_y + snap.obs_hh;
  const minCx = Math.floor(minX / CELL_SIZE);
  const maxCx = Math.floor(maxX / CELL_SIZE);
  const minCy = Math.floor(minY / CELL_SIZE);
  const maxCy = Math.floor(maxY / CELL_SIZE);

  const lanternX = snap.obs_x;
  const lanternY = toSvgY(snap.obs_y);
  const queryW = snap.obs_hw * 2;
  const queryH = snap.obs_hh * 2 * SCALE_Y;
  const queryX = minX;
  const queryY = toSvgY(minY);

  // History tape metrics (covers the full 32-tick RollbackRing so slider and pips align 1:1)
  const visibleHistory = snap.history;
  const minHistTick = visibleHistory.length > 0 ? visibleHistory[0].tick : snap.tick;
  const maxHistTick = visibleHistory.length > 0 ? visibleHistory[visibleHistory.length - 1].tick : snap.tick;
  const savedEntry = findHistoryEntry(snap.history, snap.tick);
  const checksumMatchesSaved = savedEntry !== undefined && savedEntry.hash === snap.checksum;
  const showShockRing =
    snap.last_shock_tick > 0 &&
    snap.tick >= snap.last_shock_tick &&
    snap.tick - snap.last_shock_tick <= 14;
  const shockAge = showShockRing ? snap.tick - snap.last_shock_tick : 0;
  const shockR = 14 + shockAge * 10.5;
  const shockX = snap.last_shock_x;
  const shockY = toSvgY(snap.last_shock_y);
  const denseLabels = visibleHistory.length > 13;

  // Outcome banner copy
  let outcome: LabCardOutcome;
  if (mode === "spatial") {
    if (lastAction.kind === "drag") {
      outcome = {
        badge: "AOI updated",
        tone: "amber",
        text: `${snap.active_count} fireflies awake inside lit cells; ${skipped} sleeping (${pctSkipped}% skipped).`,
      };
    } else if (lastAction.kind === "pause") {
      outcome = {
        badge: "Paused",
        tone: "neutral",
        text: `Meadow frozen at tick ${snap.tick}. Drag the lantern to inspect which cells stay awake.`,
      };
    } else {
      outcome = {
        badge: `${snap.active_count} awake`,
        tone: "amber",
        text: `Only fireflies inside lantern-lit Grid2D cells tick; ${skipped} distant fireflies stay dormant (${pctSkipped}% skipped).`,
      };
    }
  } else if (lastAction.kind === "late") {
    outcome = {
      badge: "Replayed",
      tone: "coral",
      text: `Rewound from tick ${lastAction.fromTick} to tick ${lastAction.shotTick}, struck cue shot, replayed to tick ${lastAction.toTick}.`,
    };
  } else if (lastAction.kind === "rewind") {
    outcome = {
      badge: lastAction.matched ? "Exact match" : "Rewound",
      tone: lastAction.matched ? "teal" : "amber",
      text: lastAction.matched
        ? `Restored tick ${lastAction.tick}. FNV-1a checksum ${snap.checksum} matches the saved frame bit-for-bit.`
        : `Restored tick ${lastAction.tick} with checksum ${snap.checksum}.`,
    };
  } else {
    outcome = {
      badge: `${snap.history.length} saved ticks`,
      tone: checksumMatchesSaved ? "teal" : "amber",
      text: `Tape holds ticks ${minHistTick} to ${maxHistTick} ready for instant rewind. Try Late Cue Shot (-6 ticks) or drag the scrubber.`,
    };
  }

  // Code snippet + highlight line matching exact action
  const code =
    mode === "spatial"
      ? `let grid = Grid2D.new(60.0f32)?
let vis = grid.query_aabb(min_x, min_y, max_x, max_y)
if (!vis.contains(e.index())) { continue } // skip dormant
// ${snap.active_count} awake, ${skipped} skipped (${pctSkipped}%)`
      : `let ring = RollbackRing.new(32u64)?
ring.capture(w)?                      // ${snap.history.length} ticks saved
ring.restore(mut w, ${snap.tick}u64)?
let hash = rollback_checksum(w)?      // ${snap.checksum}`;

  const codeHighlightLine =
    mode === "spatial"
      ? lastAction.kind === "drag"
        ? 2
        : 3
      : lastAction.kind === "rewind" || lastAction.kind === "late"
        ? 3
        : 2;

  const codeNote =
    mode === "spatial"
      ? "Moving the lantern queries only overlapping 60px hash cells, so sleeping fireflies never run movement math."
      : "RollbackRing snapshots components flagged COMP_FLAG_ROLLBACK and verifies each restored frame with an FNV-1a checksum.";

  return (
    <LabCard
      eyebrow="Lab 07"
      title={mode === "spatial" ? "Firefly Meadow" : "Billiard Tape Rewind"}
      goal={
        mode === "spatial"
          ? "Drag the golden lantern across the meadow. Fireflies outside its lit grid cells go straight to sleep."
          : "Inject a late cue shot 6 ticks in the past, then scrub the tape rail to watch the FNV-1a checksum snap back bit-for-bit."
      }
      modes={[
        { id: "spatial", label: "Firefly Lantern" },
        { id: "rollback", label: "Billiard Rewind" },
      ]}
      activeMode={mode}
      onModeChange={(id) => dispatch({ type: "mode", mode: id as LabMode })}
      onReset={handleReset}
      controls={
        mode === "spatial" ? (
          <>
            <button
              type="button"
              className={`cta-btn ${running ? "is-amber" : "is-teal is-pulse"}`}
              onClick={() => dispatch({ type: "toggle_run" })}
            >
              {running ? "❚❚ Pause" : "▶ Play"}
            </button>
            <span className="click-cue">Drag the lantern to wake sleeping fireflies</span>
          </>
        ) : (
          <>
            <button
              type="button"
              className={`cta-btn is-primary${lastAction.kind !== "late" ? " is-pulse" : ""}`}
              onClick={handleLateShot}
            >
              Late Cue Shot (-6 ticks)
            </button>
            <button
              type="button"
              className={`cta-btn${running ? " is-teal" : ""}`}
              onClick={() => dispatch({ type: "toggle_run" })}
            >
              {running ? "❚❚ Pause" : "▶ Play"}
            </button>
          </>
        )
      }
      outcome={outcome}
      code={code}
      codeLang="blood"
      codeHighlightLine={codeHighlightLine}
      codeNote={codeNote}
    >
      {mode === "spatial" ? (
        <div className="sr-stage-wrap">
          <svg
            className={`sr-svg ${dragging ? "is-dragging" : "is-grabbable"}`}
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            role="img"
            aria-label="Firefly meadow spatial hash grid with draggable golden lantern"
            onPointerDown={(ev) => {
              draggingRef.current = true;
              ev.currentTarget.setPointerCapture(ev.pointerId);
              dispatch({ type: "drag_start" });
              moveLantern(ev);
            }}
            onPointerMove={(ev) => {
              if (!draggingRef.current) return;
              moveLantern(ev);
            }}
            onPointerUp={(ev) => {
              if (!draggingRef.current) return;
              draggingRef.current = false;
              if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
                ev.currentTarget.releasePointerCapture(ev.pointerId);
              }
              dispatch({ type: "drag_end" });
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
              dispatch({ type: "drag_end" });
            }}
          >
            <defs>
              <radialGradient id="sr-meadow-bg" cx="50%" cy="55%" r="72%">
                <stop offset="0%" stopColor="#122720" />
                <stop offset="60%" stopColor="#0b1815" />
                <stop offset="100%" stopColor="#070e11" />
              </radialGradient>

              <radialGradient id="sr-lantern-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(255, 224, 130, 0.42)" />
                <stop offset="38%" stopColor="rgba(244, 185, 66, 0.22)" />
                <stop offset="72%" stopColor="rgba(244, 185, 66, 0.06)" />
                <stop offset="100%" stopColor="rgba(244, 185, 66, 0)" />
              </radialGradient>

              <radialGradient id="sr-firefly-halo" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(255, 243, 186, 0.92)" />
                <stop offset="42%" stopColor="rgba(244, 185, 66, 0.52)" />
                <stop offset="100%" stopColor="rgba(244, 185, 66, 0)" />
              </radialGradient>

              <linearGradient id="sr-lantern-glass" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#fff7d1" />
                <stop offset="50%" stopColor="#f4b942" />
                <stop offset="100%" stopColor="#d9821e" />
              </linearGradient>

              <clipPath id="sr-meadow-clip">
                <rect x="0" y="0" width={SVG_W} height={SVG_H} />
              </clipPath>
            </defs>

            <g clipPath="url(#sr-meadow-clip)">
              {/* Night meadow backdrop */}
              <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="url(#sr-meadow-bg)" />

              {/* Subtle night sky dewdrop speckles */}
              {MEADOW_STARS.map((st, idx) => (
                <circle
                  key={`st-${idx}`}
                  cx={st.x}
                  cy={st.y}
                  r={st.r}
                  fill="#b8d4ff"
                  opacity={st.o}
                />
              ))}

              {/* Subtle emerald grass blades */}
              {GRASS_TUFTS.map((g, idx) => (
                <g
                  key={`gr-${idx}`}
                  transform={`translate(${g.x}, ${g.y}) scale(${g.s})`}
                  stroke="rgba(62, 201, 167, 0.22)"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  fill="none"
                >
                  <path d="M-4 4 Q-6 -2 -8 -5" />
                  <path d="M0 4 Q0 -3 1 -7" />
                  <path d="M4 4 Q6 -1 8 -4" />
                </g>
              ))}

              {/* Soft radial lantern pool of light */}
              <circle
                className="sr-lantern-aura"
                cx={lanternX}
                cy={lanternY}
                r={126}
                fill="url(#sr-lantern-glow)"
              />

              {/* 7x4 Grid2D cells mapped cleanly to 60x55 tiles */}
              {Array.from({ length: GRID_COLS }, (_, cx) =>
                Array.from({ length: GRID_ROWS }, (_, cy) => {
                  const hit = cx >= minCx && cx <= maxCx && cy >= minCy && cy <= maxCy;
                  return (
                    <g key={`cell-${cx}-${cy}`}>
                      <rect
                        x={cx * CELL_SIZE}
                        y={cy * CELL_H}
                        width={CELL_SIZE}
                        height={CELL_H}
                        fill={hit ? "rgba(244, 185, 66, 0.14)" : "rgba(7, 13, 16, 0.18)"}
                        stroke={hit ? "rgba(244, 185, 66, 0.32)" : "rgba(130, 170, 160, 0.12)"}
                        strokeWidth={hit ? 1.1 : 0.8}
                      />
                      <text
                        x={cx * CELL_SIZE + 5}
                        y={cy * CELL_H + 11}
                        fontFamily="var(--mono)"
                        fontSize="7"
                        fill={hit ? "rgba(255, 224, 145, 0.62)" : "rgba(120, 152, 168, 0.28)"}
                      >
                        {cx},{cy}
                      </text>
                    </g>
                  );
                }),
              )}

              {/* Active query_aabb window outline */}
              <rect
                x={queryX}
                y={queryY}
                width={queryW}
                height={queryH}
                rx="6"
                fill="rgba(244, 185, 66, 0.04)"
                stroke="rgba(244, 185, 66, 0.72)"
                strokeWidth="1.4"
                strokeDasharray="5 3.5"
              />

              {/* 18 Fireflies: glowing amber active vs cool-blue dormant */}
              {snap.entities.map((e) => {
                const fy = toSvgY(e.y);
                if (e.dormant) {
                  return (
                    <g key={e.index} transform={`translate(${e.x}, ${fy})`}>
                      <circle r="5.5" fill="rgba(95, 145, 220, 0.09)" />
                      <circle
                        r="2.9"
                        fill="#3b567c"
                        stroke="#6c90c4"
                        strokeWidth="0.9"
                        opacity="0.88"
                      />
                      <circle cx="-0.7" cy="-0.8" r="0.8" fill="#a8c7f5" opacity="0.55" />
                    </g>
                  );
                }

                return (
                  <g
                    key={e.index}
                    className={`sr-firefly-active${running ? " is-running" : ""}`}
                    transform={`translate(${e.x}, ${fy})`}
                  >
                    <circle r="13" fill="url(#sr-firefly-halo)" />
                    <g className="sr-firefly-wings">
                      <ellipse
                        cx="-4.6"
                        cy="-1.8"
                        rx="4.2"
                        ry="2.2"
                        transform="rotate(-24 -4.6 -1.8)"
                        fill="rgba(255, 248, 220, 0.42)"
                        stroke="rgba(255, 232, 160, 0.6)"
                        strokeWidth="0.5"
                      />
                      <ellipse
                        cx="4.6"
                        cy="-1.8"
                        rx="4.2"
                        ry="2.2"
                        transform="rotate(24 4.6 -1.8)"
                        fill="rgba(255, 248, 220, 0.42)"
                        stroke="rgba(255, 232, 160, 0.6)"
                        strokeWidth="0.5"
                      />
                    </g>
                    <circle r="4.1" fill="#f4b942" stroke="#fff3c4" strokeWidth="0.9" />
                    <circle cx="-1" cy="-1" r="1.4" fill="#fffdf0" />
                  </g>
                );
              })}

              {/* Prominent draggable Golden Lantern */}
              <g
                className={`sr-lantern-grab${dragging ? " is-dragging" : ""}`}
                transform={`translate(${lanternX}, ${lanternY})`}
              >
                {/* Bail handle */}
                <path
                  d="M-5.5 -10 Q0 -18 5.5 -10"
                  fill="none"
                  stroke="#d9b25b"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                {/* Brass roof cap */}
                <path
                  d="M-9 -6 L0 -12 L9 -6 Z"
                  fill="#9b6a24"
                  stroke="#f4d07d"
                  strokeWidth="1"
                  strokeLinejoin="round"
                />
                {/* Glowing lantern glass body */}
                <rect
                  x="-7"
                  y="-6"
                  width="14"
                  height="15"
                  rx="4"
                  fill="url(#sr-lantern-glass)"
                  stroke="#5d3c11"
                  strokeWidth="1.2"
                />
                {/* Inner vertical cage ribs */}
                <line x1="-2.4" y1="-6" x2="-2.4" y2="9" stroke="#8f5c1a" strokeWidth="0.7" opacity="0.55" />
                <line x1="2.4" y1="-6" x2="2.4" y2="9" stroke="#8f5c1a" strokeWidth="0.7" opacity="0.55" />
                {/* Filament flame */}
                <ellipse cx="0" cy="1.8" rx="2.6" ry="3.8" fill="#fffef2" />
                {/* Brass base */}
                <rect
                  x="-8.5"
                  y="8.5"
                  width="17"
                  height="3.6"
                  rx="1.6"
                  fill="#7d521a"
                  stroke="#f4d07d"
                  strokeWidth="0.8"
                />

                {/* Grab badge directly beneath lantern */}
                <g transform="translate(0, 22)">
                  <rect
                    x="-36"
                    y="-8.5"
                    width="72"
                    height="17"
                    rx="8.5"
                    fill="rgba(12, 14, 20, 0.9)"
                    stroke={dragging ? "#f4b942" : "rgba(244, 185, 66, 0.62)"}
                    strokeWidth="1"
                  />
                  <text
                    x="0"
                    y="3"
                    textAnchor="middle"
                    fontFamily="var(--mono)"
                    fontSize="8.2"
                    fontWeight="700"
                    fill="#ffe5a3"
                    letterSpacing="0.02em"
                  >
                    {dragging ? "Dragging..." : "Drag lantern"}
                  </text>
                </g>
              </g>

              {/* Compact legend bottom-left */}
              <g transform="translate(10, 198)">
                <rect
                  x="0"
                  y="0"
                  width="144"
                  height="16"
                  rx="8"
                  fill="rgba(9, 14, 16, 0.8)"
                  stroke="rgba(255, 255, 255, 0.1)"
                  strokeWidth="0.8"
                />
                <circle cx="11" cy="8" r="3" fill="#f4b942" />
                <text x="18" y="10.8" fontFamily="var(--mono)" fontSize="7.4" fill="#ffe5a3">
                  Awake
                </text>
                <circle cx="62" cy="8" r="2.7" fill="#3b567c" stroke="#6c90c4" strokeWidth="0.8" />
                <text x="69" y="10.8" fontFamily="var(--mono)" fontSize="7.4" fill="#9fb6d8">
                  Dormant (frozen)
                </text>
              </g>
            </g>
          </svg>

          <div className="sr-stat-pill" aria-live="polite">
            <span className="sr-stat-dot" aria-hidden="true" />
            <span>{snap.active_count} awake</span>
            <span className="sr-stat-sep">·</span>
            <span>{pctSkipped}% skipped</span>
          </div>
        </div>
      ) : (
        <div className="sr-stage-wrap">
          <svg
            className="sr-svg"
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            role="img"
            aria-label="Emerald felt billiard table showing deterministic rollback snapshots and cue shockwave"
          >
            <defs>
              <linearGradient id="sr-wood-rail" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#6c3f26" />
                <stop offset="50%" stopColor="#4c2b18" />
                <stop offset="100%" stopColor="#351c0f" />
              </linearGradient>

              <radialGradient id="sr-felt-bg" cx="50%" cy="46%" r="68%">
                <stop offset="0%" stopColor="#197856" />
                <stop offset="58%" stopColor="#10593f" />
                <stop offset="100%" stopColor="#0a3b2a" />
              </radialGradient>

              <radialGradient id="sr-brass-pocket" cx="35%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#f4d482" />
                <stop offset="55%" stopColor="#b8842e" />
                <stop offset="100%" stopColor="#6b4614" />
              </radialGradient>

              <radialGradient id="sr-ball-gloss" cx="32%" cy="28%" r="65%">
                <stop offset="0%" stopColor="rgba(255, 255, 255, 0.72)" />
                <stop offset="40%" stopColor="rgba(255, 255, 255, 0.14)" />
                <stop offset="100%" stopColor="rgba(0, 0, 0, 0.34)" />
              </radialGradient>

              <clipPath id="sr-felt-clip">
                <rect x="14" y="14" width={SVG_W - 28} height={SVG_H - 28} rx="8" />
              </clipPath>
            </defs>

            {/* Warm walnut outer rail */}
            <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="url(#sr-wood-rail)" />
            <rect
              x="2"
              y="2"
              width={SVG_W - 4}
              height={SVG_H - 4}
              rx="10"
              fill="none"
              stroke="rgba(255, 212, 158, 0.18)"
              strokeWidth="1"
            />

            {/* Rail diamond sights */}
            {DIAMOND_XS.map((dx) => (
              <g key={`dx-${dx}`}>
                <polygon
                  points={`${dx},4.5 ${dx + 2.6},7 ${dx},9.5 ${dx - 2.6},7`}
                  fill="#e7c67f"
                  opacity="0.72"
                />
                <polygon
                  points={`${dx},${SVG_H - 9.5} ${dx + 2.6},${SVG_H - 7} ${dx},${SVG_H - 4.5} ${dx - 2.6},${SVG_H - 7}`}
                  fill="#e7c67f"
                  opacity="0.72"
                />
              </g>
            ))}
            {DIAMOND_YS.map((dy) => (
              <g key={`dy-${dy}`}>
                <polygon
                  points={`4.5,${dy} 7,${dy + 2.6} 9.5,${dy} 7,${dy - 2.6}`}
                  fill="#e7c67f"
                  opacity="0.72"
                />
                <polygon
                  points={`${SVG_W - 9.5},${dy} ${SVG_W - 7},${dy + 2.6} ${SVG_W - 4.5},${dy} ${SVG_W - 7},${dy - 2.6}`}
                  fill="#e7c67f"
                  opacity="0.72"
                />
              </g>
            ))}

            {/* Inner emerald cushion bevel */}
            <rect
              x="12"
              y="12"
              width={SVG_W - 24}
              height={SVG_H - 24}
              rx="9"
              fill="#0a3324"
              stroke="#248b66"
              strokeWidth="1.2"
            />

            {/* Emerald green felt playing surface */}
            <g clipPath="url(#sr-felt-clip)">
              <rect x="14" y="14" width={SVG_W - 28} height={SVG_H - 28} fill="url(#sr-felt-bg)" />

              {/* Subtle table markings (baulk line & center spot) */}
              <line
                x1="108"
                y1="14"
                x2="108"
                y2={SVG_H - 14}
                stroke="rgba(255, 255, 255, 0.14)"
                strokeWidth="1"
              />
              <path
                d={`M 108 ${SVG_H / 2 - 26} A 26 26 0 0 0 108 ${SVG_H / 2 + 26}`}
                fill="none"
                stroke="rgba(255, 255, 255, 0.12)"
                strokeWidth="1"
              />
              <circle cx="108" cy={SVG_H / 2} r="2.2" fill="rgba(255, 255, 255, 0.3)" />
              <circle cx="210" cy={SVG_H / 2} r="2.6" fill="rgba(255, 255, 255, 0.25)" />
              <circle cx="312" cy={SVG_H / 2} r="2.4" fill="rgba(255, 255, 255, 0.28)" />

              {/* Cue strike crosshair at (obs_x, obs_y) */}
              <g
                transform={`translate(${lanternX}, ${lanternY})`}
                opacity={showShockRing ? 0.35 : 0.72}
              >
                <circle r="11" fill="none" stroke="rgba(255, 255, 255, 0.38)" strokeWidth="0.9" strokeDasharray="3 2.5" />
                <line x1="-15" y1="0" x2="-6" y2="0" stroke="rgba(255, 255, 255, 0.45)" strokeWidth="1" />
                <line x1="6" y1="0" x2="15" y2="0" stroke="rgba(255, 255, 255, 0.45)" strokeWidth="1" />
                <line x1="0" y1="-15" x2="0" y2="-6" stroke="rgba(255, 255, 255, 0.45)" strokeWidth="1" />
                <line x1="0" y1="6" x2="0" y2="15" stroke="rgba(255, 255, 255, 0.45)" strokeWidth="1" />
              </g>

              {/* Expanding white/coral cue-impact shockwave ring */}
              {showShockRing && (
                <g key={`shock-${shotSeq}-${snap.last_shock_tick}`}>
                  <circle
                    className="sr-shock-ring"
                    cx={shockX}
                    cy={shockY}
                    r={shockR}
                    fill="none"
                    stroke="#fff6f6"
                    strokeWidth="2.8"
                  />
                  <circle
                    className="sr-shock-ring"
                    cx={shockX}
                    cy={shockY}
                    r={Math.max(8, shockR - 11)}
                    fill="rgba(242, 84, 91, 0.1)"
                    stroke="#f2545b"
                    strokeWidth="2"
                  />
                  <circle cx={shockX} cy={shockY} r="3.4" fill="#fff6f6" />
                </g>
              )}

              {/* Crisp numbered glossy billiard pucks */}
              {snap.entities.map((e) => {
                const by = toSvgY(e.y);
                const color = BALL_COLORS[e.index % BALL_COLORS.length];
                const num = e.index + 1;
                return (
                  <g key={e.index} transform={`translate(${e.x}, ${by})`}>
                    {/* Contact shadow */}
                    <ellipse cx="1.8" cy="3.2" rx="7.2" ry="5.8" fill="rgba(4, 18, 12, 0.46)" />
                    {/* Ball base color */}
                    <circle r="7.2" fill={color} stroke="rgba(12, 14, 20, 0.45)" strokeWidth="0.9" />
                    {/* Gloss overlay */}
                    <circle r="7.2" fill="url(#sr-ball-gloss)" />
                    {/* White number medallion */}
                    <circle r="3.7" fill="rgba(255, 255, 255, 0.9)" />
                    <text
                      x="0"
                      y="2.1"
                      textAnchor="middle"
                      fontFamily="var(--mono)"
                      fontSize="5.4"
                      fontWeight="800"
                      fill="#0c0e14"
                    >
                      {num}
                    </text>
                    {/* Tiny specular highlight */}
                    <ellipse
                      cx="-2.6"
                      cy="-3.2"
                      rx="2"
                      ry="1.2"
                      transform="rotate(-28 -2.6 -3.2)"
                      fill="rgba(255, 255, 255, 0.65)"
                    />
                  </g>
                );
              })}

              {/* Corner & side brass pockets */}
              {[
                { cx: 14, cy: 14 },
                { cx: SVG_W / 2, cy: 11 },
                { cx: SVG_W - 14, cy: 14 },
                { cx: 14, cy: SVG_H - 14 },
                { cx: SVG_W / 2, cy: SVG_H - 11 },
                { cx: SVG_W - 14, cy: SVG_H - 14 },
              ].map((p, idx) => (
                <g key={`pk-${idx}`}>
                  <circle cx={p.cx} cy={p.cy} r="12.5" fill="url(#sr-brass-pocket)" />
                  <circle cx={p.cx} cy={p.cy} r="9.6" fill="#070d0b" />
                </g>
              ))}
            </g>
          </svg>

          <div
            className={`sr-stat-pill ${lastAction.kind === "late" ? "is-coral" : "is-teal"}`}
            aria-live="polite"
          >
            <span className="sr-stat-dot" aria-hidden="true" />
            <span>Tick {snap.tick}</span>
            <span className="sr-stat-sep">·</span>
            <span>{snap.history.length} in tape</span>
          </div>

          {/* Bold Tape Scrubber directly beneath the billiard table */}
          <div className="sr-tape-deck" role="group" aria-label="Rollback tape scrubber">
            <div className="sr-tape-head">
              <div className="sr-tape-label">
                <span>Rollback Tape</span>
                <span className="sr-tape-tick-chip">
                  Tick {snap.tick} / {maxHistTick}
                </span>
              </div>

              <div className={`sr-checksum-badge${checksumMatchesSaved ? "" : " is-diverged"}`}>
                <span className="sr-checksum-key">FNV-1a</span>
                <span className="sr-checksum-val">{snap.checksum}</span>
                <span className="sr-checksum-tag">
                  {checksumMatchesSaved ? "Exact match" : "Live"}
                </span>
              </div>
            </div>

            <div className="sr-scrubber-track-wrap">
              <div className="sr-scrubber-rail">
                <input
                  type="range"
                  className="sr-scrubber"
                  min={minHistTick}
                  max={maxHistTick}
                  step={1}
                  value={Math.min(maxHistTick, Math.max(minHistTick, snap.tick))}
                  aria-label="Scrub rollback tick"
                  onChange={(ev) => handleRewind(Number(ev.target.value))}
                />
              </div>

              <div className="sr-tick-row">
                {visibleHistory.map((h, idx) => {
                  const isCurrent = h.tick === snap.tick;
                  const isPast = h.tick < snap.tick;
                  const isShock = snap.last_shock_tick > 0 && h.tick === snap.last_shock_tick;
                  const showNum =
                    !denseLabels ||
                    idx === 0 ||
                    idx === visibleHistory.length - 1 ||
                    idx % 3 === 0 ||
                    isCurrent ||
                    isShock;
                  return (
                    <button
                      key={h.tick}
                      type="button"
                      className={`sr-tick-btn${isCurrent ? " is-current" : isPast ? " is-past" : ""}${isShock ? " is-shock" : ""}${showNum ? "" : " is-sparse"}`}
                      title={`Rewind to tick ${h.tick} (FNV-1a ${h.hash})`}
                      onClick={() => handleRewind(h.tick)}
                    >
                      <span className="sr-tick-pip" />
                      <span className="sr-tick-num">{h.tick}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </LabCard>
  );
}
