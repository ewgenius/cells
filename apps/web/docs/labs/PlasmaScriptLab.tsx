import { useCallback, useRef, useState } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { clearVoid, drawDitherStarfield, PALETTE } from "../components/dither.ts";
import type { DocsWasm, ScriptDemoSnap } from "../wasm.ts";

interface PlasmaScriptLabProps {
  wasm: DocsWasm;
}

type ScriptPreset = "orbit" | "seek" | "repel" | "broken";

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

const FIELD_W = 420;
const FIELD_H = 220;

export function PlasmaScriptLab({ wasm }: PlasmaScriptLabProps) {
  const [tab, setTab] = useState<ScriptPreset>("orbit");
  const [snap, setSnap] = useState<ScriptDemoSnap>(() => wasm.psSnap());
  const [code, setCode] = useState(PRESETS.orbit);
  const [running, setRunning] = useState(true);
  const draggingRef = useRef(false);

  useStepLoop(running, (dt) => {
    setSnap(wasm.psStep(dt));
  });

  const applyCode = (src: string, nextTab?: ScriptPreset) => {
    if (nextTab) setTab(nextTab);
    setCode(src);
    const res = wasm.psUpsert(src);
    setSnap(res.snap);
  };

  const moveBeacon = (ev: React.PointerEvent<SVGSVGElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * FIELD_W;
    const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * FIELD_H;
    setSnap(wasm.psBeacon(x, y));
  };

  const drawField = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    clearVoid(ctx, w, h);
    drawDitherStarfield(ctx, w, h, 606, 0.0018);
  }, []);

  return (
    <LabFrame
      tabs={[
        { id: "orbit", label: "ORBIT" },
        { id: "seek", label: "SEEK BEACON" },
        { id: "repel", label: "REPEL" },
        { id: "broken", label: "BROKEN EDIT" },
      ]}
      activeTab={tab}
      onTabChange={(id) => {
        const next = id as ScriptPreset;
        applyCode(PRESETS[next], next);
      }}
      actions={[
        { label: "hot-reload", onClick: () => applyCode(code) },
        { label: running ? "pause" : "play", active: running, onClick: () => setRunning((v) => !v) },
        {
          label: "reset",
          onClick: () => {
            const next = wasm.psReset();
            setSnap(next);
            setTab("orbit");
            setCode(PRESETS.orbit);
          },
        },
      ]}
      prompt="scripts live in sparse ECS components and hot-reload safely."
      cue="drag the beacon or break syntax to see previous bytecode keep running."
      status={{
        badge: snap.error ? "KEEPING PREV BYTECODE" : `${snap.invocations} CALLS`,
        tone: snap.error ? "red" : "ok",
        text: snap.error ? `${snap.status} (${snap.error})` : `${snap.status} | ${snap.steps} VM steps`,
      }}
    >
      <div className="ps-stage">
        <div className="ps-editor-wrap">
          <textarea
            className="ps-textarea"
            value={code}
            spellCheck={false}
            aria-label="PlasmaScript source editor"
            onChange={(ev) => setCode(ev.target.value)}
          />
        </div>

        <div className="visual-wrap is-compact">
          <DitherCanvas width={FIELD_W} height={FIELD_H} draw={drawField} ariaLabel="PlasmaScript beacon swarm" />
          <svg
            className="wire-overlay is-interactive"
            viewBox={`0 0 ${FIELD_W} ${FIELD_H}`}
            onPointerDown={(ev) => {
              draggingRef.current = true;
              ev.currentTarget.setPointerCapture(ev.pointerId);
              moveBeacon(ev);
            }}
            onPointerMove={(ev) => {
              if (!draggingRef.current) return;
              moveBeacon(ev);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
          >
            {/* Dashed guide ring around draggable beacon */}
            <circle
              cx={snap.beacon_x}
              cy={snap.beacon_y}
              r="58"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeDasharray="3 4"
            />
            {snap.entities.map((e) => (
              <line
                key={`w-${e.index}`}
                x1={e.x}
                y1={e.y}
                x2={snap.beacon_x}
                y2={snap.beacon_y}
                stroke="rgba(229,57,69,0.22)"
                strokeWidth="1"
              />
            ))}
            {/* Beacon target reticle */}
            <g transform={`translate(${snap.beacon_x}, ${snap.beacon_y})`}>
              <circle r="11" fill="rgba(229,57,69,0.22)" stroke={PALETTE.crimsonBright} strokeWidth="1.4" />
              <circle r="3" fill={PALETTE.ink} />
              <line x1="-15" y1="0" x2="-7" y2="0" stroke={PALETTE.crimsonBright} strokeWidth="1.2" />
              <line x1="7" y1="0" x2="15" y2="0" stroke={PALETTE.crimsonBright} strokeWidth="1.2" />
            </g>

            {snap.entities.map((e) => {
              const pulsed = snap.pulses.includes(e.index);
              const r = 6 + (e.hp / 100) * 5;
              return (
                <g key={e.index} transform={`translate(${e.x}, ${e.y})`}>
                  {pulsed && (
                    <circle r={r + 10} fill="none" stroke={PALETTE.crimsonBright} strokeWidth="1.8" opacity="0.85" />
                  )}
                  <circle r={r} fill={PALETTE.crimson} stroke={PALETTE.ink} strokeWidth="1.1" />
                  <text y="3" textAnchor="middle" className="svg-eid">
                    {e.hp}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </LabFrame>
  );
}
