import { useReducer, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardMode, LabCardOutcome } from "../components/LabCard.tsx";
import type { DocsWasm, ScriptDemoSnap, ScriptEntitySnap } from "../wasm.ts";
import "./PlasmaScriptLab.css";

interface PlasmaScriptLabProps {
  wasm: DocsWasm;
}

type ScriptPreset = "orbit" | "seek" | "repel" | "broken";
type LabActionKind = "init" | "preset" | "applied" | "failed" | "drag" | "reset";

interface KoiMotion {
  x: number;
  y: number;
  angle: number;
  phase: number;
}

interface SplashRing {
  id: number;
  x: number;
  y: number;
  age: number;
}

interface KoiPalette {
  body: string;
  mark: string;
  mark2: string;
  fin: string;
  tail: string;
}

interface EditorState {
  mode: ScriptPreset;
  draft: string;
  lastApplied: string;
  lastAction: LabActionKind;
}

type EditorEvent =
  | { type: "edited"; draft: string }
  | { type: "preset_applied"; mode: ScriptPreset; source: string; ok: boolean }
  | { type: "draft_applied"; ok: boolean }
  | { type: "beacon_dragged" }
  | { type: "reset" };

const FIELD_W = 420;
const FIELD_H = 220;
const SPLASH_DURATION = 0.78;
const MAX_SPLASHES = 18;

const PRESET_MODES: LabCardMode[] = [
  { id: "orbit", label: "Circle" },
  { id: "seek", label: "Chase Food" },
  { id: "repel", label: "Scatter" },
  { id: "broken", label: "Test Typo" },
];

const PRESETS: Record<ScriptPreset, string> = {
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
  seek: `function onTick(ctx) {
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
  repel: `function onTick(ctx) {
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
  broken: `function onTick(ctx) {
    let x = ctx.get("x"
    // missing closing paren
}`,
};

const KOI_PALETTES: KoiPalette[] = [
  // Kohaku pearl & coral
  { body: "#f7efe4", mark: "#f2545b", mark2: "#ff7e85", fin: "#f7efe4", tail: "#ffd1c4" },
  // Yamabuki warm gold
  { body: "#f4b942", mark: "#e07a2f", mark2: "#ffe08a", fin: "#fae2a8", tail: "#f8cf73" },
  // Sanke pearl, coral, slate ink
  { body: "#eef3f6", mark: "#ec5d57", mark2: "#1f2e3a", fin: "#dbe7ef", tail: "#f3f6f8" },
  // Benigoi deep coral
  { body: "#f06a5b", mark: "#ffd3b6", mark2: "#d8434e", fin: "#ffb5a8", tail: "#ff9d8f" },
  // Showa pearl & warm amber-coral
  { body: "#f3e8d8", mark: "#e98a3c", mark2: "#243642", fin: "#e6dbc9", tail: "#f7d49c" },
  // Platinum pearl with subtle sky tint
  { body: "#e8f2f5", mark: "#5fa8ff", mark2: "#f4b942", fin: "#cce5ec", tail: "#f0f7f9" },
];

const BLOOD_SNIPPET = `let sid = engine.register_script("pond", src)?
engine.attach(mut w, koi, sid)? // stored in Sparse components
let ok = engine.upsert_script(sid, "pond", edited_src)
if (!ok) {
    let err = engine.script_last_error(sid)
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
    case "preset_applied":
      return {
        mode: event.mode,
        draft: event.source,
        lastApplied: event.source,
        lastAction: event.ok ? "preset" : "failed",
      };
    case "draft_applied":
      return {
        ...state,
        lastApplied: state.draft,
        lastAction: event.ok ? "applied" : "failed",
      };
    case "beacon_dragged":
      return state.lastAction === "failed" ? state : { ...state, lastAction: "drag" };
    case "reset":
      return INITIAL_EDITOR;
    default:
      return assertNever(event);
  }
}

function initialTangentAngle(e: ScriptEntitySnap, cx: number, cy: number): number {
  const dx = e.x - cx;
  const dy = e.y - cy;
  if (dx * dx + dy * dy < 1) return 0;
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}

function lerpAngleDeg(current: number, target: number, alpha: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return current + diff * alpha;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function computeOutcome(
  snap: ScriptDemoSnap,
  editor: EditorState,
  isDirty: boolean,
  running: boolean,
): LabCardOutcome {
  if (snap.error.trim().length > 0) {
    return {
      badge: "Kept Previous Script",
      tone: "amber",
      text: `Typo ignored. Koi kept swimming on the previous script. (${snap.error.trim()})`,
    };
  }
  if (isDirty) {
    return {
      badge: "Edited",
      tone: "coral",
      text: "Changes are waiting in the editor. Click Apply Script to hot-reload without stopping the pond.",
    };
  }
  if (!running) {
    return {
      badge: "Paused",
      tone: "neutral",
      text: "Simulation paused. You can still drag the food pellet or edit and apply the script.",
    };
  }
  if (editor.lastAction === "applied") {
    return {
      badge: "Hot-Reloaded",
      tone: "teal",
      text: "New bytecode swapped into all 6 koi with zero downtime.",
    };
  }
  if (editor.lastAction === "preset") {
    const labels: Record<ScriptPreset, string> = {
      orbit: "Circle script active: koi orbit the food pellet at a steady radius.",
      seek: "Chase Food script active: koi dart straight toward the floating pellet.",
      repel: "Scatter script active: koi spiral outward whenever the pellet gets close.",
      broken: "Typo ignored. Koi kept swimming on the previous script.",
    };
    return {
      badge: "Swapped Live",
      tone: "teal",
      text: labels[editor.mode],
    };
  }
  return {
    badge: "Live VM",
    tone: "teal",
    text: "All 6 koi run deterministic bytecode stored inside Sparse ECS components.",
  };
}

function computeCodeMeta(
  hasError: boolean,
  lastAction: LabActionKind,
): { highlightLine: number; note: string } {
  if (hasError) {
    return {
      highlightLine: 5,
      note: "When compilation fails, upsert_script leaves the previous bytecode untouched and exposes the error.",
    };
  }
  if (lastAction === "applied" || lastAction === "preset") {
    return {
      highlightLine: 3,
      note: "upsert_script compiles the new source and atomically replaces the bytecode behind the same script ID.",
    };
  }
  if (lastAction === "reset") {
    return {
      highlightLine: 2,
      note: "Script attachments live in Sparse ECS components so resetting or snapshotting restores every koi cleanly.",
    };
  }
  return {
    highlightLine: 7,
    note: "Each frame steps the deterministic VM once per attached koi and collects host actions like water splashes.",
  };
}

function isScriptPreset(id: string): id is ScriptPreset {
  return id === "orbit" || id === "seek" || id === "repel" || id === "broken";
}

function KoiFish({
  x,
  y,
  angle,
  phase,
  palette,
  scale,
}: {
  x: number;
  y: number;
  angle: number;
  phase: number;
  palette: KoiPalette;
  scale: number;
}) {
  const wag = Math.sin(phase) * 11;
  const finWave = Math.sin(phase * 0.9 + 0.6) * 5;

  return (
    <g transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)}) rotate(${angle.toFixed(1)}) scale(${scale.toFixed(2)})`}>
      {/* Soft shadow beneath the koi */}
      <g transform="translate(2.5, 4.5)" opacity="0.34">
        <path
          d="M 13 0 C 9 -6.2 -1 -6.6 -9 -2.1 L -15.5 -5.8 L -13.2 0 L -15.5 5.8 L -9 2.1 C -1 6.6 9 6.2 13 0 Z"
          fill="#031119"
        />
      </g>

      {/* Pectoral fins */}
      <g transform={`rotate(${finWave.toFixed(1)}, 2, -4)`}>
        <path
          d="M 4 -3.2 C 1 -9.5 -4.2 -11.5 -5.8 -9.2 C -6.8 -7.4 -3.2 -4.2 -0.2 -3.4 Z"
          fill={palette.fin}
          opacity="0.72"
        />
      </g>
      <g transform={`rotate(${(-finWave).toFixed(1)}, 2, 4)`}>
        <path
          d="M 4 3.2 C 1 9.5 -4.2 11.5 -5.8 9.2 C -6.8 7.4 -3.2 4.2 -0.2 3.4 Z"
          fill={palette.fin}
          opacity="0.72"
        />
      </g>

      {/* Forked swishing tail */}
      <g transform={`rotate(${wag.toFixed(1)}, -8.5, 0)`}>
        <path
          d="M -7.5 0 C -11.5 -2.2 -14.8 -5.4 -18.2 -6.2 C -16.8 -3.1 -15.2 -1.2 -13.4 0 C -15.2 1.2 -16.8 3.1 -18.2 6.2 C -14.8 5.4 -11.5 2.2 -7.5 0 Z"
          fill={palette.tail}
          opacity="0.88"
        />
        <line x1="-8.5" y1="0" x2="-15.2" y2="-3.4" stroke="rgba(11, 36, 51, 0.18)" strokeWidth="0.6" />
        <line x1="-8.5" y1="0" x2="-15.2" y2="3.4" stroke="rgba(11, 36, 51, 0.18)" strokeWidth="0.6" />
      </g>

      {/* Teardrop body */}
      <path
        d="M 13.5 0 C 12.2 -4.8 5.8 -6.6 -1.4 -5.4 C -5.8 -4.6 -8.8 -2.3 -10.5 0 C -8.8 2.3 -5.8 4.6 -1.4 5.4 C 5.8 6.6 12.2 4.8 13.5 0 Z"
        fill={palette.body}
      />

      {/* Pattern markings */}
      <path
        d="M 7.8 -1.2 C 5.5 -4.4 0.8 -4.6 -1.5 -2.4 C -2.8 -1.1 -1.8 1.8 1.4 2.1 C 4.5 2.3 8.8 1.6 7.8 -1.2 Z"
        fill={palette.mark}
        opacity="0.92"
      />
      <ellipse cx="-5.1" cy="-0.4" rx="2.7" ry="1.9" fill={palette.mark2} opacity="0.88" />
      <circle cx="9.2" cy="1.1" r="1.4" fill={palette.mark} opacity="0.7" />

      {/* Subtle dorsal ridge sheen */}
      <path
        d="M 9.6 -1.2 C 4.8 -2.2 -1.2 -1.6 -6.8 0"
        fill="none"
        stroke="rgba(255, 255, 255, 0.45)"
        strokeWidth="0.8"
        strokeLinecap="round"
      />

      {/* Eyes */}
      <circle cx="9.9" cy="-2.5" r="0.95" fill="#0d1b24" />
      <circle cx="9.9" cy="2.5" r="0.95" fill="#0d1b24" />
      <circle cx="10.2" cy="-2.75" r="0.28" fill="#ffffff" opacity="0.8" />
      <circle cx="10.2" cy="2.25" r="0.28" fill="#ffffff" opacity="0.8" />
    </g>
  );
}

export function PlasmaScriptLab({ wasm }: PlasmaScriptLabProps) {
  const [snap, setSnap] = useState<ScriptDemoSnap>(() => wasm.psSnap());
  const [editor, dispatch] = useReducer(editorReducer, INITIAL_EDITOR);
  const [running, setRunning] = useState(true);
  const [dragging, setDragging] = useState(false);

  const motionRef = useRef<Map<number, KoiMotion>>(new Map());
  const splashesRef = useRef<SplashRing[]>([]);
  const nextSplashIdRef = useRef(1);
  const activePointerRef = useRef<number | null>(null);

  const isDirty = editor.draft !== editor.lastApplied;
  const hasError = snap.error.trim().length > 0;

  useStepLoop(running, (dt) => {
    const next = wasm.psStep(dt);

    const motionMap = motionRef.current;
    const smoothAlpha = 1 - Math.exp(-dt * 12);
    for (let i = 0; i < next.entities.length; i += 1) {
      const e = next.entities[i];
      const prev = motionMap.get(e.index);
      if (!prev) {
        motionMap.set(e.index, {
          x: e.x,
          y: e.y,
          angle: initialTangentAngle(e, next.beacon_x, next.beacon_y),
          phase: i * 1.1,
        });
      } else {
        const dx = e.x - prev.x;
        const dy = e.y - prev.y;
        const dist = Math.hypot(dx, dy);
        const angle =
          dist > 0.06
            ? lerpAngleDeg(prev.angle, (Math.atan2(dy, dx) * 180) / Math.PI, smoothAlpha)
            : prev.angle;
        const speedFactor = clamp(dist / Math.max(dt, 0.008) / 55, 0.55, 2.8);
        motionMap.set(e.index, {
          x: e.x,
          y: e.y,
          angle,
          phase: prev.phase + dt * 7.2 * speedFactor,
        });
      }
    }

    const updatedSplashes: SplashRing[] = [];
    for (const ring of splashesRef.current) {
      const age = ring.age + dt;
      if (age < SPLASH_DURATION) {
        updatedSplashes.push({ ...ring, age });
      }
    }
    if (next.pulses.length > 0) {
      for (const idx of next.pulses) {
        const entity = next.entities.find((item) => item.index === idx);
        if (!entity) continue;
        updatedSplashes.push({
          id: nextSplashIdRef.current++,
          x: entity.x,
          y: entity.y,
          age: 0,
        });
      }
    }
    splashesRef.current =
      updatedSplashes.length > MAX_SPLASHES
        ? updatedSplashes.slice(updatedSplashes.length - MAX_SPLASHES)
        : updatedSplashes;

    setSnap(next);
  });

  const handleModeChange = (id: string) => {
    if (!isScriptPreset(id)) return;
    const source = PRESETS[id];
    const res = wasm.psUpsert(source);
    setSnap(res.snap);
    dispatch({ type: "preset_applied", mode: id, source, ok: res.ok });
  };

  const handleApplyScript = () => {
    const res = wasm.psUpsert(editor.draft);
    setSnap(res.snap);
    dispatch({ type: "draft_applied", ok: res.ok });
  };

  const handleReset = () => {
    const next = wasm.psReset();
    motionRef.current.clear();
    splashesRef.current = [];
    setSnap(next);
    setRunning(true);
    dispatch({ type: "reset" });
  };

  const updateBeaconFromPointer = (ev: ReactPointerEvent<SVGSVGElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = clamp(((ev.clientX - rect.left) / Math.max(1, rect.width)) * FIELD_W, 24, FIELD_W - 24);
    const y = clamp(((ev.clientY - rect.top) / Math.max(1, rect.height)) * FIELD_H, 24, FIELD_H - 24);
    setSnap(wasm.psBeacon(x, y));
  };

  const handlePointerDown = (ev: ReactPointerEvent<SVGSVGElement>) => {
    activePointerRef.current = ev.pointerId;
    setDragging(true);
    ev.currentTarget.setPointerCapture(ev.pointerId);
    updateBeaconFromPointer(ev);
    dispatch({ type: "beacon_dragged" });
  };

  const handlePointerMove = (ev: ReactPointerEvent<SVGSVGElement>) => {
    if (activePointerRef.current !== ev.pointerId) return;
    updateBeaconFromPointer(ev);
  };

  const handlePointerEnd = (ev: ReactPointerEvent<SVGSVGElement>) => {
    if (activePointerRef.current !== ev.pointerId) return;
    activePointerRef.current = null;
    setDragging(false);
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    }
  };

  const outcome = computeOutcome(snap, editor, isDirty, running);
  const codeMeta = computeCodeMeta(hasError, editor.lastAction);

  // Position the "Drag food" pill cleanly inside the pond bounds.
  const badgeW = 68;
  const badgeH = 18;
  const badgeX =
    snap.beacon_x + 14 + badgeW > FIELD_W - 8
      ? snap.beacon_x - 14 - badgeW
      : snap.beacon_x + 14;
  const badgeY = clamp(snap.beacon_y - badgeH / 2, 8, FIELD_H - badgeH - 8);

  const editorBadgeClass = hasError
    ? "ps-editor-badge is-error"
    : isDirty
      ? "ps-editor-badge is-dirty"
      : "ps-editor-badge";
  const editorBadgeText = hasError ? "Kept Prev" : isDirty ? "Edited" : "Live";

  return (
    <LabCard
      eyebrow="Lab 08"
      title="Programmable Koi Pond"
      goal="Drag the food pellet, switch behaviors, or edit the script live to watch safe bytecode hot-reload."
      modes={PRESET_MODES}
      activeMode={editor.mode}
      onModeChange={handleModeChange}
      onReset={handleReset}
      controls={
        <>
          <button
            type="button"
            className={isDirty ? "cta-btn is-primary is-pulse" : "cta-btn"}
            onClick={handleApplyScript}
          >
            Apply Script
          </button>
          <button
            type="button"
            className="cta-btn"
            onClick={() => setRunning((prev) => !prev)}
          >
            {running ? "Pause" : "Play"}
          </button>
          <span className="ps-controls-meta">
            {snap.invocations} calls | {snap.steps} VM steps
          </span>
        </>
      }
      outcome={outcome}
      code={BLOOD_SNIPPET}
      codeLang="blood"
      codeHighlightLine={codeMeta.highlightLine}
      codeNote={codeMeta.note}
    >
      <div className="ps-layout">
        <div className="ps-pond-wrap">
          <div className="ps-pond-pill" aria-hidden="true">
            <span className={running ? "ps-pond-dot" : "ps-pond-dot is-paused"} />
            <span>{running ? "6 koi" : "Paused"}</span>
          </div>

          <svg
            className={dragging ? "ps-pond-svg is-dragging" : "ps-pond-svg"}
            viewBox={`0 0 ${FIELD_W} ${FIELD_H}`}
            role="img"
            aria-label="Interactive koi pond driven by PlasmaScript bytecode"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          >
            <defs>
              <linearGradient id="ps-water-bg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0b2433" />
                <stop offset="55%" stopColor="#0e2f40" />
                <stop offset="100%" stopColor="#103747" />
              </linearGradient>
              <radialGradient id="ps-water-glow" cx="52%" cy="46%" r="58%">
                <stop offset="0%" stopColor="#206070" stopOpacity="0.34" />
                <stop offset="65%" stopColor="#0f3445" stopOpacity="0.1" />
                <stop offset="100%" stopColor="#061822" stopOpacity="0.45" />
              </radialGradient>
              <radialGradient id="ps-lily-grad" cx="38%" cy="32%" r="72%">
                <stop offset="0%" stopColor="#2d836f" />
                <stop offset="68%" stopColor="#1b5d50" />
                <stop offset="100%" stopColor="#13423b" />
              </radialGradient>
              <radialGradient id="ps-pellet-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#f4b942" stopOpacity="0.58" />
                <stop offset="55%" stopColor="#f4b942" stopOpacity="0.14" />
                <stop offset="100%" stopColor="#f4b942" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Water surface */}
            <rect width={FIELD_W} height={FIELD_H} fill="url(#ps-water-bg)" />
            <rect width={FIELD_W} height={FIELD_H} fill="url(#ps-water-glow)" />

            {/* Soft pond floor stones */}
            <g opacity="0.22">
              <ellipse cx="42" cy="192" rx="18" ry="10" fill="#184a5b" transform="rotate(-14 42 192)" />
              <ellipse cx="66" cy="202" rx="11" ry="7" fill="#1e5768" transform="rotate(12 66 202)" />
              <ellipse cx="380" cy="26" rx="16" ry="9" fill="#194d5d" transform="rotate(18 380 26)" />
              <ellipse cx="394" cy="44" rx="9" ry="6" fill="#215c6d" transform="rotate(-8 394 44)" />
            </g>

            {/* Ambient surface ripples */}
            <g fill="none" stroke="#8ce0c5" strokeWidth="0.9" opacity="0.5">
              <circle className="ps-ambient-ripple" cx="118" cy="76" r="26" />
              <circle className="ps-ambient-ripple is-delay-1" cx="312" cy="158" r="30" />
              <circle className="ps-ambient-ripple is-delay-2" cx="242" cy="64" r="22" />
            </g>

            {/* Soft dashed swim orbit guide around the pellet */}
            <circle
              cx={snap.beacon_x}
              cy={snap.beacon_y}
              r="54"
              fill="none"
              stroke="rgba(162, 232, 218, 0.14)"
              strokeWidth="1"
              strokeDasharray="3 5"
            />

            {/* Expanding water splash rings from script pulse() calls */}
            {splashesRef.current.map((ring) => {
              const progress = clamp(ring.age / SPLASH_DURATION, 0, 1);
              const radius = 8 + progress * 28;
              const opacity = (1 - progress) * 0.85;
              const innerRadius = Math.max(4, radius - 7);
              return (
                <g key={ring.id} transform={`translate(${ring.x.toFixed(1)}, ${ring.y.toFixed(1)})`}>
                  <circle
                    r={radius.toFixed(1)}
                    fill="none"
                    stroke="#b8f4e6"
                    strokeWidth={(1.9 - progress * 1.1).toFixed(2)}
                    opacity={opacity.toFixed(2)}
                  />
                  {progress > 0.12 && (
                    <circle
                      r={innerRadius.toFixed(1)}
                      fill="none"
                      stroke="#f4b942"
                      strokeWidth="0.9"
                      opacity={(opacity * 0.52).toFixed(2)}
                    />
                  )}
                </g>
              );
            })}

            {/* Six stylized koi oriented along their swim direction */}
            {snap.entities.map((e, i) => {
              const motion = motionRef.current.get(e.index);
              const angle = motion ? motion.angle : initialTangentAngle(e, snap.beacon_x, snap.beacon_y);
              const phase = motion ? motion.phase : i * 1.1;
              const scale = 0.88 + (e.hp / 100) * 0.22;
              const palette = KOI_PALETTES[i % KOI_PALETTES.length];
              return (
                <KoiFish
                  key={e.index}
                  x={e.x}
                  y={e.y}
                  angle={angle}
                  phase={phase}
                  palette={palette}
                  scale={scale}
                />
              );
            })}

            {/* Lily pads tucked softly along the pond edges */}
            <g aria-hidden="true">
              {/* Bottom-left lily pad */}
              <g transform="translate(34, 184) rotate(-24)">
                <path
                  d="M 2 3 L 22 -4 A 24 22 0 1 0 19 14 Z"
                  fill="#04151e"
                  opacity="0.34"
                />
                <path
                  d="M 0 0 L 22 -6 A 23 21 0 1 0 18 11 Z"
                  fill="url(#ps-lily-grad)"
                  stroke="#3ca088"
                  strokeWidth="0.8"
                  opacity="0.92"
                />
                <line x1="0" y1="0" x2="-15" y2="-9" stroke="#3fa48c" strokeWidth="0.65" opacity="0.45" />
                <line x1="0" y1="0" x2="-16" y2="5" stroke="#3fa48c" strokeWidth="0.65" opacity="0.4" />
                <line x1="0" y1="0" x2="-3" y2="16" stroke="#3fa48c" strokeWidth="0.65" opacity="0.4" />
                {/* Tiny lotus bud */}
                <circle cx="-6" cy="-5" r="4.5" fill="#ffd9dc" opacity="0.92" />
                <circle cx="-6" cy="-5" r="2.2" fill="#f2545b" opacity="0.85" />
              </g>

              {/* Top-right lily pad */}
              <g transform="translate(388, 36) rotate(148)">
                <path
                  d="M 2 2 L 19 -5 A 20 18 0 1 0 15 10 Z"
                  fill="#04151e"
                  opacity="0.32"
                />
                <path
                  d="M 0 0 L 18 -5 A 19 17 0 1 0 14 9 Z"
                  fill="url(#ps-lily-grad)"
                  stroke="#3ca088"
                  strokeWidth="0.75"
                  opacity="0.9"
                />
                <line x1="0" y1="0" x2="-12" y2="-7" stroke="#3fa48c" strokeWidth="0.6" opacity="0.45" />
                <line x1="0" y1="0" x2="-11" y2="8" stroke="#3fa48c" strokeWidth="0.6" opacity="0.4" />
              </g>

              {/* Small bottom-right leaf */}
              <g transform="translate(394, 194) rotate(-132)">
                <path
                  d="M 0 0 L 13 -3 A 13.5 12.5 0 1 0 11 7 Z"
                  fill="url(#ps-lily-grad)"
                  stroke="#348a77"
                  strokeWidth="0.7"
                  opacity="0.78"
                />
              </g>
            </g>

            {/* Draggable amber food pellet */}
            <g transform={`translate(${snap.beacon_x.toFixed(1)}, ${snap.beacon_y.toFixed(1)})`}>
              <circle r="22" fill="url(#ps-pellet-glow)" />
              <circle
                className="ps-pellet-ripple"
                r="10"
                fill="none"
                stroke="#f4b942"
                strokeWidth="1.2"
              />
              <circle
                className="ps-pellet-ripple is-delay"
                r="10"
                fill="none"
                stroke="#8ce0c5"
                strokeWidth="0.9"
              />
              <circle r="6.5" fill="#f4b942" stroke="#1b1206" strokeWidth="1.2" />
              <circle cx="-1.9" cy="-2" r="2" fill="#fff0be" opacity="0.9" />
              <circle cx="2" cy="1.8" r="1.2" fill="#c97d1d" opacity="0.7" />
            </g>

            {/* Unmistakable floating cue pill next to the food pellet */}
            <g transform={`translate(${badgeX.toFixed(1)}, ${badgeY.toFixed(1)})`} pointerEvents="none">
              <rect
                width={badgeW}
                height={badgeH}
                rx="9"
                fill="rgba(12, 16, 24, 0.84)"
                stroke={dragging ? "rgba(244, 185, 66, 0.8)" : "rgba(244, 185, 66, 0.45)"}
                strokeWidth="1"
              />
              <circle cx="10" cy={badgeH / 2} r="2.8" fill="#f4b942" />
              <text
                x="17"
                y="12.2"
                fill="#f2f4f8"
                fontFamily="var(--mono)"
                fontSize="8.2"
                fontWeight="600"
              >
                Drag food
              </text>
            </g>
          </svg>
        </div>

        <div
          className={`ps-editor-panel${hasError ? " is-error" : isDirty ? " is-dirty" : ""}`}
        >
          <div className="ps-editor-head">
            <span className="ps-editor-title">onTick(ctx)</span>
            <span className={editorBadgeClass}>{editorBadgeText}</span>
          </div>
          <textarea
            className="ps-editor-input"
            value={editor.draft}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="PlasmaScript koi behavior editor"
            onChange={(ev) => dispatch({ type: "edited", draft: ev.target.value })}
          />
        </div>
      </div>
    </LabCard>
  );
}
