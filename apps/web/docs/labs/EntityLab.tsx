import { useState } from "react";
import type { DocsWasm, EntityDemoSnap } from "../wasm.ts";

interface EntityLabProps {
  wasm: DocsWasm;
}

export function EntityLab({ wasm }: EntityLabProps) {
  const [snap, setSnap] = useState<EntityDemoSnap>(() => wasm.entSnap());
  const [selectedRaw, setSelectedRaw] = useState<string>(() => snap.handles[1]?.raw ?? snap.handles[0]?.raw ?? "0");

  const activeHandle = snap.handles.find((h) => h.raw === selectedRaw) ?? snap.handles[0] ?? null;

  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-badge">LIVE WASM</span>
        <span className="lab-title">EntityId bit layout and stale-handle check</span>
        <span className="lab-stat">{snap.live} live</span>
      </div>

      {activeHandle && (
        <div className="bit-strip" aria-label="64-bit EntityId layout">
          <div className="bit-seg bit-flags">
            <span className="bit-k">flags (4b)</span>
            <span className="bit-v">{activeHandle.flags}</span>
          </div>
          <div className="bit-seg bit-gen">
            <span className="bit-k">generation (28b)</span>
            <span className="bit-v">{activeHandle.gen}</span>
          </div>
          <div className="bit-seg bit-idx">
            <span className="bit-k">index (32b)</span>
            <span className="bit-v">{activeHandle.index}</span>
          </div>
          <div className="bit-hex">
            <span className="bit-k">raw u64</span>
            <span className="bit-v">{activeHandle.hex}</span>
          </div>
        </div>
      )}

      <div className="slot-grid">
        {snap.handles.map((h) => {
          const isSel = activeHandle?.raw === h.raw;
          return (
            <button
              key={h.raw}
              type="button"
              className={`slot-card ${h.alive ? "is-alive" : "is-stale"} ${isSel ? "is-selected" : ""}`}
              onClick={() => {
                setSelectedRaw(h.raw);
                setSnap(wasm.entProbe(h.raw));
              }}
            >
              <span className="slot-top">
                <strong>#{h.index}</strong>
                <span className="slot-gen">g{h.gen}</span>
              </span>
              <span className="slot-status">{h.alive ? "ALIVE" : "STALE"}</span>
            </button>
          );
        })}
      </div>

      <div className="lab-controls">
        <button type="button" className="lab-btn is-primary" onClick={() => {
          const next = wasm.entSpawn();
          setSnap(next);
          const newest = next.handles[next.handles.length - 1];
          if (newest) setSelectedRaw(newest.raw);
        }}>
          Spawn
        </button>
        <button
          type="button"
          className="lab-btn"
          disabled={!activeHandle}
          onClick={() => {
            if (!activeHandle) return;
            setSnap(wasm.entDespawn(activeHandle.raw));
          }}
        >
          Despawn selected
        </button>
        <button
          type="button"
          className="lab-btn"
          disabled={!activeHandle}
          onClick={() => {
            if (!activeHandle) return;
            setSnap(wasm.entProbe(activeHandle.raw));
          }}
        >
          Check is_alive
        </button>
        <button type="button" className="lab-btn" onClick={() => {
          const next = wasm.entReset();
          setSnap(next);
          setSelectedRaw(next.handles[1]?.raw ?? next.handles[0]?.raw ?? "0");
        }}>
          Reset
        </button>
      </div>

      <div className="lab-log">{snap.last_probe}</div>
    </div>
  );
}
