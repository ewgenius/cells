import { useCallback, useState } from "react";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherRect, PALETTE } from "../components/dither.ts";
import type { ArchetypeDemoSnap, ArchetypeEntitySnap, DocsWasm } from "../wasm.ts";

interface ArchetypeLabProps {
  wasm: DocsWasm;
}

export function ArchetypeLab({ wasm }: ArchetypeLabProps) {
  const [tab, setTab] = useState<"table" | "sparse">("table");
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
  const sparseRows = snap.entities.filter((e) => e.has_overheat);
  const movedRow = snap.last_kind === "table" || snap.last_kind === "tag";

  const drawBackdrop = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    clearVoid(ctx, w, h);
    drawDitherRect(ctx, 0, 0, w, h, 0.14, 0.04, PALETTE.silver, 4);
  }, []);

  const code =
    tab === "sparse"
      ? `let c_overheat = w.register_component(cells.ComponentSpec {
    key: "overheat",
    storage: cells.StorageMode.Sparse,
    layout: cells.ColumnKind.Words,
})?`
      : `let c_hp = w.register_component(cells.ComponentSpec {
    key: "hp",
    storage: cells.StorageMode.Table,
    layout: cells.ColumnKind.Words,
})?
let c_active = w.register_component(cells.ComponentSpec {
    key: "active",
    storage: cells.StorageMode.Tag,
    layout: cells.ColumnKind.Tag,
})?`;

  return (
    <LabFrame
      tabs={[
        { id: "table", label: "TABLE / TAG" },
        { id: "sparse", label: "SPARSE" },
      ]}
      activeTab={tab}
      onTabChange={(id) => setTab(id as "table" | "sparse")}
      actions={[
        {
          label: "spawn",
          onClick: () => {
            const next = wasm.archSpawn();
            setSnap(next);
            const newest = next.entities[next.entities.length - 1];
            if (newest) setSelectedRaw(newest.raw);
          },
        },
        {
          label: "reset",
          onClick: () => {
            const next = wasm.archReset();
            setSnap(next);
            setSelectedRaw(next.entities[0]?.raw ?? "0");
          },
        },
      ]}
      prompt="components live in packed memory trays or a side sparse set."
      cue="select a unit and toggle components to watch row moves."
      status={{
        badge: `ROW MOVES: ${snap.row_moves}`,
        tone: movedRow ? "red" : snap.last_kind === "sparse" ? "ok" : "neutral",
        text: snap.last_event,
      }}
    >
      <div className="arch-stage-grid">
        <div className="tray-col">
          <div className="pane-cap">
            Archetype Trays ({snap.summary.archetypeCount})
          </div>
          {Array.from(groups.entries()).map(([label, rows]) => (
            <div key={label} className="tray-box">
              <div className="tray-bg">
                <DitherCanvas width={320} height={24} draw={drawBackdrop} />
              </div>
              <div className="tray-head">
                <span className="tray-sig">[{label}]</span>
                <span className="tray-cnt">{rows.length} row{rows.length === 1 ? "" : "s"}</span>
              </div>
              <div className="tray-rows">
                {rows.map((r) => {
                  const isSel = selected?.raw === r.raw;
                  const isMoved = movedRow && snap.last_moved_raw === r.raw;
                  return (
                    <button
                      key={r.raw}
                      type="button"
                      className={`tray-row ${isSel ? "is-selected" : ""} ${isMoved ? "is-moved" : ""}`}
                      onClick={() => setSelectedRaw(r.raw)}
                    >
                      <span className="tray-name">{r.label} #{r.index}</span>
                      {r.has_pos && <span className="tray-field">pos</span>}
                      {r.has_hp && <span className="tray-field">hp:{r.hp}</span>}
                      {r.has_active && <span className="tray-tag">active</span>}
                      {r.has_overheat && <span className="tray-wire-dot" title="In Sparse set" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="sparse-col">
          <div className="pane-cap">Side Index: Sparse (overheat)</div>
          <div className={`sparse-drawer ${tab === "sparse" ? "is-focus" : ""}`}>
            {sparseRows.length === 0 ? (
              <div className="sparse-empty">empty</div>
            ) : (
              sparseRows.map((r) => (
                <button
                  key={r.raw}
                  type="button"
                  className={`sparse-entry ${selected?.raw === r.raw ? "is-selected" : ""}`}
                  onClick={() => setSelectedRaw(r.raw)}
                >
                  <span>{r.label} #{r.index}</span>
                  <span className="sparse-val">overheat</span>
                </button>
              ))
            )}
            <div className="sparse-caption">
              toggling sparse never copies or moves archetype rows.
            </div>
          </div>

          {selected && (
            <div className="arch-toggle-box">
              <div className="pane-cap">Toggle on {selected.label} #{selected.index}</div>
              <div className="inline-toggles">
                <button
                  type="button"
                  className={`mini-toggle ${selected.has_pos ? "is-on" : ""}`}
                  onClick={() => setSnap(wasm.archToggle(selected.raw, 0))}
                >
                  pos (table)
                </button>
                <button
                  type="button"
                  className={`mini-toggle ${selected.has_hp ? "is-on" : ""}`}
                  onClick={() => setSnap(wasm.archToggle(selected.raw, 1))}
                >
                  hp (table)
                </button>
                <button
                  type="button"
                  className={`mini-toggle ${selected.has_active ? "is-on" : ""}`}
                  onClick={() => setSnap(wasm.archToggle(selected.raw, 2))}
                >
                  active (tag)
                </button>
                <button
                  type="button"
                  className={`mini-toggle is-crimson ${selected.has_overheat ? "is-on" : ""}`}
                  onClick={() => setSnap(wasm.archToggle(selected.raw, 3))}
                >
                  overheat (sparse)
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <LiveCode
        code={code}
        pills={
          tab === "sparse"
            ? [{ token: "StorageMode.Sparse", tone: "red" }]
            : [
                { token: "StorageMode.Table", tone: "red" },
                { token: "StorageMode.Tag", tone: "dim" },
              ]
        }
        annotations={
          tab === "sparse"
            ? { 3: "row moves: 0" }
            : movedRow
              ? { 3: `moved [${snap.last_from}] -> [${snap.last_to}]` }
              : {}
        }
      />
    </LabFrame>
  );
}
