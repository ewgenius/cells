import { useReducer } from "react";
import { useStepLoop } from "../useDocsWasm.ts";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardMode, LabCardOutcome } from "../components/LabCard.tsx";
import type { DocsWasm, QueryDemoSnap, QueryEntitySnap, QueryFilterState } from "../wasm.ts";
import "./QueryLab.css";

interface QueryLabProps {
  wasm: DocsWasm;
}

type LensId = "visible" | "xray" | "thermal";

const LENS_MODES: LabCardMode[] = [
  { id: "visible", label: "Visible" },
  { id: "xray", label: "X-Ray · Shield" },
  { id: "thermal", label: "Thermal · Changed" },
];

const LENS_FILTERS: Record<LensId, QueryFilterState> = {
  visible: { withActive: true, withoutDead: true, withShield: false, changedOnly: false },
  xray: { withActive: false, withoutDead: false, withShield: true, changedOnly: false },
  thermal: { withActive: false, withoutDead: false, withShield: false, changedOnly: true },
};

const LENS_LABELS: Record<LensId, string> = {
  visible: "Daylight",
  xray: "Sparse X-Ray",
  thermal: "Change Tick",
};

const STAGE_W = 420;
const STAGE_H = 230;

interface LabState {
  lens: LensId;
  running: boolean;
  snap: QueryDemoSnap;
  pokeSeq: number;
  lastPokeRaw: string;
}

type LabAction =
  | { type: "lens_changed"; lens: LensId; snap: QueryDemoSnap }
  | { type: "stepped"; snap: QueryDemoSnap }
  | { type: "poked"; raw: string; snap: QueryDemoSnap }
  | { type: "toggled_run" }
  | { type: "reset"; snap: QueryDemoSnap };

function assertNever(x: never): never {
  throw new Error(`Unhandled QueryLab action: ${JSON.stringify(x)}`);
}

function labReducer(state: LabState, action: LabAction): LabState {
  switch (action.type) {
    case "lens_changed":
      return {
        ...state,
        lens: action.lens,
        // Pause automatic stepping in Thermal mode so a poked walker stays isolated.
        running: action.lens === "thermal" ? false : true,
        snap: action.snap,
      };
    case "stepped":
      return { ...state, snap: action.snap };
    case "poked":
      return {
        ...state,
        snap: action.snap,
        pokeSeq: state.pokeSeq + 1,
        lastPokeRaw: action.raw,
      };
    case "toggled_run":
      return { ...state, running: !state.running };
    case "reset":
      return {
        lens: state.lens,
        running: state.lens !== "thermal",
        snap: action.snap,
        pokeSeq: 0,
        lastPokeRaw: "",
      };
    default:
      return assertNever(action);
  }
}

interface TileSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  tone: 0 | 1;
}

const PAVING_TILES: TileSpec[] = (() => {
  const tiles: TileSpec[] = [];
  const startX = 24;
  const startY = 20;
  const tileW = 46;
  const tileH = 30;
  const gap = 4;
  for (let row = 0; row < 6; row += 1) {
    const offset = row % 2 === 1 ? -18 : 0;
    for (let col = 0; col < 9; col += 1) {
      const x = startX + col * (tileW + gap) + offset;
      const y = startY + row * (tileH + gap);
      const tone: 0 | 1 = (row * 3 + col * 5) % 4 === 0 ? 1 : 0;
      tiles.push({ x, y, w: tileW, h: tileH, tone });
    }
  }
  return tiles;
})();

interface LensPalette {
  outerBg: string;
  wallStroke: string;
  floorTop: string;
  floorBottom: string;
  tileA: string;
  tileB: string;
  tileStroke: string;
  bracket: string;
  reticle: string;
  foliageDark: string;
  foliageMid: string;
  foliageLight: string;
  fountainRim: string;
  fountainWater: string;
  fountainRing: string;
  shadow: string;
  meta: string;
}

const PALETTES: Record<LensId, LensPalette> = {
  visible: {
    outerBg: "#161b26",
    wallStroke: "rgba(255, 255, 255, 0.14)",
    floorTop: "#2b3344",
    floorBottom: "#212838",
    tileA: "#313b4f",
    tileB: "#364156",
    tileStroke: "rgba(255, 255, 255, 0.055)",
    bracket: "rgba(242, 84, 91, 0.62)",
    reticle: "rgba(242, 244, 248, 0.08)",
    foliageDark: "#25574a",
    foliageMid: "#347866",
    foliageLight: "#4ea38c",
    fountainRim: "#4d5973",
    fountainWater: "#2e6ca8",
    fountainRing: "#7cbaff",
    shadow: "rgba(9, 12, 18, 0.48)",
    meta: "rgba(242, 244, 248, 0.24)",
  },
  xray: {
    outerBg: "#070f21",
    wallStroke: "rgba(124, 186, 255, 0.24)",
    floorTop: "#0e1d3b",
    floorBottom: "#0a152c",
    tileA: "#112447",
    tileB: "#142a52",
    tileStroke: "rgba(95, 168, 255, 0.11)",
    bracket: "rgba(244, 185, 66, 0.72)",
    reticle: "rgba(95, 168, 255, 0.14)",
    foliageDark: "#0f2347",
    foliageMid: "#142d57",
    foliageLight: "#1c3c6e",
    fountainRim: "#1a3560",
    fountainWater: "#10284c",
    fountainRing: "#5fa8ff",
    shadow: "rgba(3, 8, 18, 0.55)",
    meta: "rgba(124, 186, 255, 0.34)",
  },
  thermal: {
    outerBg: "#081424",
    wallStroke: "rgba(62, 201, 167, 0.24)",
    floorTop: "#0f223d",
    floorBottom: "#0c1a2e",
    tileA: "#142a48",
    tileB: "#1b3b64",
    tileStroke: "rgba(62, 201, 167, 0.08)",
    bracket: "rgba(62, 201, 167, 0.68)",
    reticle: "rgba(62, 201, 167, 0.13)",
    foliageDark: "#0e2640",
    foliageMid: "#153659",
    foliageLight: "#1e4b73",
    fountainRim: "#1d3d66",
    fountainWater: "#13475e",
    fountainRing: "#3ec9a7",
    shadow: "rgba(4, 10, 20, 0.52)",
    meta: "rgba(155, 234, 219, 0.32)",
  },
};

function mapWalkerCoords(x: number, y: number): { sx: number; sy: number } {
  // WASM arena runs x in [18, 382], y in [18, 202].
  const nx = Math.min(1, Math.max(0, (x - 18) / (382 - 18)));
  const ny = Math.min(1, Math.max(0, (y - 18) / (202 - 18)));
  return {
    sx: 50 + nx * 320,
    sy: 44 + ny * 144,
  };
}

function getHotLabelPos(sx: number, sy: number): { x: number; y: number } {
  const lx = sx > 325 ? -34 : sx < 95 ? 34 : 0;
  const ly = sy < 68 ? 22 : -21;
  return { x: lx, y: ly };
}

function buildSnippet(lens: LensId, sinceTick: number): {
  code: string;
  highlightLine: number;
  note: string;
} {
  if (lens === "visible") {
    return {
      code: `let q = w.register_query(cells.QueryFilter {
    with_comps: [c_active],
    without_comps: [c_dead], // skip napping
})?`,
      highlightLine: 3,
      note: "Daylight lens keeps active walkers in view and skips any entity tagged with c_dead.",
    };
  }
  if (lens === "xray") {
    return {
      code: `let q = w.register_query(cells.QueryFilter {
    with_comps: [c_shield], // Sparse storage
    without_comps: [],
})?`,
      highlightLine: 2,
      note: "X-Ray jumps straight to the Sparse c_shield set, lighting up shielded walkers even while napping.",
    };
  }
  return {
    code: `let q = w.register_query(cells.QueryFilter {
    changed_since: .Some(${sinceTick}u64),
})?`,
    highlightLine: 2,
    note: "Thermal lens matches only entities stamped with a write tick at or after since_tick.",
  };
}

function buildOutcome(
  lens: LensId,
  snap: QueryDemoSnap,
  running: boolean,
  mutated: QueryEntitySnap | null,
): LabCardOutcome {
  if (lens === "visible") {
    return {
      badge: `${snap.matched_count} in view`,
      tone: "coral",
      text: `Showing active, awake walkers at tick ${snap.tick}. Napping walkers show Zzz and stay excluded.`,
    };
  }
  if (lens === "xray") {
    return {
      badge: `${snap.matched_count} shielded`,
      tone: "amber",
      text: `Sparse lookup finds all ${snap.matched_count} walkers carrying c_shield (including napping ones).`,
    };
  }
  if (running) {
    return {
      badge: `${snap.matched_count} hot`,
      tone: "teal",
      text: `Simulation running at tick ${snap.tick}: every moving walker writes pos and glows warm.`,
    };
  }
  if (mutated && mutated.matched) {
    return {
      badge: `HOT #${mutated.index}`,
      tone: "coral",
      text: `Poked walker #${mutated.index} at tick ${snap.tick}. Only entities modified at or after tick ${snap.since_tick} glow warm.`,
    };
  }
  return {
    badge: `${snap.matched_count} hot`,
    tone: "teal",
    text: `Paused at tick ${snap.tick}. Click any walker to stamp it HOT, or press Play to watch movers warm up.`,
  };
}

function renderShieldBadge(x: number, y: number, active: boolean, lens: LensId) {
  const fill =
    lens === "xray"
      ? active
        ? "#f4b942"
        : "#4c6894"
      : lens === "thermal"
        ? active
          ? "#ffd166"
          : "#356699"
        : "#cbd5e1";
  const stroke =
    lens === "xray"
      ? "#fff3c4"
      : lens === "thermal"
        ? "#0c1a2e"
        : "#1e293b";
  return (
    <g transform={`translate(${x}, ${y})`}>
      <path
        d="M0 -4.8 L4.1 -3.2 L3.7 1.1 Q2.5 3.6 0 4.9 Q-2.5 3.6 -3.7 1.1 L-4.1 -3.2 Z"
        fill={fill}
        stroke={stroke}
        strokeWidth="0.95"
      />
      <path d="M0 -3.2 V3.3" stroke="rgba(255,255,255,0.42)" strokeWidth="0.7" />
    </g>
  );
}

export function QueryLab({ wasm }: QueryLabProps) {
  const [state, dispatch] = useReducer(labReducer, undefined, () => {
    const initialLens: LensId = "visible";
    return {
      lens: initialLens,
      running: true,
      snap: wasm.querySnap(LENS_FILTERS[initialLens]),
      pokeSeq: 0,
      lastPokeRaw: "",
    };
  });

  const filter = LENS_FILTERS[state.lens];
  const palette = PALETTES[state.lens];
  const mutated =
    state.snap.entities.find((e) => e.raw === state.snap.last_mutated_raw) ?? null;

  useStepLoop(state.running, (dt) => {
    dispatch({ type: "stepped", snap: wasm.queryStep(dt, filter) });
  });

  const handleModeChange = (id: string) => {
    const nextLens = id as LensId;
    if (nextLens === state.lens) return;
    dispatch({
      type: "lens_changed",
      lens: nextLens,
      snap: wasm.querySnap(LENS_FILTERS[nextLens]),
    });
  };

  const handlePoke = (raw: string) => {
    dispatch({
      type: "poked",
      raw,
      snap: wasm.queryMutate(raw, filter),
    });
  };

  const handleReset = () => {
    dispatch({
      type: "reset",
      snap: wasm.queryReset(filter),
    });
  };

  const snippet = buildSnippet(state.lens, state.snap.since_tick);
  const outcome = buildOutcome(state.lens, state.snap, state.running, mutated);

  return (
    <LabCard
      eyebrow="Lab 03"
      title="Courtyard Camera Lenses"
      goal="Switch camera lenses to run different QueryFilter rules over the same 14 walkers in the courtyard."
      modes={LENS_MODES}
      activeMode={state.lens}
      onModeChange={handleModeChange}
      onReset={handleReset}
      controls={
        <>
          <button
            type="button"
            className={state.running ? "cta-btn" : "cta-btn is-primary"}
            onClick={() => dispatch({ type: "toggled_run" })}
          >
            {state.running ? (
              <>
                <svg className="qry-play-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <rect x="2" y="1.5" width="3" height="9" rx="0.8" fill="currentColor" />
                  <rect x="7" y="1.5" width="3" height="9" rx="0.8" fill="currentColor" />
                </svg>
                <span>Pause</span>
              </>
            ) : (
              <>
                <svg className="qry-play-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2.5 1.6 L10.2 6 L2.5 10.4 Z" fill="currentColor" />
                </svg>
                <span>Play</span>
              </>
            )}
          </button>
          <span className="qry-live-hint">
            {state.running
              ? "Walkers move live via set_pos2 each tick."
              : "Clock paused so you can inspect individual change ticks."}
          </span>
        </>
      }
      outcome={outcome}
      code={snippet.code}
      codeLang="blood"
      codeHighlightLine={snippet.highlightLine}
      codeNote={snippet.note}
    >
      <div className={`qry-stage is-${state.lens}`}>
        <svg
          className="qry-svg"
          viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
          role="img"
          aria-label={`Courtyard camera lens showing ${state.snap.matched_count} of ${state.snap.entities.length} walkers matching ${LENS_LABELS[state.lens]} filter`}
        >
          <defs>
            <linearGradient id="qry-floor-grad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor={palette.floorTop} />
              <stop offset="100%" stopColor={palette.floorBottom} />
            </linearGradient>

            <radialGradient id="qry-sun-wash" cx="22%" cy="18%" r="65%">
              <stop
                offset="0%"
                stopColor={
                  state.lens === "visible"
                    ? "rgba(244, 185, 66, 0.14)"
                    : state.lens === "xray"
                      ? "rgba(95, 168, 255, 0.16)"
                      : "rgba(62, 201, 167, 0.11)"
                }
              />
              <stop offset="100%" stopColor="rgba(0, 0, 0, 0)" />
            </radialGradient>

            <radialGradient id="qry-heat-core" cx="45%" cy="40%" r="62%">
              <stop offset="0%" stopColor="#fff0a6" />
              <stop offset="48%" stopColor="#f4b942" />
              <stop offset="100%" stopColor="#f2545b" />
            </radialGradient>

            <radialGradient id="qry-heat-halo" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="rgba(242, 84, 91, 0.52)" />
              <stop offset="55%" stopColor="rgba(244, 185, 66, 0.18)" />
              <stop offset="100%" stopColor="rgba(242, 84, 91, 0)" />
            </radialGradient>

            <radialGradient id="qry-amber-halo" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="rgba(244, 185, 66, 0.42)" />
              <stop offset="100%" stopColor="rgba(244, 185, 66, 0)" />
            </radialGradient>

            <clipPath id="qry-floor-clip">
              <rect x="24" y="20" width="372" height="190" rx="18" />
            </clipPath>
          </defs>

          {/* Outer parapet backdrop */}
          <rect className="qry-paving-bg" x="0" y="0" width={STAGE_W} height={STAGE_H} fill={palette.outerBg} />

          {/* Courtyard stone floor */}
          <rect
            className="qry-courtyard-wall"
            x="24"
            y="20"
            width="372"
            height="190"
            rx="18"
            fill="url(#qry-floor-grad)"
            stroke={palette.wallStroke}
            strokeWidth="1.4"
          />

          {/* Rounded stone paving tiles clipped to courtyard */}
          <g clipPath="url(#qry-floor-clip)">
            {PAVING_TILES.map((t, idx) => (
              <rect
                key={idx}
                className="qry-tile"
                x={t.x}
                y={t.y}
                width={t.w}
                height={t.h}
                rx="6"
                fill={t.tone === 1 ? palette.tileB : palette.tileA}
                stroke={palette.tileStroke}
                strokeWidth="1"
              />
            ))}

            {/* Subtle lighting wash */}
            <rect x="24" y="20" width="372" height="190" fill="url(#qry-sun-wash)" />

            {/* Subtle X-Ray film registration marks */}
            {state.lens === "xray" && (
              <g opacity="0.28" stroke="#7cbaff" strokeWidth="1">
                <line x1="28" y1="62" x2="36" y2="62" />
                <line x1="28" y1="115" x2="40" y2="115" />
                <line x1="28" y1="168" x2="36" y2="168" />
                <line x1="384" y1="62" x2="392" y2="62" />
                <line x1="380" y1="115" x2="392" y2="115" />
                <line x1="384" y1="168" x2="392" y2="168" />
              </g>
            )}

            {/* Corner accent: olive/cypress tree (top-left) */}
            <g transform="translate(38, 38)" opacity={state.lens === "visible" ? 0.92 : 0.45}>
              <circle cx="4" cy="6" r="18" fill={palette.shadow} />
              <circle className="qry-foliage" cx="0" cy="0" r="17" fill={palette.foliageDark} />
              <circle className="qry-foliage" cx="-5" cy="-4" r="11" fill={palette.foliageMid} />
              <circle className="qry-foliage" cx="6" cy="-5" r="8" fill={palette.foliageMid} />
              <circle className="qry-foliage" cx="-3" cy="-7" r="5" fill={palette.foliageLight} />
            </g>

            {/* Corner accent: terracotta shrub planter (top-right) */}
            <g transform="translate(384, 38)" opacity={state.lens === "visible" ? 0.86 : 0.4}>
              <circle cx="2" cy="4" r="10.5" fill={palette.shadow} />
              <circle
                className="qry-foliage"
                cx="0"
                cy="0"
                r="10"
                fill={state.lens === "visible" ? "#7e4b3c" : palette.fountainRim}
              />
              <circle className="qry-foliage" cx="0" cy="0" r="7.5" fill={palette.foliageMid} />
              <circle className="qry-foliage" cx="-2" cy="-2" r="3.4" fill={palette.foliageLight} />
            </g>

            {/* Corner accent: miniature stone fountain (bottom-right) */}
            <g transform="translate(370, 182)" opacity={state.lens === "visible" ? 0.94 : 0.52}>
              <circle cx="2" cy="4" r="20" fill={palette.shadow} />
              <circle
                className="qry-fountain-rim"
                cx="0"
                cy="0"
                r="19"
                fill={palette.fountainRim}
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1"
              />
              <circle className="qry-fountain-water" cx="0" cy="0" r="14.5" fill={palette.fountainWater} />
              <circle
                className="qry-fountain-ripple"
                cx="0"
                cy="0"
                r="10"
                fill="none"
                stroke={palette.fountainRing}
                strokeWidth="1"
              />
              <circle cx="0" cy="0" r="3.6" fill={palette.fountainRim} />
              <circle cx="-1" cy="-1" r="1.4" fill={palette.fountainRing} opacity="0.9" />
            </g>

            {/* Subtle courtyard walkway hairline crosshair */}
            <line
              className="qry-reticle"
              x1="210"
              y1="26"
              x2="210"
              y2="204"
              stroke={palette.reticle}
              strokeDasharray="3 5"
              strokeWidth="1"
            />
            <line
              className="qry-reticle"
              x1="34"
              y1="115"
              x2="386"
              y2="115"
              stroke={palette.reticle}
              strokeDasharray="3 5"
              strokeWidth="1"
            />
            <circle
              className="qry-reticle"
              cx="210"
              cy="115"
              r="24"
              fill="none"
              stroke={palette.reticle}
              strokeWidth="1"
            />
          </g>

          {/* Subtle camera lens corner viewfinder brackets */}
          <g className="qry-bracket" fill="none" stroke={palette.bracket} strokeWidth="2" strokeLinecap="round">
            <path d="M13 28 V14 H27" />
            <path d="M393 14 H407 V28" />
            <path d="M13 202 V216 H27" />
            <path d="M393 216 H407 V202" />
          </g>

          {/* Subtle lens floor micro-caption */}
          <text
            x="210"
            y="204"
            textAnchor="middle"
            className="qry-meta-label"
            fill={palette.meta}
          >
            {state.lens === "visible"
              ? "query: with [active] / without [dead]"
              : state.lens === "xray"
                ? "query: with [shield] (sparse set)"
                : `query: changed_since(${state.snap.since_tick})`}
          </text>

          {/* 14 courtyard walkers */}
          {state.snap.entities.map((e) => {
            const { sx, sy } = mapWalkerCoords(e.x, e.y);
            const isLastPoked = state.snap.last_mutated_raw === e.raw;
            const isThermalHot = state.lens === "thermal" && e.matched;
            const isXrayHit = state.lens === "xray" && e.matched;
            const isVisibleHit = state.lens === "visible" && e.matched;

            const bodyFill =
              state.lens === "thermal"
                ? e.matched
                  ? "url(#qry-heat-core)"
                  : "#1b3e66"
                : state.lens === "xray"
                  ? e.matched
                    ? "#f4b942"
                    : "rgba(95, 168, 255, 0.08)"
                  : e.dead
                    ? "#323b4d"
                    : e.matched
                      ? "#f2545b"
                      : "#56647d";

            const bodyStroke =
              state.lens === "thermal"
                ? e.matched
                  ? "#ffe8a3"
                  : "#4d85bf"
                : state.lens === "xray"
                  ? e.matched
                    ? "#fff3c4"
                    : "rgba(124, 186, 255, 0.42)"
                  : e.dead
                    ? "#556178"
                    : e.matched
                      ? "#ffd1d4"
                      : "#7f90ad";

            const idColor =
              state.lens === "thermal"
                ? e.matched
                  ? "#0c0e14"
                  : "#b6d6f5"
                : state.lens === "xray"
                  ? e.matched
                    ? "#0c0e14"
                    : "rgba(164, 206, 255, 0.65)"
                  : e.dead
                    ? "#a5aec0"
                    : e.matched
                      ? "#0c0e14"
                      : "#eef2f8";

            const showZzz = e.dead && (state.lens === "visible" || state.lens === "xray");
            const hotPos = getHotLabelPos(sx, sy);

            return (
              <g
                key={e.raw}
                className="qry-walker"
                transform={`translate(${sx}, ${sy})`}
                role="button"
                tabIndex={0}
                aria-label={`Poke walker ${e.index}${e.shield ? ", shielded" : ""}${e.dead ? ", napping" : ""}`}
                onClick={() => handlePoke(e.raw)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    handlePoke(e.raw);
                  }
                }}
              >
                {/* Invisible generous hit target */}
                <circle r="16" fill="transparent" />

                {/* Soft ground shadow */}
                <ellipse
                  cx="0"
                  cy="8.6"
                  rx={state.lens === "xray" && !e.matched ? 7.2 : 9}
                  ry="3.6"
                  fill={palette.shadow}
                  opacity={state.lens === "xray" && !e.matched ? 0.4 : 1}
                />

                {/* Visible lens ground selection ring */}
                {isVisibleHit && (
                  <circle
                    cx="0"
                    cy="0"
                    r="13.5"
                    fill="rgba(242, 84, 91, 0.14)"
                    stroke="rgba(255, 138, 143, 0.72)"
                    strokeWidth="1.2"
                  />
                )}

                {/* X-Ray lens amber silhouette glow */}
                {isXrayHit && (
                  <>
                    <circle cx="0" cy="0" r="19" fill="url(#qry-amber-halo)" />
                    <circle
                      cx="0"
                      cy="0"
                      r="13.5"
                      fill="none"
                      stroke="rgba(244, 185, 66, 0.85)"
                      strokeWidth="1.35"
                    />
                  </>
                )}

                {/* Thermal lens warm flare and expanding ripple */}
                {isThermalHot && (
                  <>
                    <circle cx="0" cy="0" r="22" fill="url(#qry-heat-halo)" />
                    <circle
                      className="qry-heat-ripple"
                      cx="0"
                      cy="0"
                      r="12"
                      fill="none"
                      stroke={isLastPoked ? "#ff8a8f" : "#f4b942"}
                      strokeWidth={isLastPoked ? "1.6" : "1.1"}
                    />
                  </>
                )}

                {/* Click burst ripple when poked */}
                {isLastPoked && state.pokeSeq > 0 && (
                  <circle
                    key={state.pokeSeq}
                    className="qry-poke-burst"
                    cx="0"
                    cy="0"
                    r="11"
                    fill="none"
                    stroke={state.lens === "xray" ? "#f4b942" : "#ff6b72"}
                    strokeWidth="1.8"
                  />
                )}

                {/* Hover focus ring */}
                <circle
                  className="qry-hit-ring"
                  cx="0"
                  cy="0"
                  r="14.5"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="1.2"
                  strokeDasharray="3 2.5"
                />

                {/* Walker body */}
                <circle
                  className="qry-walker-body"
                  r="9.2"
                  fill={bodyFill}
                  stroke={bodyStroke}
                  strokeWidth={state.lens === "xray" && !e.matched ? "1.1" : "1.45"}
                  strokeDasharray={state.lens === "xray" && !e.matched ? "2.4 2" : undefined}
                />

                {/* Specular highlight dot on solid walkers */}
                {!(state.lens === "xray" && !e.matched) && (
                  <circle
                    cx="-2.8"
                    cy="-3.2"
                    r="2.1"
                    fill="rgba(255, 255, 255, 0.36)"
                    pointerEvents="none"
                  />
                )}

                {/* Walker index number */}
                <text y="2.6" textAnchor="middle" className="qry-walker-id" fill={idColor}>
                  {e.index}
                </text>

                {/* Metallic shield badge */}
                {e.shield && renderShieldBadge(9.6, -7.8, isXrayHit || isThermalHot, state.lens)}

                {/* Napping Zzz bubble */}
                {showZzz && (
                  <g
                    transform={e.shield ? "translate(-10.5, -10.5)" : "translate(9.5, -11)"}
                    opacity={state.lens === "xray" ? 0.65 : 1}
                  >
                    <rect
                      x="-9.5"
                      y="-5.8"
                      width="19"
                      height="10.4"
                      rx="5.2"
                      fill={state.lens === "xray" ? "#112447" : "#151a26"}
                      stroke={state.lens === "xray" ? "rgba(124,186,255,0.45)" : "rgba(255,255,255,0.2)"}
                      strokeWidth="0.9"
                    />
                    <text
                      y="1.6"
                      textAnchor="middle"
                      className="qry-zzz-text"
                      fill={state.lens === "xray" ? "#9ecaff" : "#cbd5e1"}
                    >
                      Zzz
                    </text>
                  </g>
                )}

                {/* Thermal HOT tick badge on the last poked entity */}
                {isThermalHot && isLastPoked && (
                  <g transform={`translate(${hotPos.x}, ${hotPos.y})`}>
                    <rect
                      x="-24"
                      y="-6.8"
                      width="48"
                      height="13.2"
                      rx="6.6"
                      fill="#1a0d12"
                      stroke="#ff6b72"
                      strokeWidth="1.15"
                    />
                    <text y="2.1" textAnchor="middle" className="qry-hot-text" fill="#ffd9dc">
                      {`HOT t${state.snap.tick}`}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        {/* Crisp HTML HUD overlays */}
        <div className="qry-hud">
          <div className="qry-readout">
            <span className={`qry-readout-dot is-${state.lens}`} aria-hidden="true" />
            <span>
              {state.snap.matched_count} of {state.snap.entities.length} in view
            </span>
            <span className="qry-readout-sep" aria-hidden="true">
              ·
            </span>
            <span className="qry-readout-tick">tick {state.snap.tick}</span>
          </div>

          <span className={`qry-lens-tag is-${state.lens}`}>{LENS_LABELS[state.lens]}</span>

          {state.lens === "thermal" && (
            <div className="qry-thermal-legend" aria-hidden="true">
              <span>cool</span>
              <span className="qry-thermal-bar" />
              <span>hot</span>
            </div>
          )}

          <div className="qry-cue-slot">
            <span className="click-cue">Click any walker to poke</span>
          </div>
        </div>
      </div>
    </LabCard>
  );
}
