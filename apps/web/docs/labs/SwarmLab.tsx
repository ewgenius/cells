import { useEffect, useReducer, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { AbyssStage } from "../components/AbyssStage.tsx";
import type { AbyssTone, InspectorEntity } from "../components/AbyssStage.tsx";
import {
  ABYSS,
  clearAbyss,
  drawAbyssDepthGrid,
  drawDitherRing,
  drawDitherSpecimen,
  drawScanlines,
} from "../components/ditherFx.ts";
import { useStepLoop } from "../useDocsWasm.ts";
import type { DocsWasm, ScriptDemoSnap, ScriptEntitySnap } from "../wasm.ts";
import "./SwarmLab.css";

interface SwarmLabProps {
  wasm: DocsWasm;
}

type SwarmMode = "stalk" | "orbit" | "scatter" | "corrupt";
type SwarmActionKind = "init" | "mode" | "injected" | "contained" | "lure" | "reset";

interface VesselMotion {
  x: number;
  y: number;
  angle: number;
}

interface PulseRing {
  x: number;
  y: number;
  age: number;
  color: string;
}

interface EditorState {
  mode: SwarmMode;
  draft: string;
  lastApplied: string;
  lastAction: SwarmActionKind;
}

type EditorEvent =
  | { type: "edited"; draft: string }
  | { type: "mode_applied"; mode: SwarmMode; source: string; ok: boolean }
  | { type: "draft_applied"; ok: boolean }
  | { type: "lure_moved" }
  | { type: "reset" };

const CANVAS_W = 420;
const CANVAS_H = 220;
const BEACON_MARGIN = 18;
const PULSE_DURATION = 0.76;
const MAX_PULSES = 18;
const VESSEL_RADIUS = 10;

const SWARM_MODES: Array<{ id: SwarmMode; label: string }> = [
  { id: "stalk", label: "Stalk" },
  { id: "orbit", label: "Orbit" },
  { id: "scatter", label: "Scatter" },
  { id: "corrupt", label: "Corrupt" },
];

const PRESETS: Record<SwarmMode, string> = {
  stalk: `function onTick(ctx) {
    let x = ctx.get("x")
    let y = ctx.get("y")
    let bx = ctx.get("bx")
    let by = ctx.get("by")
    ctx.set("x", x + (bx - x) * ctx.dt * 1.8)
    ctx.set("y", y + (by - y) * ctx.dt * 1.8)
    let hp = ctx.get("hp")
    if (hp < 95) {
        ctx.set("hp", hp + 2)
    } else {
        ctx.set("hp", 35)
        ctx.call("pulse", ctx.self, 1)
    }
}`,
  orbit: `function onTick(ctx) {
    let x = ctx.get("x")
    let y = ctx.get("y")
    let bx = ctx.get("bx")
    let by = ctx.get("by")
    let dx = x - bx
    let dy = y - by
    ctx.set("x", x - dy * ctx.dt * 1.4)
    ctx.set("y", y + dx * ctx.dt * 1.4)
    let hp = ctx.get("hp")
    if (hp < 100) {
        ctx.set("hp", hp + 1)
    } else {
        ctx.set("hp", 40)
        ctx.call("pulse", ctx.self, 1)
    }
}`,
  scatter: `function onTick(ctx) {
    let x = ctx.get("x")
    let y = ctx.get("y")
    let dx = x - ctx.get("bx")
    let dy = y - ctx.get("by")
    ctx.set("x", x + dx * ctx.dt * 0.9 - dy * ctx.dt * 0.8)
    ctx.set("y", y + dy * ctx.dt * 0.9 + dx * ctx.dt * 0.8)
    let hp = ctx.get("hp")
    if (hp > 30) {
        ctx.set("hp", hp - 2)
    } else {
        ctx.set("hp", 95)
        ctx.call("pulse", ctx.self, 2)
    }
}`,
  corrupt: `function onTick(ctx) {
    let x = ctx.get("x"
    // syntax breach: missing closing paren
}`,
};

const BLOOD_SNIPPET = `let sid = engine.register_script("swarm", src)?
engine.attach(mut w, vessel, sid)? // Sparse: ps.ref, ps.vars, ps.fiber
let ok = engine.upsert_script(sid, "swarm", edited_src)
if (!ok) {
    let err = engine.script_last_error(sid) // previous bytecode survives
}
engine.step(mut w, dt, mut actions)`;

const INITIAL_EDITOR: EditorState = {
  mode: "orbit",
  draft: PRESETS.orbit,
  lastApplied: PRESETS.orbit,
  lastAction: "init",
};

function assertNever(x: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(x)}`);
}

function editorReducer(state: EditorState, event: EditorEvent): EditorState {
  switch (event.type) {
    case "edited":
      return { ...state, draft: event.draft };
    case "mode_applied":
      return {
        mode: event.mode,
        draft: event.source,
        lastApplied: event.source,
        lastAction: event.ok ? "mode" : "contained",
      };
    case "draft_applied":
      return {
        ...state,
        lastApplied: state.draft,
        lastAction: event.ok ? "injected" : "contained",
      };
    case "lure_moved":
      return state.lastAction === "contained" ? state : { ...state, lastAction: "lure" };
    case "reset":
      return INITIAL_EDITOR;
    default:
      return assertNever(event);
  }
}

function isSwarmMode(id: string): id is SwarmMode {
  return id === "stalk" || id === "orbit" || id === "scatter" || id === "corrupt";
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerpAngleRad(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

function initialTangentAngle(e: ScriptEntitySnap, bx: number, by: number): number {
  const dx = e.x - bx;
  const dy = e.y - by;
  if (dx * dx + dy * dy < 1) return 0;
  return Math.atan2(dx, -dy);
}

function energyTone(hp: number): AbyssTone {
  if (hp < 50) return "crimson";
  if (hp < 68) return "amber";
  return "phosphor";
}

function energyColor(hp: number): string {
  const tone = energyTone(hp);
  if (tone === "crimson") return ABYSS.crimson;
  if (tone === "amber") return ABYSS.amber;
  return ABYSS.phosphor;
}

function formatVesselLabel(slot: number): string {
  return `VESSEL-${String(slot + 1).padStart(2, "0")}`;
}

function computeStatus(
  hasError: boolean,
  editor: EditorState,
  isDirty: boolean,
  running: boolean,
): { badge: string; tone: AbyssTone; text: string } {
  if (hasError) {
    return {
      badge: "CONTAINED",
      tone: "amber",
      text: "CORRUPTION CONTAINED: previous bytecode still running.",
    };
  }
  if (isDirty) {
    return {
      badge: "UNCOMMITTED",
      tone: "amber",
      text: "Editor diverges from active bytecode. Click Inject Script to hot-reload live.",
    };
  }
  if (!running) {
    return {
      badge: "HOLD",
      tone: "dim",
      text: "Tank stepping paused. You can drag the lure or inject new bytecode.",
    };
  }
  if (editor.lastAction === "injected") {
    return {
      badge: "INJECTED",
      tone: "phosphor",
      text: "Bytecode hot-reloaded across all 6 specimens with zero downtime.",
    };
  }
  if (editor.lastAction === "mode") {
    const modeText: Record<SwarmMode, string> = {
      stalk: "Stalk script live: specimens converge on the Signal Lure.",
      orbit: "Orbit script live: specimens circle the Signal Lure continuously.",
      scatter: "Scatter script live: specimens spiral outward from the Signal Lure.",
      corrupt: "CORRUPTION CONTAINED: previous bytecode still running.",
    };
    return {
      badge: "LIVE VM",
      tone: "phosphor",
      text: modeText[editor.mode],
    };
  }
  return {
    badge: "LIVE VM",
    tone: "phosphor",
    text: "6 specimens execute deterministic PlasmaScript stored in Sparse components.",
  };
}

function computeCodeMeta(
  hasError: boolean,
  lastAction: SwarmActionKind,
): { highlightLine: number; note: string } {
  if (hasError) {
    return {
      highlightLine: 5,
      note: "Failed compilation leaves the active bytecode untouched and surfaces the diagnostic via script_last_error.",
    };
  }
  if (lastAction === "injected" || lastAction === "mode") {
    return {
      highlightLine: 3,
      note: "upsert_script compiles the new source and swaps bytecode atomically behind the same script ID.",
    };
  }
  if (lastAction === "reset") {
    return {
      highlightLine: 2,
      note: "VM state lives in Sparse components (ps.ref, ps.vars, ps.fiber) so resets restore every specimen cleanly.",
    };
  }
  return {
    highlightLine: 7,
    note: "Each tick steps deterministic bytecode per attached specimen and collects emitted host pulse actions.",
  };
}

function toViewBoxPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: CANVAS_W * 0.5, y: CANVAS_H * 0.5 };
  }
  const x = ((clientX - rect.left) / rect.width) * CANVAS_W;
  const y = ((clientY - rect.top) / rect.height) * CANVAS_H;
  return {
    x: clamp(x, BEACON_MARGIN, CANVAS_W - BEACON_MARGIN),
    y: clamp(y, BEACON_MARGIN, CANVAS_H - BEACON_MARGIN),
  };
}

function renderTank(
  ctx: CanvasRenderingContext2D,
  snap: ScriptDemoSnap,
  motionMap: Map<number, VesselMotion>,
  pulses: PulseRing[],
  selectedIndex: number | null,
  isContained: boolean,
): void {
  clearAbyss(ctx, CANVAS_W, CANVAS_H);
  drawAbyssDepthGrid(ctx, CANVAS_W, CANVAS_H, 42, 44);

  // Subtle tether lines from each vessel to the Signal Lure
  ctx.save();
  ctx.lineWidth = 0.85;
  ctx.setLineDash([2, 4]);
  for (let i = 0; i < snap.entities.length; i += 1) {
    const e = snap.entities[i];
    const isSelected = e.index === selectedIndex;
    if (isSelected) {
      ctx.strokeStyle = isContained
        ? "rgba(245, 184, 65, 0.52)"
        : "rgba(62, 230, 197, 0.48)";
    } else {
      ctx.strokeStyle = isContained
        ? "rgba(245, 184, 65, 0.2)"
        : "rgba(34, 84, 120, 0.42)";
    }
    ctx.beginPath();
    ctx.moveTo(e.x, e.y);
    ctx.lineTo(snap.beacon_x, snap.beacon_y);
    ctx.stroke();
  }
  ctx.restore();

  // Faint ambient lure sonar halo
  const lurePulse = 14 + Math.sin(snap.tick * 0.14) * 3;
  drawDitherRing(
    ctx,
    snap.beacon_x,
    snap.beacon_y,
    lurePulse,
    4,
    isContained ? ABYSS.amber : ABYSS.phosphorDim,
    isContained ? 0.55 : 0.48,
  );

  // Expanding pulse rings emitted by vessels when snap.pulses triggers
  for (let i = 0; i < pulses.length; i += 1) {
    const ring = pulses[i];
    const progress = clamp(ring.age / PULSE_DURATION, 0, 1);
    const radius = 6 + progress * 34;
    const thickness = Math.max(2, 7 * (1 - progress * 0.55));
    const alpha = Math.max(0, (1 - progress) * 0.88);
    drawDitherRing(ctx, ring.x, ring.y, radius, thickness, ring.color, alpha);
  }

  // Oriented Bayer-dithered bio-mechanical specimens
  for (let i = 0; i < snap.entities.length; i += 1) {
    const e = snap.entities[i];
    const motion = motionMap.get(e.index);
    const angle = motion ? motion.angle : initialTangentAngle(e, snap.beacon_x, snap.beacon_y);
    const color = energyColor(e.hp);
    const radius = e.index === selectedIndex ? VESSEL_RADIUS + 1.5 : VESSEL_RADIUS;

    // Subtle trailing phosphor wake behind the tail
    const wakeX = e.x - Math.cos(angle) * 14;
    const wakeY = e.y - Math.sin(angle) * 14;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.28;
    ctx.fillRect(Math.round(wakeX) - 1, Math.round(wakeY) - 1, 2, 2);
    ctx.globalAlpha = 1;

    drawDitherSpecimen(ctx, e.x, e.y, radius, angle, color, 2);
  }

  drawScanlines(ctx, CANVAS_W, CANVAS_H, 0.08);
}

function advanceMotionAndPulses(
  snap: ScriptDemoSnap,
  dt: number,
  motionMap: Map<number, VesselMotion>,
  pulses: PulseRing[],
): void {
  const pulseSet = new Set(snap.pulses);
  const alive = new Set<number>();

  for (let i = 0; i < snap.entities.length; i += 1) {
    const e = snap.entities[i];
    alive.add(e.index);
    const prev = motionMap.get(e.index);
    if (!prev) {
      motionMap.set(e.index, {
        x: e.x,
        y: e.y,
        angle: initialTangentAngle(e, snap.beacon_x, snap.beacon_y),
      });
    } else {
      const dx = e.x - prev.x;
      const dy = e.y - prev.y;
      const distSq = dx * dx + dy * dy;
      const nextAngle = distSq > 0.0025 ? lerpAngleRad(prev.angle, Math.atan2(dy, dx), 0.28) : prev.angle;
      prev.x = e.x;
      prev.y = e.y;
      prev.angle = nextAngle;
    }

    if (pulseSet.has(e.index)) {
      pulses.push({
        x: e.x,
        y: e.y,
        age: 0,
        color: energyColor(e.hp),
      });
    }
  }

  for (const idx of motionMap.keys()) {
    if (!alive.has(idx)) motionMap.delete(idx);
  }

  let writeIdx = 0;
  for (let i = 0; i < pulses.length; i += 1) {
    const nextAge = pulses[i].age + dt;
    if (nextAge < PULSE_DURATION) {
      pulses[i].age = nextAge;
      pulses[writeIdx] = pulses[i];
      writeIdx += 1;
    }
  }
  pulses.length = writeIdx;

  if (pulses.length > MAX_PULSES) {
    pulses.splice(0, pulses.length - MAX_PULSES);
  }
}

export function SwarmLab({ wasm }: SwarmLabProps) {
  const [snap, setSnap] = useState<ScriptDemoSnap>(() => wasm.psSnap());
  const [running, setRunning] = useState(true);
  const [draggingLure, setDraggingLure] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [editor, dispatch] = useReducer(editorReducer, INITIAL_EDITOR);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const motionRef = useRef<Map<number, VesselMotion>>(new Map());
  const pulsesRef = useRef<PulseRing[]>([]);

  const hasError = snap.error.trim().length > 0;
  const isContained = hasError || editor.lastAction === "contained";
  const isDirty = editor.draft !== editor.lastApplied;

  const selectedSlot = (() => {
    if (snap.entities.length === 0) return -1;
    if (selectedIndex === null) return 0;
    const found = snap.entities.findIndex((e) => e.index === selectedIndex);
    return found >= 0 ? found : 0;
  })();
  const selectedEntity = selectedSlot >= 0 ? snap.entities[selectedSlot] : null;
  const effectiveSelectedIndex = selectedEntity?.index ?? null;

  useStepLoop(running, (dt) => {
    const next = wasm.psStep(dt);
    advanceMotionAndPulses(next, dt, motionRef.current, pulsesRef.current);
    setSnap(next);
  });

  // Synchronize viewport frame with imperative Canvas2D drawing context.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    renderTank(ctx, snap, motionRef.current, pulsesRef.current, effectiveSelectedIndex, isContained);
  }, [snap, effectiveSelectedIndex, isContained]);

  const handleModeChange = (modeId: string) => {
    if (!isSwarmMode(modeId)) return;
    const source = PRESETS[modeId];
    const result = wasm.psUpsert(source);
    dispatch({ type: "mode_applied", mode: modeId, source, ok: result.ok });
    setSnap(result.snap);
  };

  const handleInject = () => {
    const result = wasm.psUpsert(editor.draft);
    dispatch({ type: "draft_applied", ok: result.ok });
    setSnap(result.snap);
  };

  const handleReset = () => {
    motionRef.current.clear();
    pulsesRef.current.length = 0;
    const next = wasm.psReset();
    dispatch({ type: "reset" });
    setSnap(next);
    setSelectedIndex(next.entities[0]?.index ?? null);
  };

  const handleLurePointerDown = (e: ReactPointerEvent<SVGGElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingLure(true);
    const svg = svgRef.current;
    if (!svg) return;
    const pt = toViewBoxPoint(svg, e.clientX, e.clientY);
    const next = wasm.psBeacon(pt.x, pt.y);
    dispatch({ type: "lure_moved" });
    setSnap(next);
  };

  const handleLurePointerMove = (e: ReactPointerEvent<SVGGElement>) => {
    if (!draggingLure) return;
    e.stopPropagation();
    const svg = svgRef.current;
    if (!svg) return;
    const pt = toViewBoxPoint(svg, e.clientX, e.clientY);
    const next = wasm.psBeacon(pt.x, pt.y);
    setSnap(next);
  };

  const handleLurePointerEnd = (e: ReactPointerEvent<SVGGElement>) => {
    if (!draggingLure) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDraggingLure(false);
  };

  const handleLureKeyDown = (e: ReactKeyboardEvent<SVGGElement>) => {
    const step = 12;
    let dx = 0;
    let dy = 0;
    if (e.key === "ArrowLeft") dx = -step;
    else if (e.key === "ArrowRight") dx = step;
    else if (e.key === "ArrowUp") dy = -step;
    else if (e.key === "ArrowDown") dy = step;
    else return;
    e.preventDefault();
    const bx = clamp(snap.beacon_x + dx, BEACON_MARGIN, CANVAS_W - BEACON_MARGIN);
    const by = clamp(snap.beacon_y + dy, BEACON_MARGIN, CANVAS_H - BEACON_MARGIN);
    const next = wasm.psBeacon(bx, by);
    dispatch({ type: "lure_moved" });
    setSnap(next);
  };

  const inspector: InspectorEntity | null = selectedEntity
    ? {
        label: formatVesselLabel(selectedSlot),
        index: selectedEntity.index,
        gen: selectedEntity.gen,
        hex: selectedEntity.hex,
        archetype: "[pos + hp + lure]",
        tableFields: [
          {
            label: "pos",
            value: `${selectedEntity.x.toFixed(1)}, ${selectedEntity.y.toFixed(1)}`,
          },
          {
            label: "energy (hp)",
            value: `${Math.round(selectedEntity.hp)}`,
            tone: energyTone(selectedEntity.hp),
          },
          {
            label: "vm_steps",
            value: snap.steps.toLocaleString(),
            tone: "amber",
          },
        ],
        sparseTags: ["ps.ref", "ps.vars", "ps.fiber"],
      }
    : null;

  const status = computeStatus(isContained, editor, isDirty, running);
  const codeMeta = computeCodeMeta(isContained, editor.lastAction);

  const lureLabelY = snap.beacon_y > CANVAS_H - 36 ? snap.beacon_y - 20 : snap.beacon_y + 24;
  const lureLabelX = clamp(snap.beacon_x, 34, CANVAS_W - 34);

  const controls = (
    <div className="swm-controls">
      <div className="swm-controls-head">
        <span className="swm-controls-title">onTick(ctx) SOURCE</span>
        {isContained ? (
          <span className="abyss-chip is-amber">CONTAINED</span>
        ) : isDirty ? (
          <span className="abyss-chip is-amber">MODIFIED</span>
        ) : (
          <span className="abyss-chip is-phosphor">LIVE</span>
        )}
      </div>

      <textarea
        className={`swm-editor${isDirty ? " is-dirty" : ""}`}
        aria-label="PlasmaScript onTick source editor"
        spellCheck={false}
        value={editor.draft}
        onChange={(e) => dispatch({ type: "edited", draft: e.target.value })}
      />

      {hasError && (
        <div className="swm-diag" role="alert">
          {snap.error.trim()}
        </div>
      )}

      <div className="swm-actions">
        <button
          type="button"
          className={`abyss-btn is-phosphor swm-inject-btn${isDirty ? " is-pulse" : ""}`}
          onClick={handleInject}
        >
          Inject Script
        </button>
        <span className="swm-meta">calls {snap.invocations.toLocaleString()}</span>
      </div>
    </div>
  );

  return (
    <AbyssStage
      codeTag="VM CHAMBER 04"
      title="Possessed Swarm"
      brief="PlasmaScript VMs live inside Sparse ECS components. Drag the Signal Lure, click any vessel, or hot-reload onTick(ctx) without stopping the tank."
      modes={SWARM_MODES}
      activeMode={editor.mode}
      onModeChange={handleModeChange}
      running={running}
      onToggleRun={() => setRunning((r) => !r)}
      onReset={handleReset}
      status={status}
      tick={snap.tick}
      inspector={inspector}
      controls={controls}
      code={BLOOD_SNIPPET}
      codeLang="blood"
      codeHighlightLine={codeMeta.highlightLine}
      codeNote={codeMeta.note}
    >
      <canvas
        ref={canvasRef}
        className="swm-canvas"
        width={CANVAS_W}
        height={CANVAS_H}
      />

      <svg
        ref={svgRef}
        className={`swm-overlay${draggingLure ? " is-dragging" : ""}`}
        viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
        role="img"
        aria-label="Bio-containment tank with 6 scripted specimens and a draggable signal lure"
      >
        {/* Top-right compact VM telemetry readout */}
        <g transform={`translate(${CANVAS_W - 114}, 8)`}>
          <rect className="swm-hud-bg" x="0" y="0" width="106" height="16" rx="2" />
          <text className="swm-hud-text" x="6" y="10.5">
            {isContained ? "ERR: CONTAINED" : `STEPS ${snap.steps.toLocaleString()}`}
          </text>
        </g>

        {/* Interactive specimen hitboxes and locked target reticle */}
        {snap.entities.map((e, i) => {
          const isSelected = e.index === effectiveSelectedIndex;
          const tone = energyTone(e.hp);
          const label = formatVesselLabel(i);
          const calloutY = e.y < 28 ? e.y + 22 : e.y - 18;
          const calloutX = clamp(e.x, 30, CANVAS_W - 30);

          return (
            <g
              key={e.raw}
              className="swm-vessel-hit"
              role="button"
              tabIndex={0}
              aria-label={`Inspect ${label}`}
              aria-pressed={isSelected}
              onClick={() => setSelectedIndex(e.index)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  setSelectedIndex(e.index);
                }
              }}
            >
              <circle cx={e.x} cy={e.y} r="18" fill="transparent" />
              <circle className="swm-hover-ring" cx={e.x} cy={e.y} r="14" />

              {isSelected ? (
                <g pointerEvents="none">
                  <path
                    className={`swm-reticle-bracket is-${tone}`}
                    d={`M ${e.x - 14} ${e.y - 8} L ${e.x - 14} ${e.y - 14} L ${e.x - 8} ${e.y - 14}
                        M ${e.x + 8} ${e.y - 14} L ${e.x + 14} ${e.y - 14} L ${e.x + 14} ${e.y - 8}
                        M ${e.x - 14} ${e.y + 8} L ${e.x - 14} ${e.y + 14} L ${e.x - 8} ${e.y + 14}
                        M ${e.x + 8} ${e.y + 14} L ${e.x + 14} ${e.y + 14} L ${e.x + 14} ${e.y + 8}`}
                  />
                  <rect
                    className="swm-reticle-label-bg"
                    x={calloutX - 24}
                    y={calloutY - 8}
                    width="48"
                    height="12"
                    rx="2"
                  />
                  <text
                    className="swm-reticle-label"
                    x={calloutX}
                    y={calloutY + 0.5}
                    textAnchor="middle"
                  >
                    {label}
                  </text>
                </g>
              ) : (
                <text
                  className="swm-vessel-idx"
                  x={e.x + 11}
                  y={e.y - 8}
                >
                  {String(i + 1).padStart(2, "0")}
                </text>
              )}
            </g>
          );
        })}

        {/* Draggable Signal Lure */}
        <g
          className={`swm-lure${draggingLure ? " is-dragging" : ""}${isContained ? " is-contained" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label="Signal Lure position"
          aria-valuemin={0}
          aria-valuemax={CANVAS_W}
          aria-valuenow={Math.round(snap.beacon_x)}
          onPointerDown={handleLurePointerDown}
          onPointerMove={handleLurePointerMove}
          onPointerUp={handleLurePointerEnd}
          onPointerCancel={handleLurePointerEnd}
          onKeyDown={handleLureKeyDown}
        >
          <circle cx={snap.beacon_x} cy={snap.beacon_y} r="22" fill="transparent" />
          <circle className="swm-lure-halo" cx={snap.beacon_x} cy={snap.beacon_y} r="13" />
          <circle className="swm-lure-ring" cx={snap.beacon_x} cy={snap.beacon_y} r="7.5" />
          <line
            className="swm-lure-tick"
            x1={snap.beacon_x - 11.5}
            y1={snap.beacon_y}
            x2={snap.beacon_x - 4.5}
            y2={snap.beacon_y}
          />
          <line
            className="swm-lure-tick"
            x1={snap.beacon_x + 4.5}
            y1={snap.beacon_y}
            x2={snap.beacon_x + 11.5}
            y2={snap.beacon_y}
          />
          <line
            className="swm-lure-tick"
            x1={snap.beacon_x}
            y1={snap.beacon_y - 11.5}
            x2={snap.beacon_x}
            y2={snap.beacon_y - 4.5}
          />
          <line
            className="swm-lure-tick"
            x1={snap.beacon_x}
            y1={snap.beacon_y + 4.5}
            x2={snap.beacon_x}
            y2={snap.beacon_y + 11.5}
          />
          <circle className="swm-lure-core" cx={snap.beacon_x} cy={snap.beacon_y} r="2.2" />

          <rect
            className="swm-lure-label-bg"
            x={lureLabelX - 24}
            y={lureLabelY - 8}
            width="48"
            height="11.5"
            rx="2"
          />
          <text
            className="swm-lure-label"
            x={lureLabelX}
            y={lureLabelY}
            textAnchor="middle"
          >
            Drag lure
          </text>
        </g>
      </svg>
    </AbyssStage>
  );
}
