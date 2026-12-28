import { useState } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import type { DocsWasm, ScriptDemoSnap } from "../wasm.ts";

interface PlasmaScriptLabProps {
  wasm: DocsWasm;
}

const PRESET_ORBIT = `function onTick(ctx) {
    let x = ctx.get("x")
    let y = ctx.get("y")
    let dx = x - 210
    let dy = y - 110
    let nx = x - dy * ctx.dt * 1.4
    let ny = y + dx * ctx.dt * 1.4
    ctx.set("x", nx)
    ctx.set("y", ny)
    let hp = ctx.get("hp")
    if (hp < 100) {
        ctx.set("hp", hp + 1)
    } else {
        ctx.set("hp", 40)
        ctx.call("pulse", ctx.self, 1)
    }
}`;

const PRESET_REVERSE = `function onTick(ctx) {
    let x = ctx.get("x")
    let y = ctx.get("y")
    let dx = x - 210
    let dy = y - 110
    let nx = x + dy * ctx.dt * 2.1
    let ny = y - dx * ctx.dt * 2.1
    ctx.set("x", nx)
    ctx.set("y", ny)
    let hp = ctx.get("hp")
    if (hp > 30) {
        ctx.set("hp", hp - 2)
    } else {
        ctx.set("hp", 100)
        ctx.call("pulse", ctx.self, 2)
    }
}`;

const PRESET_BROKEN = `function onTick(ctx) {
    let x = ctx.get("x"
    // missing closing paren
}`;

export function PlasmaScriptLab({ wasm }: PlasmaScriptLabProps) {
  const [snap, setSnap] = useState<ScriptDemoSnap>(() => wasm.psSnap());
  const [code, setCode] = useState(PRESET_ORBIT);
  const [running, setRunning] = useState(true);

  useStepLoop(running, (dt) => {
    setSnap(wasm.psStep(dt));
  });

  const applyCode = (src: string) => {
    setCode(src);
    const res = wasm.psUpsert(src);
    setSnap(res.snap);
  };

  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-badge">LIVE WASM</span>
        <span className="lab-title">PlasmaScript live hot-reload</span>
        <span className="lab-stat">
          {snap.invocations} calls / {snap.steps} VM steps
        </span>
      </div>

      <div className="ps-split">
        <div className="ps-editor">
          <div className="lab-controls">
            <button type="button" className="lab-chip is-small" onClick={() => applyCode(PRESET_ORBIT)}>
              Orbit
            </button>
            <button type="button" className="lab-chip is-small" onClick={() => applyCode(PRESET_REVERSE)}>
              Reverse
            </button>
            <button type="button" className="lab-chip is-small" onClick={() => applyCode(PRESET_BROKEN)}>
              Break syntax
            </button>
          </div>
          <textarea
            className="ps-textarea"
            value={code}
            spellCheck={false}
            aria-label="PlasmaScript source editor"
            onChange={(ev) => setCode(ev.target.value)}
          />
          <div className="lab-controls">
            <button type="button" className="lab-btn is-primary" onClick={() => applyCode(code)}>
              Hot-reload
            </button>
            <button type="button" className="lab-btn" onClick={() => setRunning((v) => !v)}>
              {running ? "Pause" : "Play"}
            </button>
            <button type="button" className="lab-btn" onClick={() => {
              const next = wasm.psReset();
              setSnap(next);
              setCode(PRESET_ORBIT);
            }}>
              Reset
            </button>
          </div>
        </div>

        <svg className="lab-svg" viewBox="0 0 420 220" role="img" aria-label="PlasmaScript entities">
          <circle cx="210" cy="110" r="66" fill="none" stroke="rgba(255,68,84,0.18)" strokeDasharray="4 4" />
          <circle cx="210" cy="110" r="3" fill="rgba(255,92,108,0.45)" />
          {snap.entities.map((e) => {
            const pulsed = snap.pulses.includes(e.index);
            const r = 7 + (e.hp / 100) * 6;
            return (
              <g key={e.index} transform={`translate(${e.x}, ${e.y})`}>
                {pulsed && (
                  <circle r={r + 11} fill="none" stroke="#ff5c6c" strokeWidth="2" opacity="0.85" />
                )}
                <circle r={r} fill="rgba(255,53,71,0.85)" stroke="#ffe4e6" strokeWidth="1.2" />
                <text y="3.5" textAnchor="middle" className="svg-eid">
                  {e.hp}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className={`lab-log ${snap.error ? "is-err" : ""}`}>
        {snap.error ? `${snap.status} (${snap.error})` : snap.status}
      </div>
    </div>
  );
}
