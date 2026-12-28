import { useCallback, useState } from "react";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherRect, PALETTE } from "../components/dither.ts";
import type { CommandDemoSnap, DocsWasm } from "../wasm.ts";

interface CommandLabProps {
  wasm: DocsWasm;
}

export function CommandLab({ wasm }: CommandLabProps) {
  const [tab, setTab] = useState<"normal" | "guarded">("normal");
  const [snap, setSnap] = useState<CommandDemoSnap>(() => wasm.cmdSnap());

  const guarded = tab === "guarded";

  const drawTray = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    clearVoid(ctx, w, h);
    drawDitherRect(ctx, 0, 0, w, h, 0.16, 0.05, PALETTE.silver, 3);
  }, []);

  const code = guarded
    ? `let cb = cells.CommandBuffer.new(0u32)
cb.push_despawn(target)
let _ = w.flush_commands_guarded(cb, guard)?`
    : `let cb = cells.CommandBuffer.new(0u32)
cb.push_despawn(expired)
cb.push_spawn()
let spawned = w.flush_commands(cb)?`;

  return (
    <LabFrame
      tabs={[
        { id: "normal", label: "DEFERRED FLUSH" },
        { id: "guarded", label: "GUARDED REJECT" },
      ]}
      activeTab={tab}
      onTabChange={(id) => setTab(id as "normal" | "guarded")}
      actions={[
        { label: "queue spawn", onClick: () => setSnap(wasm.cmdQueueSpawn()) },
        {
          label: guarded ? "flush (guarded)" : "flush",
          active: snap.pending.length > 0,
          onClick: () => setSnap(wasm.cmdFlush(guarded)),
        },
        { label: "reset", onClick: () => setSnap(wasm.cmdReset()) },
      ]}
      prompt="edits stay in a staging tray until flush."
      cue="click a probe to queue despawn or tag, then flush the batch."
      status={{
        badge: snap.last_rejected
          ? "BATCH REJECTED"
          : snap.pending.length > 0
            ? `${snap.pending.length} QUEUED`
            : `LIVE: ${snap.live}`,
        tone: snap.last_rejected ? "red" : snap.pending.length > 0 ? "ok" : "neutral",
        text: snap.last_event,
      }}
    >
      <div className="cmd-stage">
        <div className="cmd-world">
          <div className="pane-cap">World ({snap.live} live)</div>
          <div className="cmd-list">
            {snap.entities.map((e) => {
              const queued = snap.pending.some((p) => p.target === e.raw);
              return (
                <div key={e.raw} className={`cmd-entity ${queued ? "is-queued" : ""}`}>
                  <div className="cmd-ent-meta">
                    <strong>{e.label}</strong>
                    <span className="cmd-hp">hp {e.hp}</span>
                    {e.active && <span className="tray-tag">active</span>}
                  </div>
                  <div className="cmd-ent-acts">
                    <button
                      type="button"
                      className="mini-toggle"
                      onClick={() => setSnap(wasm.cmdQueueTag(e.raw))}
                    >
                      +tag
                    </button>
                    <button
                      type="button"
                      className="mini-toggle is-crimson"
                      onClick={() => setSnap(wasm.cmdQueueDespawn(e.raw))}
                    >
                      despawn
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="cmd-wire-mid" aria-hidden="true">
          <span className={`cmd-arrow ${snap.pending.length > 0 ? "is-hot" : ""}`}>&#8594;</span>
          <span className="cmd-arrow-lbl">buffer</span>
        </div>

        <div className="cmd-tray">
          <div className="pane-cap">CommandBuffer ({snap.pending.length})</div>
          <div className="tray-box">
            <div className="tray-bg">
              <DitherCanvas width={240} height={24} draw={drawTray} />
            </div>
            {snap.pending.length === 0 ? (
              <div className="sparse-empty">no queued commands</div>
            ) : (
              <div className="cmd-slips">
                {snap.pending.map((p, i) => (
                  <div key={`${p.op}-${i}`} className="cmd-slip">
                    <span className="cmd-slip-idx">{i}</span>
                    <span>{p.op}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <LiveCode
        code={code}
        pills={
          guarded
            ? [{ token: "flush_commands_guarded", tone: "red" }]
            : [{ token: "flush_commands", tone: "red" }]
        }
        annotations={
          snap.last_rejected
            ? { 3: "ValidationRejected: world untouched" }
            : snap.pending.length > 0
              ? { 2: "queued, not applied yet" }
              : {}
        }
      />
    </LabFrame>
  );
}
