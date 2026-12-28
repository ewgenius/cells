import { useEffect, useReducer, useRef } from "react";
import type { MouseEvent } from "react";
import { AbyssStage } from "../components/AbyssStage.tsx";
import type { AbyssTone, InspectorEntity, InspectorField } from "../components/AbyssStage.tsx";
import {
  ABYSS,
  clearAbyss,
  drawAbyssDepthGrid,
  drawDitherBlob,
  drawDitherRing,
} from "../components/ditherFx.ts";
import { useStepLoop } from "../useDocsWasm.ts";
import type { DocsWasm, SonarDemoSnap, SonarEntitySnap } from "../wasm.ts";
import "./SonarLab.css";

const VIEW_W = 440;
const VIEW_H = 280;
const CENTER_X = 220;
const CENTER_Y = 140;
const RANGE_RADII = [52, 104, 156, 208] as const;

type SonarMode = "all" | "pinged";

interface SonarState {
  mode: SonarMode;
  running: boolean;
  snap: SonarDemoSnap;
  selectedRaw: string | null;
}

type SonarEvent =
  | { type: "stepped"; snap: SonarDemoSnap }
  | { type: "pinged"; snap: SonarDemoSnap }
  | { type: "reset"; snap: SonarDemoSnap }
  | { type: "modeChanged"; mode: SonarMode; snap: SonarDemoSnap }
  | { type: "toggledRun" }
  | { type: "selected"; raw: string };

const assertNever = (x: never): never => {
  throw new Error(`Unhandled SonarLab event: ${JSON.stringify(x)}`);
};

function resolveSelected(snap: SonarDemoSnap, current: string | null): string | null {
  if (current !== null && snap.entities.some((e) => e.raw === current)) {
    return current;
  }
  return snap.entities[0]?.raw ?? null;
}

function sonarReducer(state: SonarState, event: SonarEvent): SonarState {
  switch (event.type) {
    case "stepped":
      return {
        ...state,
        snap: event.snap,
        selectedRaw: resolveSelected(event.snap, state.selectedRaw),
      };
    case "pinged":
      return {
        ...state,
        snap: event.snap,
        selectedRaw: resolveSelected(event.snap, state.selectedRaw),
      };
    case "reset":
      return {
        ...state,
        snap: event.snap,
        selectedRaw: event.snap.entities[0]?.raw ?? null,
      };
    case "modeChanged":
      return {
        ...state,
        mode: event.mode,
        snap: event.snap,
        selectedRaw: resolveSelected(event.snap, state.selectedRaw),
      };
    case "toggledRun":
      return { ...state, running: !state.running };
    case "selected":
      return { ...state, selectedRaw: event.raw };
    default:
      return assertNever(event);
  }
}

function createInitialState(wasm: DocsWasm): SonarState {
  const snap = wasm.sonarSnap(false);
  return {
    mode: "all",
    running: true,
    snap,
    selectedRaw: snap.entities[0]?.raw ?? null,
  };
}

function depthTone(depth: number): AbyssTone {
  if (depth >= 4200) return "crimson";
  if (depth >= 3400) return "amber";
  return "phosphor";
}

function depthColor(depth: number): string {
  if (depth >= 4200) return ABYSS.crimson;
  if (depth >= 3400) return ABYSS.amber;
  return ABYSS.phosphor;
}

function blobRadii(entity: SonarEntitySnap, isSelected: boolean): { rx: number; ry: number } {
  const scale = isSelected ? 1.18 : 1;
  const base = entity.depth >= 4200 ? 15 : entity.depth >= 3400 ? 13 : 11;
  return {
    rx: base * scale,
    ry: base * 0.82 * scale,
  };
}

function buildInspectorEntity(entity: SonarEntitySnap | null): InspectorEntity | null {
  if (entity === null) return null;
  const tone = entity.pinged ? depthTone(entity.depth) : "dim";
  const fields: InspectorField[] = [
    {
      label: "depth",
      value: `-${Math.round(entity.depth)}m`,
      tone,
    },
    {
      label: "pos",
      value: `(${entity.x.toFixed(1)}, ${entity.y.toFixed(1)})`,
    },
    {
      label: "vel",
      value: `(${entity.vx.toFixed(1)}, ${entity.vy.toFixed(1)})`,
    },
  ];
  const arch = entity.arch_label.trim().length > 0
    ? entity.arch_label
    : "[pos + vel + depth + anomaly]";
  return {
    label: entity.label,
    index: entity.index,
    gen: entity.gen,
    hex: entity.hex,
    archetype: arch,
    tableFields: fields,
    sparseTags: entity.pinged ? ["pinged"] : [],
  };
}

function renderSonarScope(
  ctx: CanvasRenderingContext2D,
  snap: SonarDemoSnap,
  selectedRaw: string | null,
  pingedOnly: boolean,
): void {
  clearAbyss(ctx, VIEW_W, VIEW_H);
  drawAbyssDepthGrid(ctx, VIEW_W, VIEW_H, 44, 40, "rgba(34, 84, 120, 0.28)");

  // Subtle concentric sonar range rings and cardinal axes
  ctx.save();
  ctx.strokeStyle = "rgba(62, 230, 197, 0.11)";
  ctx.lineWidth = 1;
  for (const r of RANGE_RADII) {
    ctx.beginPath();
    ctx.arc(CENTER_X, CENTER_Y, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(34, 84, 120, 0.34)";
  ctx.beginPath();
  ctx.moveTo(CENTER_X, 8);
  ctx.lineTo(CENTER_X, VIEW_H - 8);
  ctx.moveTo(12, CENTER_Y);
  ctx.lineTo(VIEW_W - 12, CENTER_Y);
  ctx.stroke();

  // Outer bearing ticks on the 156px ring
  ctx.strokeStyle = "rgba(62, 230, 197, 0.2)";
  for (let i = 0; i < 24; i += 1) {
    const a = (i / 24) * Math.PI * 2;
    const inner = i % 6 === 0 ? 148 : 152;
    ctx.beginPath();
    ctx.moveTo(CENTER_X + Math.cos(a) * inner, CENTER_Y + Math.sin(a) * inner);
    ctx.lineTo(CENTER_X + Math.cos(a) * 156, CENTER_Y + Math.sin(a) * 156);
    ctx.stroke();
  }

  // Rotating faint phosphor sweep wedge + leading beam
  const sweepAngle = (snap.tick * 0.048) % (Math.PI * 2);
  const sweepRadius = 216;
  const trailSteps = 6;
  for (let i = 0; i < trailSteps; i += 1) {
    const a0 = sweepAngle - (i + 1) * 0.055;
    const a1 = sweepAngle - i * 0.055;
    const fade = (trailSteps - i) / trailSteps;
    ctx.fillStyle = `rgba(62, 230, 197, ${(0.048 * fade).toFixed(4)})`;
    ctx.beginPath();
    ctx.moveTo(CENTER_X, CENTER_Y);
    ctx.arc(CENTER_X, CENTER_Y, sweepRadius, a0, a1);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = "rgba(62, 230, 197, 0.32)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(CENTER_X, CENTER_Y);
  ctx.lineTo(
    CENTER_X + Math.cos(sweepAngle) * sweepRadius,
    CENTER_Y + Math.sin(sweepAngle) * sweepRadius,
  );
  ctx.stroke();
  ctx.restore();

  // Active expanding sonar echo wave
  if (snap.ping_active && snap.ping_r > 1) {
    const fade = Math.max(0.14, 1 - snap.ping_r / 340);
    drawDitherRing(ctx, snap.ping_x, snap.ping_y, snap.ping_r, 14, ABYSS.phosphor, fade * 0.9);
    if (snap.ping_r > 26) {
      drawDitherRing(
        ctx,
        snap.ping_x,
        snap.ping_y,
        snap.ping_r - 22,
        6,
        ABYSS.phosphorDim,
        fade * 0.55,
      );
    }
  }

  // Contacts: faint submerged blips when unpinged, dithered organic silhouettes when pinged
  for (const entity of snap.entities) {
    if (pingedOnly && !entity.matched) continue;
    const isSelected = entity.raw === selectedRaw;
    if (entity.pinged) {
      const { rx, ry } = blobRadii(entity, isSelected);
      const color = depthColor(entity.depth);
      const seed = entity.index * 13 + entity.gen * 3 + 5;
      drawDitherBlob(ctx, entity.x, entity.y, rx, ry, color, isSelected ? 1 : 0.88, seed, 2);
    } else {
      const blipAlpha = isSelected ? 0.72 : 0.42;
      drawDitherBlob(ctx, entity.x, entity.y, isSelected ? 6 : 4, isSelected ? 5 : 4, ABYSS.deep, blipAlpha, entity.index + 2, 2);
      ctx.fillStyle = isSelected ? "rgba(90, 178, 232, 0.75)" : "rgba(34, 84, 120, 0.85)";
      ctx.fillRect(Math.round(entity.x) - 1, Math.round(entity.y) - 1, 2, 2);
    }
  }
}

function reticlePath(cx: number, cy: number, r: number, arm: number): string {
  const x0 = cx - r;
  const x1 = cx + r;
  const y0 = cy - r;
  const y1 = cy + r;
  return [
    `M ${x0} ${y0 + arm} L ${x0} ${y0} L ${x0 + arm} ${y0}`,
    `M ${x1 - arm} ${y0} L ${x1} ${y0} L ${x1} ${y0 + arm}`,
    `M ${x0} ${y1 - arm} L ${x0} ${y1} L ${x0 + arm} ${y1}`,
    `M ${x1 - arm} ${y1} L ${x1} ${y1} L ${x1} ${y1 - arm}`,
  ].join(" ");
}

function svgCoords(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: CENTER_X, y: CENTER_Y };
  }
  const x = Math.max(0, Math.min(VIEW_W, ((clientX - rect.left) / rect.width) * VIEW_W));
  const y = Math.max(0, Math.min(VIEW_H, ((clientY - rect.top) / rect.height) * VIEW_H));
  return { x, y };
}

const SONAR_CODE = `let obs = w.observe(ObserverSpec {
    kind: HookKind.OnAdd,
    component: .Some(c_pinged),
})?

let hits = w.flush_observers(|mut w, trig, mut cb| {
    events.push(move PingEvent { entity: trig.event.entity })
    .None
})?
EventQueue.swap(mut events)`;

export function SonarLab({ wasm }: { wasm: DocsWasm }) {
  const [state, dispatch] = useReducer(sonarReducer, wasm, createInitialState);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const pingedOnly = state.mode === "pinged";

  useStepLoop(state.running, (dt) => {
    const snap = wasm.sonarStep(dt, pingedOnly);
    dispatch({ type: "stepped", snap });
  });

  // Synchronize canvas bitmap with external Canvas2D rendering context.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    renderSonarScope(ctx, state.snap, state.selectedRaw, pingedOnly);
  }, [state.snap, state.selectedRaw, pingedOnly]);

  const selectedEntity = state.snap.entities.find((e) => e.raw === state.selectedRaw) ?? null;
  const inspector = buildInspectorEntity(selectedEntity);

  const visibleEntities = pingedOnly
    ? state.snap.entities.filter((e) => e.matched)
    : state.snap.entities;

  const pingCount = state.snap.ping_count;
  const statusTone: AbyssTone = state.snap.ping_active
    ? "phosphor"
    : state.snap.matched_count > 0
      ? "phosphor"
      : "amber";

  const statusBadge = state.snap.ping_active
    ? "ECHO SWEEP"
    : pingedOnly
      ? "FILTERED"
      : "STANDBY";

  const statusText = state.snap.last_event.trim().length > 0
    ? state.snap.last_event
    : pingedOnly
      ? `Query matched ${state.snap.matched_count} pinged contact${state.snap.matched_count === 1 ? "" : "s"}.`
      : `${state.snap.entities.length} trench contacts tracked (${state.snap.matched_count} pinged).`;

  const handleReset = () => {
    const snap = wasm.sonarReset(pingedOnly);
    dispatch({ type: "reset", snap });
  };

  const handleModeChange = (id: string) => {
    const nextMode: SonarMode = id === "pinged" ? "pinged" : "all";
    const snap = wasm.sonarSnap(nextMode === "pinged");
    dispatch({ type: "modeChanged", mode: nextMode, snap });
  };

  const handleCenterPing = () => {
    const snap = wasm.sonarPing(CENTER_X, CENTER_Y, pingedOnly);
    dispatch({ type: "pinged", snap });
  };

  const handleWaterClick = (event: MouseEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const { x, y } = svgCoords(svg, event.clientX, event.clientY);
    const snap = wasm.sonarPing(x, y, pingedOnly);
    dispatch({ type: "pinged", snap });
  };

  return (
    <AbyssStage
      codeTag="SONAR -3800M"
      title="Abyssal Sonar"
      brief="Each echo pulse clears old sparse pinged tags so the fresh wave triggers real OnAdd observers and double-buffered EventQueue swaps."
      modes={[
        { id: "all", label: "All Contacts" },
        { id: "pinged", label: "Pinged Only" },
      ]}
      activeMode={state.mode}
      onModeChange={handleModeChange}
      running={state.running}
      onToggleRun={() => dispatch({ type: "toggledRun" })}
      onReset={handleReset}
      status={{ badge: statusBadge, tone: statusTone, text: statusText }}
      tick={state.snap.tick}
      inspector={inspector}
      controls={
        <div className="snr-controls">
          <button
            type="button"
            className="abyss-btn is-phosphor snr-ping-btn"
            onClick={handleCenterPing}
          >
            Emit Center Ping
          </button>

          <div className="snr-metrics" aria-label="Sonar observer telemetry">
            <div className="snr-metric">
              <span className="snr-metric-k">Pings</span>
              <span className="snr-metric-v">{pingCount}</span>
            </div>
            <div className="snr-metric">
              <span className="snr-metric-k">Observer Hits</span>
              <span className="snr-metric-v is-phosphor">{state.snap.observer_hits}</span>
            </div>
            <div className="snr-metric">
              <span className="snr-metric-k">EventQueue</span>
              <span className="snr-metric-v is-amber">{state.snap.queue_len}</span>
            </div>
          </div>
        </div>
      }
      code={SONAR_CODE}
      codeLang="blood"
      codeHighlightLine={6}
      codeNote="flush_observers drains HookKind.OnAdd triggers wave-by-wave while EventQueue.swap flips the double buffer without reallocating."
    >
      <div className="snr-stage">
        <canvas
          ref={canvasRef}
          className="snr-canvas"
          width={VIEW_W}
          height={VIEW_H}
          aria-label="Abyssal sonar viewport showing expanding echo wave and trench contacts"
        />

        <svg
          ref={svgRef}
          className="snr-overlay"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          role="img"
          aria-label="Interactive sonar overlay: click open water to ping or click a contact to inspect"
        >
          <rect
            className="snr-water-hit"
            x={0}
            y={0}
            width={VIEW_W}
            height={VIEW_H}
            onClick={handleWaterClick}
          />

          {/* Subtle cardinal bearings and range legend */}
          <text className="snr-scope-label" x={CENTER_X} y={16} textAnchor="middle">000</text>
          <text className="snr-scope-label" x={VIEW_W - 18} y={CENTER_Y - 5} textAnchor="end">090</text>
          <text className="snr-scope-label" x={CENTER_X} y={VIEW_H - 9} textAnchor="middle">180</text>
          <text className="snr-scope-label" x={16} y={CENTER_Y - 5} textAnchor="start">270</text>
          <text className="snr-range-label" x={CENTER_X + 54} y={CENTER_Y - 4}>100m</text>
          <text className="snr-range-label" x={CENTER_X + 106} y={CENTER_Y - 4}>200m</text>

          {state.snap.ping_active && (
            <g className="snr-ping-origin">
              <circle cx={state.snap.ping_x} cy={state.snap.ping_y} r={3} />
              <line
                x1={state.snap.ping_x - 8}
                y1={state.snap.ping_y}
                x2={state.snap.ping_x + 8}
                y2={state.snap.ping_y}
              />
              <line
                x1={state.snap.ping_x}
                y1={state.snap.ping_y - 8}
                x2={state.snap.ping_x}
                y2={state.snap.ping_y + 8}
              />
            </g>
          )}

          {visibleEntities.map((entity) => {
            const isSelected = entity.raw === state.selectedRaw;
            const tone = entity.pinged ? depthTone(entity.depth) : "dim";
            const { rx } = blobRadii(entity, isSelected);
            const bracketR = entity.pinged ? Math.max(17, rx + 6) : 13;
            const labelY = entity.y + bracketR + 10;
            const clampedLabelY = labelY > VIEW_H - 8 ? entity.y - bracketR - 4 : labelY;

            return (
              <g
                key={entity.raw}
                className={`snr-contact is-${tone}${isSelected ? " is-selected" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`Inspect ${entity.label}, depth ${Math.round(entity.depth)} meters${entity.pinged ? ", pinged" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  dispatch({ type: "selected", raw: entity.raw });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    event.stopPropagation();
                    dispatch({ type: "selected", raw: entity.raw });
                  }
                }}
              >
                <circle className="snr-contact-hit" cx={entity.x} cy={entity.y} r={20} />

                {isSelected && (
                  <path
                    className="snr-reticle"
                    d={reticlePath(entity.x, entity.y, bracketR, 6)}
                  />
                )}

                {(isSelected || entity.pinged) && (
                  <text
                    className="snr-contact-tag"
                    x={entity.x}
                    y={clampedLabelY}
                    textAnchor="middle"
                  >
                    {isSelected
                      ? `${entity.label} -${Math.round(entity.depth)}m`
                      : entity.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        <div className="abyss-viewport-cue snr-cue">
          Click water to ping · Click contact to inspect
        </div>
      </div>
    </AbyssStage>
  );
}
