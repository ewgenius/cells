import { useCallback, useState } from "react";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherAirlock, drawDitherSphere, PALETTE } from "../components/dither.ts";
import type { DocsWasm, ObserverEventDemoSnap } from "../wasm.ts";

interface ObserverEventLabProps {
  wasm: DocsWasm;
}

function eventLabel(code: number): string {
  if (code === 1) return "door_unlocked";
  if (code === 2) return "airlock_ping";
  return "pressure_ok";
}

const LOCK_W = 420;
const LOCK_H = 180;

export function ObserverEventLab({ wasm }: ObserverEventLabProps) {
  const [tab, setTab] = useState<"observer" | "queue">("observer");
  const [snap, setSnap] = useState<ObserverEventDemoSnap>(() => wasm.obsSnap());

  const drawLock = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      clearVoid(ctx, w, h);
      drawDitherAirlock(ctx, w, h, snap.door_unlocked);
      drawDitherSphere(ctx, 112, h / 2, 18, snap.hero_has_key ? PALETTE.crimson : PALETTE.ink, -0.4, -0.5, 2);
    },
    [snap.door_unlocked, snap.hero_has_key],
  );

  const code =
    tab === "observer"
      ? `w.observe(cells.ObserverSpec {
    kind: cells.HookKind.OnAdd,
    component: .Some(c_key),
    tag: 1u64,
})?
let fired = w.flush_observers(handler)?`
      : `events.push(Event.AirlockPing)
events.swap()
for ev in events.read() {
    log(ev)
}`;

  return (
    <LabFrame
      tabs={[
        { id: "observer", label: "OBSERVER HOOK" },
        { id: "queue", label: "EVENT QUEUE" },
      ]}
      activeTab={tab}
      onTabChange={(id) => setTab(id as "observer" | "queue")}
      actions={
        tab === "observer"
          ? [
              { label: "1. give key", active: !snap.hero_has_key, onClick: () => setSnap(wasm.obsGiveKey()) },
              {
                label: "2. flush observers",
                active: snap.pending_observers > 0,
                onClick: () => setSnap(wasm.obsFlush()),
              },
              { label: "reset", onClick: () => setSnap(wasm.obsReset()) },
            ]
          : [
              { label: "push ping", onClick: () => setSnap(wasm.obsPush(2)) },
              { label: "push ok", onClick: () => setSnap(wasm.obsPush(3)) },
              { label: "swap()", active: snap.write_buf.length > 0, onClick: () => setSnap(wasm.obsSwap()) },
              { label: "reset", onClick: () => setSnap(wasm.obsReset()) },
            ]
      }
      prompt={
        tab === "observer"
          ? "an airlock watches for a key tag."
          : "a double buffer flips writes into reads on swap()."
      }
      cue={
        tab === "observer"
          ? "give the hero a key, then flush observers to open the door."
          : "push events into write buf, then click swap()."
      }
      status={{
        badge:
          tab === "observer"
            ? snap.door_unlocked
              ? "DOOR UNLOCKED"
              : `${snap.pending_observers} PENDING`
            : `SWAP #${snap.swap_count}`,
        tone:
          tab === "observer"
            ? snap.door_unlocked
              ? "ok"
              : snap.pending_observers > 0
                ? "red"
                : "neutral"
            : snap.write_buf.length > 0
              ? "red"
              : "neutral",
        text: snap.last_event,
      }}
    >
      {tab === "observer" ? (
        <div className="split-stage">
          <div className="visual-wrap is-compact">
            <DitherCanvas width={LOCK_W} height={LOCK_H} draw={drawLock} ariaLabel="Airlock observer chamber" />
            <svg className="wire-overlay" viewBox={`0 0 ${LOCK_W} ${LOCK_H}`} aria-hidden="true">
              <text x="112" y="128" textAnchor="middle" className={snap.hero_has_key ? "svg-red-cap" : "svg-cap"}>
                hero {snap.hero_has_key ? "[key]" : ""}
              </text>
              <text x="260" y="16" textAnchor="middle" className={snap.door_unlocked ? "svg-red-cap" : "svg-cap"}>
                door: {snap.door_unlocked ? "unlocked" : "sealed"}
              </text>
              {(snap.pending_observers > 0 || snap.door_unlocked) && (
                <path
                  d="M 132 90 C 172 60, 214 60, 254 88"
                  fill="none"
                  stroke={PALETTE.crimsonBright}
                  strokeWidth="1.6"
                  strokeDasharray={snap.door_unlocked ? undefined : "4 3"}
                />
              )}
              {snap.pending_observers > 0 && (
                <text x="192" y="54" textAnchor="middle" className="svg-red-cap">
                  OnAdd(key) queued
                </text>
              )}
            </svg>
          </div>

          <LiveCode
            code={code}
            pills={
              snap.door_unlocked
                ? [{ token: "flush_observers", tone: "red" }]
                : [{ token: "HookKind.OnAdd", tone: "red" }]
            }
            annotations={
              snap.door_unlocked
                ? { 6: "door unlocked + event queued" }
                : snap.pending_observers > 0
                  ? { 6: `${snap.pending_observers} trigger waiting` }
                  : {}
            }
          />
        </div>
      ) : (
        <div className="split-stage">
          <div className="eq-stage">
            <div className="eq-box">
              <div className="pane-cap">write buf ({snap.write_buf.length})</div>
              <div className="eq-items">
                {snap.write_buf.length === 0 ? (
                  <span className="sparse-empty">empty</span>
                ) : (
                  snap.write_buf.map((c, i) => (
                    <span key={`w-${i}`} className="eq-chip is-write">{eventLabel(c)}</span>
                  ))
                )}
              </div>
            </div>

            <div className="eq-mid" aria-hidden="true">
              <span className={`cmd-arrow ${snap.write_buf.length > 0 ? "is-hot" : ""}`}>&#8644;</span>
              <span className="cmd-arrow-lbl">swap()</span>
            </div>

            <div className="eq-box">
              <div className="pane-cap">read buf ({snap.read_buf.length})</div>
              <div className="eq-items">
                {snap.read_buf.length === 0 ? (
                  <span className="sparse-empty">empty</span>
                ) : (
                  snap.read_buf.map((c, i) => (
                    <span key={`r-${i}`} className="eq-chip">{eventLabel(c)}</span>
                  ))
                )}
              </div>
            </div>
          </div>

          <LiveCode
            code={code}
            pills={
              snap.write_buf.length > 0
                ? [{ token: "events.push", tone: "red" }]
                : [{ token: "events.swap()", tone: "red" }]
            }
          />
        </div>
      )}
    </LabFrame>
  );
}
