import { useCallback, useState } from "react";
import { LabFrame } from "../components/LabFrame.tsx";
import { DitherCanvas } from "../components/DitherCanvas.tsx";
import { LiveCode } from "../components/LiveCode.tsx";
import { clearVoid, drawDitherBay, drawDitherSphere, drawDitherStarfield, PALETTE } from "../components/dither.ts";
import type { DocsWasm, EntityDemoSnap } from "../wasm.ts";

interface EntityLabProps {
  wasm: DocsWasm;
}

const STEP_LABELS = ["0 lock #1", "1 destroy #1", "2 dock medic", "3 fire probe"];

const STAGE_W = 540;
const STAGE_H = 208;

const BAY_XS = [148, 246, 344, 442];
const BAY_W = 78;
const BAY_H = 66;
const BAY_Y = 90;

export function EntityLab({ wasm }: EntityLabProps) {
  const [tab, setTab] = useState<"raw" | "gen">("gen");
  const [snap, setSnap] = useState<EntityDemoSnap>(() => wasm.entStep(3));

  const isRaw = tab === "raw";

  // Derive latest live handle occupying each bay index 0..3 during render.
  const bayOccupant = [0, 1, 2, 3].map((idx) => {
    const matches = snap.handles.filter((h) => h.index === idx);
    const live = matches.find((h) => h.alive);
    return live ?? matches[matches.length - 1] ?? null;
  });

  const drawScene = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      clearVoid(ctx, w, h);
      drawDitherStarfield(ctx, w, h, 101, 0.0022);
      // Homing probe hull on the left.
      drawDitherSphere(ctx, 56, 124, 22, PALETTE.ink, -0.5, -0.4, 2);
      // Four monochrome halftone docking bays.
      for (let i = 0; i < 4; i += 1) {
        const occ = bayOccupant[i];
        const occupied = Boolean(occ && occ.alive);
        const accent =
          i === 1 && snap.step === 3 && isRaw && occupied
            ? PALETTE.crimson
            : i === 1 && occ && occ.alive && occ.role === "hostile"
              ? PALETTE.crimson
              : PALETTE.ink;
        drawDitherBay(ctx, BAY_XS[i] - BAY_W / 2, BAY_Y, BAY_W, BAY_H, occupied, accent);
      }
    },
    [bayOccupant, isRaw, snap.step],
  );

  const lockedHandle = snap.handles.find((h) => h.raw === snap.locked_raw) ?? null;
  const bay1 = bayOccupant[1];
  const wrongHit = isRaw && snap.step === 3 && Boolean(bay1 && bay1.alive);
  const safeMiss = !isRaw && snap.step === 3 && snap.last_fire_blocked;

  const code = isRaw
    ? `let target_idx = 1 // raw slot index
w.despawn(hostile)
let medic = w.spawn() // reuses slot 1
fire_at(slot[target_idx])`
    : `let target = e1 // index 1, gen 1
w.despawn(e1)?
let medic = w.spawn() // index 1, gen 2
if w.is_alive(target) {
    fire_at(target)
}`;

  const status = wrongHit
    ? {
        badge: "WRONG TARGET",
        tone: "red" as const,
        text: "raw index 1 matched the newly docked medic. the old handle had no generation check.",
      }
    : safeMiss
      ? {
          badge: "STALE REJECTED",
          tone: "ok" as const,
          text: `w.is_alive(idx ${snap.locked_index}, gen ${snap.locked_gen}) returned false. medic in bay #1 (gen ${bay1?.gen ?? 2}) is untouched.`,
        }
      : {
          badge: `STEP ${snap.step}`,
          tone: "neutral" as const,
          text: snap.last_probe,
        };

  return (
    <LabFrame
      tabs={[
        { id: "raw", label: "RAW INDEX" },
        { id: "gen", label: "GENERATIONAL ID" },
      ]}
      activeTab={tab}
      onTabChange={(id) => setTab(id as "raw" | "gen")}
      actions={[
        { label: "replay", onClick: () => setSnap(wasm.entStep(3)) },
        { label: "reset", onClick: () => setSnap(wasm.entStep(0)) },
      ]}
      prompt="a homing probe locked onto bay #1."
      cue="step the timeline or compare raw index with generational id."
      status={status}
    >
      <div className="visual-wrap">
        <DitherCanvas
          width={STAGE_W}
          height={STAGE_H}
          draw={drawScene}
          ariaLabel="Docking bays and homing probe trajectory"
        />
        <svg className="wire-overlay" viewBox={`0 0 ${STAGE_W} ${STAGE_H}`} aria-hidden="true">
          <text x="56" y="164" textAnchor="middle" className="svg-cap">probe</text>
          <text x="56" y="176" textAnchor="middle" className="svg-sub">
            lock: #{snap.locked_index} g{snap.locked_gen}
          </text>

          {/* Trajectory curve from probe to bay #1 */}
          {snap.step === 0 && (
            <path
              d="M 78 120 C 135 50, 200 50, 246 88"
              fill="none"
              stroke={PALETTE.crimson}
              strokeWidth="1.5"
              strokeDasharray="4 3"
            />
          )}
          {wrongHit && (
            <>
              <path
                d="M 78 120 C 135 42, 195 42, 246 114"
                fill="none"
                stroke={PALETTE.crimsonBright}
                strokeWidth="2.2"
              />
              <circle cx="246" cy="123" r="20" fill="none" stroke={PALETTE.crimsonBright} strokeWidth="2" />
              <line x1="234" y1="111" x2="258" y2="135" stroke={PALETTE.crimsonBright} strokeWidth="2" />
              <line x1="258" y1="111" x2="234" y2="135" stroke={PALETTE.crimsonBright} strokeWidth="2" />
            </>
          )}
          {safeMiss && (
            <>
              <path
                d="M 78 118 C 114 68, 154 46, 192 46"
                fill="none"
                stroke={PALETTE.crimson}
                strokeWidth="1.8"
                strokeDasharray="5 3"
              />
              <circle cx="198" cy="46" r="6" fill="none" stroke={PALETTE.crimsonBright} strokeWidth="1.8" />
              <line x1="193" y1="41" x2="203" y2="51" stroke={PALETTE.crimsonBright} strokeWidth="1.5" />
              <line x1="203" y1="41" x2="193" y2="51" stroke={PALETTE.crimsonBright} strokeWidth="1.5" />
              <text x="198" y="29" textAnchor="middle" className="svg-red-cap">
                gen {snap.locked_gen} != {bay1?.gen ?? 2}
              </text>
            </>
          )}

          {/* Bay labels */}
          {BAY_XS.map((bx, i) => {
            const occ = bayOccupant[i];
            const alive = Boolean(occ && occ.alive);
            return (
              <g
                key={i}
                className="svg-click"
                onClick={() => {
                  if (occ) setSnap(wasm.entProbe(occ.raw));
                }}
              >
                <text x={bx} y={BAY_Y - 12} textAnchor="middle" className={i === 1 && (wrongHit || safeMiss) ? "svg-red-cap" : "svg-cap"}>
                  bay #{i}: {alive ? occ?.role : "empty"}
                </text>
                <text x={bx} y={BAY_Y + BAY_H + 16} textAnchor="middle" className="svg-sub">
                  {occ ? `g${occ.gen} ${alive ? "alive" : "stale"}` : "free"}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Horizontal red-dot timeline rail */}
      <div className="timeline-rail" role="group" aria-label="Scenario steps">
        <div className="timeline-track" />
        <div
          className="timeline-fill"
          style={{ width: `${(snap.step / 3) * 100}%` }}
        />
        {STEP_LABELS.map((label, idx) => (
          <button
            key={label}
            type="button"
            className={`timeline-dot-btn ${snap.step === idx ? "is-current" : snap.step > idx ? "is-past" : ""}`}
            onClick={() => setSnap(wasm.entStep(idx))}
          >
            <span className="timeline-dot" />
            <span className="timeline-lbl">{label}</span>
          </button>
        ))}
      </div>

      {!isRaw && lockedHandle && (
        <div className="bit-strip-v2" aria-label="64-bit EntityId layout">
          <div className="bit-cell">
            <span className="bit-k">flags (4b)</span>
            <span className="bit-v">{lockedHandle.flags}</span>
          </div>
          <div className="bit-cell is-accent">
            <span className="bit-k">generation (28b)</span>
            <span className="bit-v">{lockedHandle.gen}</span>
          </div>
          <div className="bit-cell">
            <span className="bit-k">index (32b)</span>
            <span className="bit-v">{lockedHandle.index}</span>
          </div>
          <div className="bit-cell">
            <span className="bit-k">raw u64</span>
            <span className="bit-v">{lockedHandle.hex}</span>
          </div>
        </div>
      )}

      <LiveCode
        code={code}
        pills={
          wrongHit
            ? [{ token: "slot[target_idx]", tone: "red" }]
            : safeMiss
              ? [{ token: "w.is_alive(target)", tone: "red" }]
              : []
        }
        annotations={
          wrongHit
            ? { 4: "hits friendly medic" }
            : safeMiss
              ? { 4: `false (gen ${snap.locked_gen} != ${bay1?.gen ?? 2})` }
              : {}
        }
      />
    </LabFrame>
  );
}
