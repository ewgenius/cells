import { useCallback, useState } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherDish, drawDitherStarfield, PALETTE } from "../components/dither.ts";
import type { DocsWasm, QueryDemoSnap, QueryFilterState } from "../wasm.ts";

interface QueryLabProps {
  wasm: DocsWasm;
}

type QueryPreset = "active" | "shield" | "changed";

const PRESET_FILTERS: Record<QueryPreset, QueryFilterState> = {
  active: { withActive: true, withoutDead: true, withShield: false, changedOnly: false },
  shield: { withActive: false, withoutDead: true, withShield: true, changedOnly: false },
  changed: { withActive: false, withoutDead: false, withShield: false, changedOnly: true },
};

const DISH_W = 400;
const DISH_H = 220;

export function QueryLab({ wasm }: QueryLabProps) {
  const [preset, setPreset] = useState<QueryPreset>("active");
  const [running, setRunning] = useState(false);
  const filter = PRESET_FILTERS[preset];
  const [snap, setSnap] = useState<QueryDemoSnap>(() => wasm.querySnap(filter));

  useStepLoop(running, (dt) => {
    setSnap(wasm.queryStep(dt, filter));
  });

  const switchPreset = (next: QueryPreset) => {
    setPreset(next);
    setSnap(wasm.querySnap(PRESET_FILTERS[next]));
  };

  const drawDish = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    clearVoid(ctx, w, h);
    drawDitherStarfield(ctx, w, h, 303, 0.0014);
    drawDitherDish(ctx, w / 2, h / 2, 96, 2);
  }, []);

  const code =
    preset === "active"
      ? `let q = w.register_query(cells.QueryFilter {
    with_comps: [c_active],
    without_comps: [c_dead],
})?`
      : preset === "shield"
        ? `let q = w.register_query(cells.QueryFilter {
    with_comps: [c_shield], // Sparse
    without_comps: [c_dead],
})?`
        : `let q = w.register_query(cells.QueryFilter {
    changed_since: .Some(${snap.since_tick}u64),
})?`;

  const mutated = snap.entities.find((e) => e.raw === snap.last_mutated_raw) ?? null;

  return (
    <LabFrame
      tabs={[
        { id: "active", label: "ACTIVE" },
        { id: "shield", label: "SPARSE SHIELD" },
        { id: "changed", label: "CHANGED ONLY" },
      ]}
      activeTab={preset}
      onTabChange={(id) => switchPreset(id as QueryPreset)}
      actions={[
        { label: running ? "pause" : "play", active: running, onClick: () => setRunning((v) => !v) },
        { label: "step", onClick: () => setSnap(wasm.queryStep(0.032, filter)) },
        {
          label: "reset",
          onClick: () => {
            setRunning(false);
            setSnap(wasm.queryReset(filter));
          },
        },
      ]}
      prompt="a microscope query reticles matching cells."
      cue="click any cell to mutate it, then switch to changed only."
      status={{
        badge: `${snap.matched_count}/${snap.entities.length} MATCHED`,
        tone: snap.matched_count > 0 ? "red" : "neutral",
        text: `world tick ${snap.tick}. click a cell to stamp changed_tick = ${snap.tick + 1}.`,
      }}
    >
      <div className="split-stage">
        <div className="visual-wrap is-compact">
          <DitherCanvas width={DISH_W} height={DISH_H} draw={drawDish} ariaLabel="Microscope dish query arena" />
          <svg className="wire-overlay" viewBox={`0 0 ${DISH_W} ${DISH_H}`}>
            <line x1="200" y1="16" x2="200" y2="204" stroke="rgba(255,255,255,0.06)" strokeDasharray="3 4" />
            <line x1="104" y1="110" x2="296" y2="110" stroke="rgba(255,255,255,0.06)" strokeDasharray="3 4" />

            {snap.entities.map((e) => {
              // Map 400x220 arena into dish coordinates.
              const dx = 200 + (e.x - 200) * 0.44;
              const dy = 110 + (e.y - 110) * 0.68;
              return (
                <g
                  key={e.raw}
                  transform={`translate(${dx}, ${dy})`}
                  className="svg-click"
                  onClick={() => setSnap(wasm.queryMutate(e.raw, filter))}
                >
                  {e.matched && (
                    <g>
                      <circle r="13" fill="none" stroke={PALETTE.crimsonBright} strokeWidth="1.4" />
                      <line x1="-17" y1="0" x2="-9" y2="0" stroke={PALETTE.crimsonBright} strokeWidth="1.2" />
                      <line x1="9" y1="0" x2="17" y2="0" stroke={PALETTE.crimsonBright} strokeWidth="1.2" />
                      <line x1="0" y1="-17" x2="0" y2="-9" stroke={PALETTE.crimsonBright} strokeWidth="1.2" />
                      <line x1="0" y1="9" x2="0" y2="17" stroke={PALETTE.crimsonBright} strokeWidth="1.2" />
                    </g>
                  )}
                  {e.shield && (
                    <circle r="10" fill="none" stroke={PALETTE.silver} strokeWidth="1" strokeDasharray="2 2" />
                  )}
                  <circle
                    r="6.5"
                    fill={e.dead ? "#1c1c22" : e.matched ? PALETTE.crimson : "#666670"}
                    stroke={e.active ? PALETTE.ink : "#3a3a42"}
                    strokeWidth={1.1}
                  />
                  <text y="2.8" textAnchor="middle" className="svg-eid">
                    {e.index}
                  </text>
                </g>
              );
            })}

            {preset === "changed" && mutated && (
              <text x="16" y="24" className="svg-red-cap">
                last poked: cell #{mutated.index}
              </text>
            )}
          </svg>
        </div>

        <LiveCode
          code={code}
          pills={
            preset === "changed"
              ? [{ token: `changed_since: .Some(${snap.since_tick}u64)`, tone: "red" }]
              : preset === "shield"
                ? [{ token: "[c_shield]", tone: "red" }]
                : [{ token: "[c_active]", tone: "red" }]
          }
          annotations={
            preset === "changed" && mutated
              ? { 2: `matches #${mutated.index}` }
              : {}
          }
        />
      </div>
    </LabFrame>
  );
}
