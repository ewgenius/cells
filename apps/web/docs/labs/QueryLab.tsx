import { useState } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import type { DocsWasm, QueryDemoSnap, QueryFilterState } from "../wasm.ts";

interface QueryLabProps {
  wasm: DocsWasm;
}

const DEFAULT_FILTER: QueryFilterState = {
  withActive: true,
  withoutDead: true,
  withShield: false,
  changedOnly: false,
};

export function QueryLab({ wasm }: QueryLabProps) {
  const [filter, setFilter] = useState<QueryFilterState>(DEFAULT_FILTER);
  const [running, setRunning] = useState(false);
  const [snap, setSnap] = useState<QueryDemoSnap>(() => wasm.querySnap(DEFAULT_FILTER));
  const [clickMode, setClickMode] = useState<"active" | "dead" | "shield" | "mutate">("mutate");

  useStepLoop(running, (dt) => {
    setSnap(wasm.queryStep(dt, filter));
  });

  const updateFilter = (patch: Partial<QueryFilterState>) => {
    const next = { ...filter, ...patch };
    setFilter(next);
    setSnap(wasm.querySnap(next));
  };

  const handleEntityClick = (raw: string) => {
    if (clickMode === "mutate") {
      setSnap(wasm.queryMutate(raw, filter));
    } else if (clickMode === "active") {
      setSnap(wasm.queryToggle(raw, 0, filter));
    } else if (clickMode === "dead") {
      setSnap(wasm.queryToggle(raw, 1, filter));
    } else {
      setSnap(wasm.queryToggle(raw, 2, filter));
    }
  };

  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-badge">LIVE WASM</span>
        <span className="lab-title">QueryFilter matching and change ticks</span>
        <span className="lab-stat">
          {snap.matched_count}/{snap.entities.length} matched / tick {snap.tick}
        </span>
      </div>

      <div className="lab-controls">
        <span className="lab-ctl-label">Filter:</span>
        <button
          type="button"
          className={`lab-chip ${filter.withActive ? "is-on" : ""}`}
          onClick={() => updateFilter({ withActive: !filter.withActive })}
        >
          with: active
        </button>
        <button
          type="button"
          className={`lab-chip ${filter.withoutDead ? "is-on" : ""}`}
          onClick={() => updateFilter({ withoutDead: !filter.withoutDead })}
        >
          without: dead
        </button>
        <button
          type="button"
          className={`lab-chip is-sparse ${filter.withShield ? "is-on" : ""}`}
          onClick={() => updateFilter({ withShield: !filter.withShield })}
        >
          with: shield (Sparse)
        </button>
        <button
          type="button"
          className={`lab-chip ${filter.changedOnly ? "is-on" : ""}`}
          onClick={() => updateFilter({ changedOnly: !filter.changedOnly })}
        >
          changed_since({snap.since_tick})
        </button>
      </div>

      <svg className="lab-svg" viewBox="0 0 400 220" role="img" aria-label="Query filter arena">
        <defs>
          <pattern id="qgrid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="rgba(255,68,84,0.08)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="400" height="220" fill="url(#qgrid)" />
        {snap.entities.map((e) => (
          <g
            key={e.raw}
            transform={`translate(${e.x}, ${e.y})`}
            className="svg-entity"
            onClick={() => handleEntityClick(e.raw)}
          >
            {e.matched && (
              <circle r="14" fill="rgba(255,53,71,0.16)" stroke="rgba(255,92,108,0.65)" strokeWidth="1.2" />
            )}
            {e.shield && (
              <circle r="17" fill="none" stroke="rgba(245,200,82,0.7)" strokeWidth="1.2" strokeDasharray="3 2" />
            )}
            <circle
              r="8.5"
              fill={e.dead ? "#2a1216" : e.matched ? "#ff3547" : "#442026"}
              stroke={e.active ? "#ffd6da" : "rgba(255,178,186,0.3)"}
              strokeWidth={e.active ? 1.5 : 1}
            />
            <text y="3" textAnchor="middle" className="svg-eid">
              {e.index}
            </text>
          </g>
        ))}
      </svg>

      <div className="lab-controls">
        <button type="button" className={`lab-btn ${running ? "" : "is-primary"}`} onClick={() => setRunning((v) => !v)}>
          {running ? "Pause" : "Play"}
        </button>
        <button type="button" className="lab-btn" onClick={() => setSnap(wasm.queryStep(0.032, filter))}>
          Step tick
        </button>
        <button type="button" className="lab-btn" onClick={() => {
          setRunning(false);
          setSnap(wasm.queryReset(filter));
        }}>
          Reset
        </button>
        <span className="lab-spacer" />
        <span className="lab-ctl-label">Click entity:</span>
        {(["mutate", "active", "dead", "shield"] as const).map((m) => (
          <button
            key={m}
            type="button"
            className={`lab-chip is-small ${clickMode === m ? "is-on" : ""}`}
            onClick={() => setClickMode(m)}
          >
            {m}
          </button>
        ))}
      </div>

      <div className="lab-log">
        Solid red circles match the filter. Gold dashed rings hold Sparse <code>shield</code>.
      </div>
    </div>
  );
}
