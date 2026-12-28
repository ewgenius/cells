import { useState } from "react";
import type { ArchetypeDemoSnap, ArchetypeEntitySnap, DocsWasm } from "../wasm.ts";

interface ArchetypeLabProps {
  wasm: DocsWasm;
}

export function ArchetypeLab({ wasm }: ArchetypeLabProps) {
  const [snap, setSnap] = useState<ArchetypeDemoSnap>(() => wasm.archSnap());
  const [selectedRaw, setSelectedRaw] = useState<string>(() => snap.entities[0]?.raw ?? "0");

  const selected = snap.entities.find((e) => e.raw === selectedRaw) ?? snap.entities[0] ?? null;

  // Group entities by archetype signature during render.
  const groups = new Map<string, ArchetypeEntitySnap[]>();
  for (const e of snap.entities) {
    const list = groups.get(e.arch_label) ?? [];
    list.push(e);
    groups.set(e.arch_label, list);
  }
  const sparseSelected = snap.entities.filter((e) => e.has_selected);

  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-badge">LIVE WASM</span>
        <span className="lab-title">Archetype rows vs Sparse attachment</span>
        <span className="lab-stat">
          {snap.summary.liveCount} entities / {snap.summary.archetypeCount} archetypes
        </span>
      </div>

      <div className="arch-grid">
        <div className="arch-tables">
          {Array.from(groups.entries()).map(([label, rows]) => (
            <div key={label} className="arch-table">
              <div className="arch-table-head">
                <span className="arch-name">[{label}]</span>
                <span className="arch-count">{rows.length} row{rows.length === 1 ? "" : "s"}</span>
              </div>
              <div className="arch-rows">
                {rows.map((r) => (
                  <button
                    key={r.raw}
                    type="button"
                    className={`arch-row ${selected?.raw === r.raw ? "is-selected" : ""}`}
                    onClick={() => setSelectedRaw(r.raw)}
                  >
                    <span className="arch-eid">#{r.index}</span>
                    {r.has_pos && <span className="arch-col">pos({Math.round(r.x)},{Math.round(r.y)})</span>}
                    {r.has_hp && <span className="arch-col">hp({r.hp})</span>}
                    {r.has_active && <span className="arch-tag">active</span>}
                    {r.has_selected && <span className="arch-sparse-dot" title="In Sparse set">S</span>}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="sparse-panel">
          <div className="arch-table-head">
            <span className="arch-name">Sparse: selected</span>
            <span className="arch-count">{sparseSelected.length}</span>
          </div>
          {sparseSelected.length === 0 ? (
            <div className="sparse-empty">No entries</div>
          ) : (
            <div className="sparse-list">
              {sparseSelected.map((r) => (
                <button
                  key={r.raw}
                  type="button"
                  className={`sparse-pill ${selected?.raw === r.raw ? "is-selected" : ""}`}
                  onClick={() => setSelectedRaw(r.raw)}
                >
                  #{r.index} -&gt; 1
                </button>
              ))}
            </div>
          )}
          <div className="sparse-note">
            Toggling Sparse does not move the entity row.
          </div>
        </div>
      </div>

      <div className="lab-controls">
        <span className="lab-ctl-label">
          {selected ? `Entity #${selected.index}:` : "Select entity"}
        </span>
        <button
          type="button"
          className={`lab-chip ${selected?.has_pos ? "is-on" : ""}`}
          disabled={!selected}
          onClick={() => selected && setSnap(wasm.archToggle(selected.raw, 0))}
        >
          pos (Table)
        </button>
        <button
          type="button"
          className={`lab-chip ${selected?.has_hp ? "is-on" : ""}`}
          disabled={!selected}
          onClick={() => selected && setSnap(wasm.archToggle(selected.raw, 1))}
        >
          hp (Table)
        </button>
        <button
          type="button"
          className={`lab-chip ${selected?.has_active ? "is-on" : ""}`}
          disabled={!selected}
          onClick={() => selected && setSnap(wasm.archToggle(selected.raw, 2))}
        >
          active (Tag)
        </button>
        <button
          type="button"
          className={`lab-chip is-sparse ${selected?.has_selected ? "is-on" : ""}`}
          disabled={!selected}
          onClick={() => selected && setSnap(wasm.archToggle(selected.raw, 3))}
        >
          selected (Sparse)
        </button>
      </div>

      <div className="lab-controls">
        <button type="button" className="lab-btn is-primary" onClick={() => {
          const next = wasm.archSpawn();
          setSnap(next);
          const newest = next.entities[next.entities.length - 1];
          if (newest) setSelectedRaw(newest.raw);
        }}>
          Spawn
        </button>
        <button
          type="button"
          className="lab-btn"
          disabled={!selected}
          onClick={() => {
            if (!selected) return;
            const next = wasm.archDespawn(selected.raw);
            setSnap(next);
            setSelectedRaw(next.entities[0]?.raw ?? "0");
          }}
        >
          Despawn
        </button>
        <button type="button" className="lab-btn" onClick={() => {
          const next = wasm.archReset();
          setSnap(next);
          setSelectedRaw(next.entities[0]?.raw ?? "0");
        }}>
          Reset
        </button>
      </div>

      <div className="lab-log">{snap.last_event}</div>
    </div>
  );
}
