import { useReducer } from "react";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardOutcome } from "../components/LabCard.tsx";
import type { DocsWasm, ObserverEventDemoSnap } from "../wasm.ts";
import "./ObserverEventLab.css";

interface ObserverEventLabProps {
  wasm: DocsWasm;
}

type Mode = "rain" | "mail";
type PostcardCode = 1 | 2 | 3;

interface LabState {
  mode: Mode;
  snap: ObserverEventDemoSnap;
  nextCode: 2 | 3;
  rot: number;
  lastAction: "idle" | "rain" | "flush" | "push" | "swap";
}

type LabEvent =
  | { type: "mode_changed"; mode: Mode }
  | { type: "rain_dropped"; snap: ObserverEventDemoSnap }
  | { type: "observers_flushed"; snap: ObserverEventDemoSnap }
  | { type: "postcard_pushed"; snap: ObserverEventDemoSnap }
  | { type: "turntable_spun"; snap: ObserverEventDemoSnap }
  | { type: "reset"; snap: ObserverEventDemoSnap };

const assertNever = (x: never): never => {
  throw new Error(`Unhandled event: ${JSON.stringify(x)}`);
};

function labReducer(state: LabState, event: LabEvent): LabState {
  switch (event.type) {
    case "mode_changed":
      return { ...state, mode: event.mode };
    case "rain_dropped":
      return { ...state, snap: event.snap, lastAction: "rain" };
    case "observers_flushed":
      return { ...state, snap: event.snap, lastAction: "flush" };
    case "postcard_pushed":
      return {
        ...state,
        snap: event.snap,
        nextCode: state.nextCode === 2 ? 3 : 2,
        lastAction: "push",
      };
    case "turntable_spun":
      return {
        ...state,
        snap: event.snap,
        rot: state.rot + 180,
        lastAction: "swap",
      };
    case "reset":
      return {
        ...state,
        snap: event.snap,
        nextCode: 2,
        rot: 0,
        lastAction: "idle",
      };
    default:
      return assertNever(event);
  }
}

const OBSERVER_CODE = `w.observe(cells.ObserverSpec {
    kind: cells.HookKind.OnAdd,
    component: .Some(c_rain),
    tag: 1u64,
})?
let fired = w.flush_observers(handler)?`;

const QUEUE_CODE = `events.push(postcard)
events.swap()
for ev in events.read() {
    notify(ev)
}`;

const POSTCARD_META: Record<
  PostcardCode,
  { label: string; fill: string; stroke: string; ink: string; badge: string }
> = {
  1: {
    label: "awning_open",
    fill: "#12322d",
    stroke: "#3ec9a7",
    ink: "#a7f2df",
    badge: "#3ec9a7",
  },
  2: {
    label: "rain_alert",
    fill: "#361920",
    stroke: "#f2545b",
    ink: "#ffd3d6",
    badge: "#f2545b",
  },
  3: {
    label: "clear_sky",
    fill: "#14273e",
    stroke: "#5fa8ff",
    ink: "#c5dfff",
    badge: "#5fa8ff",
  },
};

function getPostcardMeta(code: number) {
  if (code === 1) return POSTCARD_META[1];
  if (code === 2) return POSTCARD_META[2];
  return POSTCARD_META[3];
}

// Raindrop columns over the patio: x coordinates, stagger delay, and whether covered by the awning.
const RAIN_DROPS = [
  { x: 186, y: 50, delay: "0s", dur: "0.78s", underAwning: true },
  { x: 222, y: 44, delay: "0.28s", dur: "0.72s", underAwning: true },
  { x: 256, y: 52, delay: "0.52s", dur: "0.80s", underAwning: true },
  { x: 292, y: 46, delay: "0.14s", dur: "0.74s", underAwning: true },
  { x: 326, y: 54, delay: "0.40s", dur: "0.76s", underAwning: true },
  { x: 360, y: 48, delay: "0.06s", dur: "0.71s", underAwning: true },
  { x: 394, y: 52, delay: "0.34s", dur: "0.79s", underAwning: true },
  { x: 422, y: 46, delay: "0.60s", dur: "0.73s", underAwning: true },
  { x: 458, y: 48, delay: "0.18s", dur: "0.82s", underAwning: false },
  { x: 486, y: 42, delay: "0.46s", dur: "0.77s", underAwning: false },
  { x: 516, y: 50, delay: "0.08s", dur: "0.84s", underAwning: false },
] as const;

const AWNING_STRIPES = Array.from({ length: 12 }, (_, idx) => ({
  idx,
  x: 138 + idx * 25,
  isCoral: idx % 2 === 0,
}));

const TURN_CX = 280;
const TURN_CY = 112;

function getTrayOffsets(count: number, side: "left" | "right"): Array<{ dx: number; dy: number }> {
  const dir = side === "left" ? -1 : 1;
  const shown = Math.min(count, 4);
  if (shown === 1) return [{ dx: dir * 44, dy: 0 }];
  if (shown === 2) {
    return [
      { dx: dir * 43, dy: -20 },
      { dx: dir * 43, dy: 20 },
    ];
  }
  if (shown === 3) {
    return [
      { dx: dir * 41, dy: -32 },
      { dx: dir * 45, dy: 0 },
      { dx: dir * 41, dy: 32 },
    ];
  }
  return [
    { dx: dir * 37, dy: -41 },
    { dx: dir * 46, dy: -14 },
    { dx: dir * 46, dy: 14 },
    { dx: dir * 37, dy: 41 },
  ];
}

function RainSensorStage({ snap }: { snap: ObserverEventDemoSnap }) {
  const isPending = snap.pending_observers > 0;
  const isOpen = snap.awning_open;
  const isWet = snap.patio_wet;

  const ledFill = isPending ? "#f4b942" : isOpen ? "#3ec9a7" : "#444d63";
  const wireStroke = isPending ? "#f4b942" : isOpen ? "#3ec9a7" : "#3a4256";
  const statusPillBg = isPending
    ? "rgba(244, 185, 66, 0.16)"
    : isOpen
      ? "rgba(62, 201, 167, 0.16)"
      : "rgba(27, 32, 46, 0.85)";
  const statusPillStroke = isPending
    ? "rgba(244, 185, 66, 0.55)"
    : isOpen
      ? "rgba(62, 201, 167, 0.55)"
      : "rgba(255, 255, 255, 0.14)";
  const statusPillInk = isPending ? "#f9d689" : isOpen ? "#8ce8d0" : "#a5aec0";
  const statusPillText = isPending
    ? `OnAdd(rain) queued (${snap.pending_observers})`
    : isOpen
      ? "Awning extended"
      : "Hook: OnAdd(rain)";

  return (
    <svg
      className="obs-svg"
      viewBox="0 0 560 220"
      role="img"
      aria-label="Cafe patio with rain cloud, moisture sensor LED, and retractable striped awning"
    >
      <defs>
        <linearGradient id="obs-sky-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isWet ? "#0a1020" : "#0e1529"} />
          <stop offset="65%" stopColor={isWet ? "#121d35" : "#18233f"} />
          <stop offset="100%" stopColor={isWet ? "#18253e" : "#222f4c"} />
        </linearGradient>

        <radialGradient id="obs-window-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#f4b942" stopOpacity="0.45" />
          <stop offset="55%" stopColor="#f4b942" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#f4b942" stopOpacity="0" />
        </radialGradient>

        <linearGradient id="obs-floor-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1b202e" />
          <stop offset="100%" stopColor="#12151f" />
        </linearGradient>

        <linearGradient id="obs-wall-grad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#181b27" />
          <stop offset="100%" stopColor="#232839" />
        </linearGradient>

        <linearGradient id="obs-window-pane" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffd97d" />
          <stop offset="100%" stopColor="#d9932b" />
        </linearGradient>

        <clipPath id="obs-awning-clip">
          <rect x="138" y="42" width="320" height="82" />
        </clipPath>

        <clipPath id="obs-sky-rain-clip">
          <path d="M 0 0 H 560 V 220 H 0 Z" />
        </clipPath>

        <clipPath id="obs-over-awning-clip">
          <path d="M 138 0 H 442 V 100 L 138 69 Z" />
        </clipPath>
      </defs>

      {/* Twilight sky backdrop */}
      <rect x="0" y="0" width="560" height="178" fill="url(#obs-sky-grad)" />

      {/* Distant skyline silhouette */}
      <path
        d="M 136 178 V 148 H 168 V 158 H 204 V 134 H 242 V 150 H 284 V 126 H 318 V 146 H 356 V 132 H 398 V 154 H 434 V 140 H 482 V 156 H 522 V 138 H 560 V 178 Z"
        fill="#0f1728"
        opacity="0.72"
      />

      {/* Twinkling stars */}
      <g opacity={isWet ? 0.25 : 0.85}>
        <circle className="obs-star" cx="176" cy="24" r="1.3" fill="#e6ecf8" />
        <circle className="obs-star is-alt" cx="212" cy="40" r="1.1" fill="#c7d8ff" />
        <circle className="obs-star" cx="468" cy="26" r="1.4" fill="#e6ecf8" />
        <circle className="obs-star is-alt" cx="506" cy="52" r="1.2" fill="#f9d689" />
        <circle className="obs-star" cx="534" cy="22" r="1.1" fill="#c7d8ff" />
        <circle className="obs-star is-alt" cx="452" cy="64" r="1" fill="#e6ecf8" />
      </g>

      {/* Warm glow cast from cafe window onto patio */}
      <ellipse cx="182" cy="176" rx="115" ry="44" fill="url(#obs-window-glow)" />

      {/* Patio floor */}
      <rect x="0" y="176" width="560" height="44" fill="url(#obs-floor-grad)" />
      <line x1="0" y1="176" x2="560" y2="176" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
      <g stroke="rgba(255,255,255,0.06)" strokeWidth="1">
        <line x1="158" y1="176" x2="140" y2="220" />
        <line x1="226" y1="176" x2="216" y2="220" />
        <line x1="296" y1="176" x2="296" y2="220" />
        <line x1="368" y1="176" x2="378" y2="220" />
        <line x1="440" y1="176" x2="458" y2="220" />
        <line x1="510" y1="176" x2="536" y2="220" />
        <line x1="136" y1="196" x2="560" y2="196" />
      </g>

      {/* Wet puddles on patio when raining and awning retracted */}
      {isWet && !isOpen && (
        <g opacity="0.72">
          <ellipse cx="238" cy="186" rx="34" ry="4" fill="rgba(95, 168, 255, 0.24)" />
          <ellipse cx="394" cy="188" rx="30" ry="3.5" fill="rgba(95, 168, 255, 0.22)" />
          <ellipse
            className="obs-splash"
            cx="238"
            cy="186"
            rx="12"
            ry="2.5"
            fill="none"
            stroke="#8cc2ff"
            strokeWidth="1"
          />
          <ellipse
            className="obs-splash"
            cx="394"
            cy="188"
            rx="10"
            ry="2"
            fill="none"
            stroke="#8cc2ff"
            strokeWidth="1"
            style={{ animationDelay: "0.45s" }}
          />
        </g>
      )}

      {/* Side puddle always wet beyond the awning */}
      {isWet && (
        <ellipse cx="484" cy="186" rx="34" ry="4" fill="rgba(95, 168, 255, 0.24)" />
      )}

      {/* Soft awning shadow on the patio */}
      <path
        className="obs-awning-shadow"
        d="M 136 176 H 434 L 444 184 H 136 Z"
        fill="rgba(0, 0, 0, 0.34)"
        opacity={isOpen ? 1 : 0}
      />

      {/* Cafe wall */}
      <rect x="0" y="16" width="136" height="162" fill="url(#obs-wall-grad)" />
      <rect x="0" y="14" width="142" height="9" rx="2" fill="#2c3347" />
      <line x1="136" y1="23" x2="136" y2="178" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />

      {/* Subtle brick pattern */}
      <g stroke="rgba(255,255,255,0.035)" strokeWidth="1">
        <line x1="0" y1="42" x2="136" y2="42" />
        <line x1="0" y1="68" x2="136" y2="68" />
        <line x1="0" y1="94" x2="136" y2="94" />
        <line x1="0" y1="120" x2="136" y2="120" />
        <line x1="0" y1="146" x2="136" y2="146" />
        <line x1="40" y1="23" x2="40" y2="42" />
        <line x1="92" y1="42" x2="92" y2="68" />
        <line x1="28" y1="146" x2="28" y2="176" />
      </g>

      {/* Cafe plaque */}
      <rect x="20" y="42" width="54" height="20" rx="5" fill="#131620" stroke="rgba(244,185,66,0.45)" strokeWidth="1" />
      <text
        x="47"
        y="55.5"
        textAnchor="middle"
        className="obs-mono"
        fontSize="9"
        fontWeight="700"
        letterSpacing="0.16em"
        fill="#f9d689"
      >
        CAFE
      </text>

      {/* Warm glowing cafe window */}
      <rect x="18" y="84" width="58" height="72" rx="4" fill="#10131b" stroke="#363f57" strokeWidth="2" />
      <rect x="22" y="88" width="50" height="64" rx="2" fill="url(#obs-window-pane)" opacity="0.92" />
      <line x1="47" y1="88" x2="47" y2="152" stroke="#2d2622" strokeWidth="2.4" />
      <line x1="22" y1="120" x2="72" y2="120" stroke="#2d2622" strokeWidth="2.4" />
      {/* Tiny silhouette plant inside window */}
      <rect x="52" y="140" width="12" height="10" rx="2" fill="#4f3224" />
      <circle cx="58" cy="136" r="5" fill="#2d6352" />
      <circle cx="54" cy="138" r="3.2" fill="#3b7e68" />
      {/* Window sill */}
      <rect x="14" y="154" width="66" height="6" rx="2" fill="#323a4f" />

      {/* Wall sconce above door */}
      <rect x="100" y="54" width="8" height="12" rx="2" fill="#3a435a" />
      <circle cx="104" cy="68" r="4" fill="#ffd97d" />

      {/* Cafe chair */}
      <g>
        <path
          d="M 262 178 V 153 H 284 V 178"
          fill="none"
          stroke="#7e889f"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <path
          d="M 262 153 L 258 131"
          fill="none"
          stroke="#7e889f"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <path
          d="M 254 132 C 260 127, 267 127, 270 132"
          fill="none"
          stroke="#9aa5be"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <rect x="260" y="150" width="26" height="4.5" rx="2" fill="#f2545b" />
      </g>

      {/* Cafe bistro table */}
      <g>
        <line x1="330" y1="150" x2="330" y2="176" stroke="#7e889f" strokeWidth="3" strokeLinecap="round" />
        <path d="M 314 178 L 330 172 L 346 178" fill="none" stroke="#7e889f" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="294" y="146" width="72" height="6" rx="3" fill="#d9cfc0" />
        <rect x="294" y="149.5" width="72" height="2.5" rx="1.2" fill="#b3a695" />

        {/* Espresso cup */}
        <path d="M 322 135 H 336 V 144 C 336 146, 334 146, 329 146 C 324 146, 322 146, 322 144 Z" fill="#f5efe6" />
        <path d="M 336 137 C 341 137, 341 143, 336 143" fill="none" stroke="#f5efe6" strokeWidth="1.8" />
        {/* Warm steam when dry or sheltered */}
        {(!isWet || isOpen) && (
          <g fill="none" stroke="#f4ede1" strokeWidth="1.3" strokeLinecap="round">
            <path className="obs-steam" d="M 326 132 C 324 128, 328 125, 326 121" />
            <path className="obs-steam is-d2" d="M 332 132 C 334 128, 330 125, 332 121" />
          </g>
        )}
      </g>

      {/* Right patio planter */}
      <g>
        <path d="M 472 158 H 502 L 497 178 H 477 Z" fill="#5e3e35" stroke="#7e5548" strokeWidth="1" />
        <ellipse cx="481" cy="146" rx="8" ry="13" transform="rotate(-18 481 146)" fill="#2a7f6b" />
        <ellipse cx="493" cy="145" rx="8" ry="13" transform="rotate(18 493 145)" fill="#3ec9a7" opacity="0.85" />
        <ellipse cx="487" cy="139" rx="6.5" ry="12" fill="#32a488" />
      </g>

      {/* Retractable striped coral-and-cream awning */}
      <g>
        {/* Rotated track aligned along 6deg slope from wall bracket (138, 68) */}
        <g transform="rotate(6 138 68)">
          <g clipPath="url(#obs-awning-clip)">
            <g
              className="obs-awning-carriage"
              style={{ transform: isOpen ? "translateX(0px)" : "translateX(-282px)" }}
            >
              {/* Canopy fabric underside shadow */}
              <rect x="138" y="88" width="300" height="4" fill="rgba(12,14,20,0.45)" />
              {/* Coral & cream stripes */}
              {AWNING_STRIPES.map((s) => (
                <g key={s.idx}>
                  <rect
                    x={s.x}
                    y="66"
                    width="25"
                    height="24"
                    fill={s.isCoral ? "#f2545b" : "#f4ede1"}
                  />
                  {/* Scalloped valance edge */}
                  <circle
                    cx={s.x + 12.5}
                    cy="90"
                    r="12.5"
                    fill={s.isCoral ? "#d9434a" : "#e3d9c8"}
                  />
                </g>
              ))}
              {/* Subtle top highlight */}
              <rect x="138" y="66" width="300" height="3" fill="rgba(255,255,255,0.22)" />
              {/* Front aluminum rail */}
              <rect x="434" y="64" width="10" height="30" rx="3" fill="#2c3347" stroke="#9aa5be" strokeWidth="1" />
            </g>
          </g>
        </g>

        {/* Stationary awning roller housing mounted to wall */}
        <rect x="128" y="57" width="22" height="19" rx="5" fill="#252c3f" stroke="#7d879e" strokeWidth="1.2" />
        <circle cx="139" cy="66.5" r="3.5" fill={isOpen ? "#3ec9a7" : "#444d63"} />
      </g>

      {/* Moisture Sensor box + curved signal wire */}
      <g>
        {/* Wire dark sheath */}
        <path
          d="M 126 122 C 158 122, 160 94, 144 76"
          fill="none"
          stroke="#10131c"
          strokeWidth="5"
          strokeLinecap="round"
        />
        {/* Active glowing signal wire */}
        <path
          className={`obs-wire-signal${isPending ? " is-pending" : ""}`}
          d="M 126 122 C 158 122, 160 94, 144 76"
          fill="none"
          stroke={wireStroke}
          strokeWidth="2.4"
          strokeLinecap="round"
        />

        {/* Sensor housing */}
        <rect x="86" y="99" width="40" height="48" rx="6" fill="#171b27" stroke="#626d85" strokeWidth="1.4" />
        {/* Drip grille vents */}
        <line x1="94" y1="106" x2="118" y2="106" stroke="#3a4358" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="94" y1="110.5" x2="118" y2="110.5" stroke="#3a4358" strokeWidth="1.8" strokeLinecap="round" />

        {/* Glowing LED */}
        <circle
          className={`obs-led-halo${isPending ? " is-pending" : ""}`}
          cx="106"
          cy="125"
          r="9"
          fill={ledFill}
          opacity={isPending ? 0.65 : isOpen ? 0.3 : 0}
        />
        <circle cx="106" cy="125" r="7" fill="#0c0e14" stroke="rgba(255,255,255,0.2)" strokeWidth="1" />
        <circle className="obs-led-core" cx="106" cy="125" r="4.8" fill={ledFill} />

        {/* Sensor micro label */}
        <text
          x="106"
          y="141.5"
          textAnchor="middle"
          className="obs-mono"
          fontSize="6"
          fontWeight="700"
          letterSpacing="0.08em"
          fill="#a5aec0"
        >
          SENSOR
        </text>
      </g>

      {/* Raindrops */}
      {isWet && (
        <g>
          {/* Drops above awning zone: clipped at sloped awning surface when open */}
          <g clipPath={isOpen ? "url(#obs-over-awning-clip)" : "url(#obs-sky-rain-clip)"}>
            {RAIN_DROPS.filter((d) => d.underAwning).map((d) => (
              <line
                key={d.x}
                className={`obs-rain-drop${isOpen ? " is-sheltered" : ""}`}
                x1={d.x}
                y1={d.y}
                x2={d.x - 2}
                y2={d.y + 11}
                stroke="#6bb4ff"
                strokeWidth="2"
                strokeLinecap="round"
                style={{ animationDelay: d.delay, animationDuration: d.dur }}
              />
            ))}
          </g>

          {/* Drops past the right edge of the awning */}
          <g>
            {RAIN_DROPS.filter((d) => !d.underAwning).map((d) => (
              <line
                key={d.x}
                className="obs-rain-drop"
                x1={d.x}
                y1={d.y}
                x2={d.x - 2}
                y2={d.y + 11}
                stroke="#5fa8ff"
                strokeWidth="2"
                strokeLinecap="round"
                style={{ animationDelay: d.delay, animationDuration: d.dur }}
              />
            ))}
          </g>

          {/* Tiny splashes on top of the coral awning when open */}
          {isOpen && (
            <g fill="none" stroke="#a6d1ff" strokeWidth="1.2">
              <circle className="obs-splash" cx="236" cy="77" r="4" />
              <circle className="obs-splash" cx="316" cy="86" r="4" style={{ animationDelay: "0.35s" }} />
              <circle className="obs-splash" cx="390" cy="93" r="4" style={{ animationDelay: "0.65s" }} />
            </g>
          )}
        </g>
      )}

      {/* Fluffy cloud overhead */}
      <g>
        <path
          className="obs-cloud-body"
          d="M 218 46 H 442 C 452 46, 459 38, 457 29 C 455 21, 447 16, 439 17 C 434 7, 421 4, 412 10 C 403 2, 386 2, 378 12 C 368 4, 349 5, 342 15 C 332 4, 312 4, 303 15 C 292 6, 273 7, 265 18 C 254 11, 238 14, 233 24 C 221 23, 211 31, 211 39 C 211 43, 214 46, 218 46 Z"
          fill={isWet ? "#334663" : "#252e45"}
          stroke={isWet ? "#5fa8ff" : "rgba(255,255,255,0.18)"}
          strokeWidth="1.3"
        />
        <ellipse
          cx="332"
          cy="21"
          rx="95"
          ry="7"
          fill={isWet ? "rgba(140, 194, 255, 0.16)" : "rgba(255, 255, 255, 0.08)"}
        />
      </g>

      {/* Crisp status pill in open sky near sensor */}
      <g>
        <rect
          x="166"
          y="88"
          width={isPending ? "148" : "124"}
          height="22"
          rx="11"
          fill={statusPillBg}
          stroke={statusPillStroke}
          strokeWidth="1"
        />
        <circle cx="179" cy="99" r="3.4" fill={ledFill} />
        <text
          x="188"
          y="102.5"
          className="obs-mono"
          fontSize="8.8"
          fontWeight="600"
          fill={statusPillInk}
        >
          {statusPillText}
        </text>
      </g>
    </svg>
  );
}

function Postcard({
  x,
  y,
  code,
  rot,
}: {
  x: number;
  y: number;
  code: number;
  rot: number;
}) {
  const meta = getPostcardMeta(code);
  const w = 64;
  const h = 23;
  const left = x - w / 2;
  const top = y - h / 2;

  return (
    <g
      className="obs-postcard-upright"
      style={{
        transformOrigin: `${x}px ${y}px`,
        transform: `rotate(${-rot}deg)`,
      }}
    >
      {/* Envelope shadow */}
      <rect x={left + 1} y={top + 2} width={w} height={h} rx="4" fill="rgba(0,0,0,0.38)" />
      {/* Envelope body */}
      <rect x={left} y={top} width={w} height={h} rx="4" fill={meta.fill} stroke={meta.stroke} strokeWidth="1.25" />
      {/* Tiny envelope V-flap crease */}
      <path
        d={`M ${left + 2} ${top + 2} L ${x} ${top + 8.5} L ${left + w - 2} ${top + 2}`}
        fill="none"
        stroke={meta.stroke}
        strokeWidth="0.9"
        opacity="0.45"
      />
      {/* Stamp dot */}
      <circle cx={left + 7} cy={y + 3.5} r="2.2" fill={meta.badge} />
      {/* Postcard code label */}
      <text
        x={x + 4}
        y={y + 6.2}
        textAnchor="middle"
        className="obs-mono"
        fontSize="7.4"
        fontWeight="700"
        fill={meta.ink}
      >
        {meta.label}
      </text>
    </g>
  );
}

function TrayCards({
  items,
  side,
  rot,
}: {
  items: number[];
  side: "left" | "right";
  rot: number;
}) {
  const dir = side === "left" ? -1 : 1;
  const emptyX = TURN_CX + dir * 44;
  const emptyY = TURN_CY;

  if (items.length === 0) {
    return (
      <g
        className="obs-postcard-upright"
        style={{
          transformOrigin: `${emptyX}px ${emptyY}px`,
          transform: `rotate(${-rot}deg)`,
        }}
      >
        <rect
          x={emptyX - 28}
          y={emptyY - 12}
          width="56"
          height="24"
          rx="5"
          fill="none"
          stroke="rgba(255,255,255,0.16)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <text
          x={emptyX}
          y={emptyY + 3}
          textAnchor="middle"
          className="obs-mono"
          fontSize="8.5"
          fill="#6f788c"
        >
          empty
        </text>
      </g>
    );
  }

  const offsets = getTrayOffsets(items.length, side);
  const visible = items.slice(0, 4);
  const overflow = items.length - visible.length;
  const badgeX = TURN_CX + dir * 32;
  const badgeY = TURN_CY + 66;

  return (
    <g>
      {visible.map((code, idx) => (
        <Postcard
          key={`${side}-${idx}-${code}`}
          x={TURN_CX + offsets[idx].dx}
          y={TURN_CY + offsets[idx].dy}
          code={code}
          rot={rot}
        />
      ))}
      {overflow > 0 && (
        <g
          className="obs-postcard-upright"
          style={{
            transformOrigin: `${badgeX}px ${badgeY}px`,
            transform: `rotate(${-rot}deg)`,
          }}
        >
          <rect
            x={badgeX - 20}
            y={badgeY - 8}
            width="40"
            height="16"
            rx="8"
            fill="#1b202e"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1"
          />
          <text
            x={badgeX}
            y={badgeY + 3}
            textAnchor="middle"
            className="obs-mono"
            fontSize="7.5"
            fontWeight="700"
            fill="#f2f4f8"
          >
            +{overflow} more
          </text>
        </g>
      )}
    </g>
  );
}

function MailTurntableStage({ snap, rot }: { snap: ObserverEventDemoSnap; rot: number }) {
  // On odd half-turns, Half A has physically swung to the Right (Read Tray) and Half B to the Left (Write Tray).
  const isSwapped = Math.round(rot / 180) % 2 === 1;
  const halfAItems = isSwapped ? snap.read_buf : snap.write_buf;
  const halfBItems = isSwapped ? snap.write_buf : snap.read_buf;
  const hasWrite = snap.write_buf.length > 0;

  return (
    <svg
      className="obs-svg"
      viewBox="0 0 560 220"
      role="img"
      aria-label="Revolving double-buffered mail turntable moving postcards from Write Tray to Read Tray"
    >
      <defs>
        <radialGradient id="obs-desk-glow" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stopColor="#1b2234" />
          <stop offset="100%" stopColor="#0c0e14" />
        </radialGradient>

        <linearGradient id="obs-wood-disk" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#352a25" />
          <stop offset="50%" stopColor="#262126" />
          <stop offset="100%" stopColor="#1e1e26" />
        </linearGradient>

        <linearGradient id="obs-brass-ring" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#d9b26f" stopOpacity="0.65" />
          <stop offset="50%" stopColor="#7a6850" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#423b37" stopOpacity="0.7" />
        </linearGradient>

        <clipPath id="obs-half-a-clip">
          <path d={`M ${TURN_CX - 94} ${TURN_CY - 94} H ${TURN_CX - 3} V ${TURN_CY + 94} H ${TURN_CX - 94} Z`} />
        </clipPath>

        <clipPath id="obs-half-b-clip">
          <path d={`M ${TURN_CX + 3} ${TURN_CY - 94} H ${TURN_CX + 94} V ${TURN_CY + 94} H ${TURN_CX + 3} Z`} />
        </clipPath>
      </defs>

      {/* Studio desk backdrop */}
      <rect x="0" y="0" width="560" height="220" fill="url(#obs-desk-glow)" />

      {/* Center counter divider line */}
      <line x1={TURN_CX} y1="0" x2={TURN_CX} y2="14" stroke="rgba(255,255,255,0.12)" strokeDasharray="3 4" />
      <line x1={TURN_CX} y1="208" x2={TURN_CX} y2="220" stroke="rgba(255,255,255,0.12)" strokeDasharray="3 4" />

      {/* Fixed left desk mat arc (Write side) */}
      <path
        d={`M ${TURN_CX - 108} ${TURN_CY - 70} A 128 128 0 0 0 ${TURN_CX - 108} ${TURN_CY + 70}`}
        fill="none"
        stroke={hasWrite ? "rgba(242, 84, 91, 0.55)" : "rgba(242, 84, 91, 0.22)"}
        strokeWidth="3"
        strokeLinecap="round"
      />

      {/* Fixed right desk mat arc (Read side) */}
      <path
        d={`M ${TURN_CX + 108} ${TURN_CY - 70} A 128 128 0 0 1 ${TURN_CX + 108} ${TURN_CY + 70}`}
        fill="none"
        stroke={snap.read_buf.length > 0 ? "rgba(62, 201, 167, 0.55)" : "rgba(62, 201, 167, 0.22)"}
        strokeWidth="3"
        strokeLinecap="round"
      />

      {/* Fixed Left Label: Write Tray */}
      <g>
        <rect x="14" y="68" width="150" height="58" rx="10" fill="#131620" stroke="rgba(242,84,91,0.34)" strokeWidth="1" />
        <circle cx="29" cy="88" r="4" fill="#f2545b" />
        <text x="40" y="91.5" className="obs-mono" fontSize="10.2" fontWeight="700" fill="#f2f4f8">
          Write Tray
        </text>
        <rect x="128" y="80" width="24" height="16" rx="8" fill="rgba(242,84,91,0.18)" />
        <text x="140" y="91" textAnchor="middle" className="obs-mono" fontSize="9.2" fontWeight="700" fill="#ffd3d6">
          {snap.write_buf.length}
        </text>
        <text x="25" y="111" className="obs-mono" fontSize="8.8" fill="#a5aec0">
          (this frame)
        </text>
      </g>

      {/* Fixed Right Label: Read Tray */}
      <g>
        <rect x="396" y="68" width="150" height="58" rx="10" fill="#131620" stroke="rgba(62,201,167,0.34)" strokeWidth="1" />
        <circle cx="411" cy="88" r="4" fill="#3ec9a7" />
        <text x="422" y="91.5" className="obs-mono" fontSize="10.2" fontWeight="700" fill="#f2f4f8">
          Read Tray
        </text>
        <rect x="510" y="80" width="24" height="16" rx="8" fill="rgba(62,201,167,0.18)" />
        <text x="522" y="91" textAnchor="middle" className="obs-mono" fontSize="9.2" fontWeight="700" fill="#a7f2df">
          {snap.read_buf.length}
        </text>
        <text x="407" y="111" className="obs-mono" fontSize="8.8" fill="#a5aec0">
          (consumers)
        </text>
      </g>

      {/* Subtle directional spin arrows around outer bezel */}
      <g className={hasWrite ? "obs-swap-hint" : undefined} opacity={hasWrite ? 0.95 : 0.4}>
        <path
          d={`M ${TURN_CX - 34} 10 Q ${TURN_CX} 2 ${TURN_CX + 34} 10`}
          fill="none"
          stroke={hasWrite ? "#f2545b" : "#6f788c"}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path
          d={`M ${TURN_CX + 28} 5 L ${TURN_CX + 35} 10 L ${TURN_CX + 27} 13`}
          fill="none"
          stroke={hasWrite ? "#f2545b" : "#6f788c"}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Stationary turntable shadow & outer bezel ring */}
      <circle cx={TURN_CX} cy={TURN_CY + 5} r="96" fill="rgba(0,0,0,0.48)" />
      <circle cx={TURN_CX} cy={TURN_CY} r="96" fill="#171a24" stroke="url(#obs-brass-ring)" strokeWidth="2.4" />
      {/* Subtle rim rivets */}
      <circle cx={TURN_CX} cy={TURN_CY - 96} r="2.2" fill="#d9b26f" />
      <circle cx={TURN_CX + 96} cy={TURN_CY} r="2.2" fill="#d9b26f" />
      <circle cx={TURN_CX} cy={TURN_CY + 96} r="2.2" fill="#d9b26f" />
      <circle cx={TURN_CX - 96} cy={TURN_CY} r="2.2" fill="#d9b26f" />

      {/* Rotating circular wooden/slate turntable */}
      <g
        className="obs-turntable-disk"
        style={{
          transformOrigin: `${TURN_CX}px ${TURN_CY}px`,
          transform: `rotate(${rot}deg)`,
        }}
      >
        {/* Main disk body */}
        <circle cx={TURN_CX} cy={TURN_CY} r="91" fill="url(#obs-wood-disk)" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />

        {/* Half A recessed felt tray */}
        <circle
          cx={TURN_CX}
          cy={TURN_CY}
          r="84"
          fill="#1b202d"
          stroke="rgba(217, 178, 111, 0.25)"
          strokeWidth="1"
          clipPath="url(#obs-half-a-clip)"
        />
        {/* Half B recessed felt tray */}
        <circle
          cx={TURN_CX}
          cy={TURN_CY}
          r="84"
          fill="#181e2a"
          stroke="rgba(217, 178, 111, 0.25)"
          strokeWidth="1"
          clipPath="url(#obs-half-b-clip)"
        />

        {/* Subtle grain / tray trim arcs */}
        <circle cx={TURN_CX} cy={TURN_CY} r="62" fill="none" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />

        {/* Center divider bar */}
        <rect x={TURN_CX - 3} y={TURN_CY - 90} width="6" height="180" rx="3" fill="#3a2f29" stroke="rgba(217,178,111,0.38)" strokeWidth="1" />
        {/* Brass rivets on divider */}
        <circle cx={TURN_CX} cy={TURN_CY - 78} r="1.8" fill="#d9b26f" />
        <circle cx={TURN_CX} cy={TURN_CY + 78} r="1.8" fill="#d9b26f" />

        {/* Tiny orientation notches inside tray edges */}
        <circle cx={TURN_CX - 86} cy={TURN_CY} r="2.2" fill="#f2545b" opacity="0.65" />
        <circle cx={TURN_CX + 86} cy={TURN_CY} r="2.2" fill="#3ec9a7" opacity="0.65" />

        {/* Envelopes riding each half, counter-rotated so text always stays upright */}
        <TrayCards items={halfAItems} side="left" rot={rot} />
        <TrayCards items={halfBItems} side="right" rot={rot} />

        {/* Center brass pivot hub */}
        <circle cx={TURN_CX} cy={TURN_CY} r="11" fill="#2d2622" stroke="#d9b26f" strokeWidth="1.5" />
        <circle cx={TURN_CX} cy={TURN_CY} r="5.5" fill="#d9b26f" opacity="0.85" />
        <line x1={TURN_CX - 3.5} y1={TURN_CY} x2={TURN_CX + 3.5} y2={TURN_CY} stroke="#2d2622" strokeWidth="1.4" />
      </g>

      {/* Bottom fixed legend pills */}
      <g>
        <rect x="14" y="182" width="150" height="22" rx="11" fill="rgba(19,22,32,0.88)" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
        <circle cx="28" cy="193" r="3" fill="#3ec9a7" />
        <circle cx="40" cy="193" r="3" fill="#f2545b" />
        <circle cx="52" cy="193" r="3" fill="#5fa8ff" />
        <text x="64" y="196.5" className="obs-mono" fontSize="8.2" fill="#a5aec0">
          postcard types
        </text>
      </g>

      <g>
        <rect x="396" y="182" width="150" height="22" rx="11" fill="rgba(19,22,32,0.88)" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
        <text x="471" y="196.5" textAnchor="middle" className="obs-mono" fontSize="8.6" fontWeight="600" fill="#a5aec0">
          swaps completed: {snap.swap_count}
        </text>
      </g>
    </svg>
  );
}

export function ObserverEventLab({ wasm }: ObserverEventLabProps) {
  const [state, dispatch] = useReducer(labReducer, undefined, () => ({
    mode: "rain" as Mode,
    snap: wasm.obsSnap(),
    nextCode: 2 as const,
    rot: 0,
    lastAction: "idle" as const,
  }));

  const { mode, snap, nextCode, rot, lastAction } = state;

  const isPending = snap.pending_observers > 0;
  const isOpen = snap.awning_open;
  const hasWrite = snap.write_buf.length > 0;

  const handleReset = () => {
    dispatch({ type: "reset", snap: wasm.obsReset() });
  };

  const outcome: LabCardOutcome =
    mode === "rain"
      ? isOpen
        ? { badge: "Awning Open", tone: "teal", text: snap.last_event }
        : isPending
          ? { badge: `${snap.pending_observers} Queued`, tone: "amber", text: snap.last_event }
          : { badge: "Dry & Ready", tone: "neutral", text: snap.last_event }
      : hasWrite
        ? { badge: `${snap.write_buf.length} in Write`, tone: "amber", text: snap.last_event }
        : snap.read_buf.length > 0
          ? { badge: `${snap.read_buf.length} in Read`, tone: "teal", text: snap.last_event }
          : { badge: `Swap #${snap.swap_count}`, tone: "neutral", text: snap.last_event };

  const code = mode === "rain" ? OBSERVER_CODE : QUEUE_CODE;

  const codeHighlightLine =
    mode === "rain"
      ? isOpen
        ? 6
        : isPending
          ? 3
          : 2
      : lastAction === "swap" || (!hasWrite && snap.read_buf.length > 0)
        ? 2
        : 1;

  const codeNote =
    mode === "rain"
      ? isOpen
        ? "flush_observers ran the awning watcher and dropped postcard #1 (awning_open) into the mail tray."
        : isPending
          ? "Rain added the component and queued OnAdd(rain). Observers stay deferred until flush_observers runs."
          : "The cafe wall sensor registers an OnAdd watcher on the patio rain component."
      : lastAction === "swap" || (!hasWrite && snap.read_buf.length > 0)
        ? "swap() rotates Write into Read in O(1) so consumers read the completed frame while writers start clean."
        : hasWrite
          ? "Postcards accumulate in the Write Tray so readers never see half-written events mid-frame."
          : "Drop postcards into the Write Tray, then spin the turntable to expose them to consumers.";

  const nextMeta = POSTCARD_META[nextCode];

  return (
    <LabCard
      eyebrow="Lab 06"
      title={mode === "rain" ? "Rain Sensor Awning" : "Revolving Mail Turntable"}
      goal={
        mode === "rain"
          ? "Drop rain onto the cafe patio, then flush queued observers to extend the awning."
          : "Drop postcards into the Write Tray, then spin the turntable to flip them into Read."
      }
      modes={[
        { id: "rain", label: "Rain Sensor" },
        { id: "mail", label: "Mail Turntable" },
      ]}
      activeMode={mode}
      onModeChange={(id) => dispatch({ type: "mode_changed", mode: id as Mode })}
      onReset={handleReset}
      controls={
        mode === "rain" ? (
          <>
            <button
              type="button"
              className={`cta-btn${!snap.patio_wet ? " is-primary is-pulse" : ""}`}
              onClick={() => dispatch({ type: "rain_dropped", snap: wasm.obsGiveKey() })}
            >
              1. Drop Rain
            </button>
            <button
              type="button"
              className={`cta-btn${isPending ? " is-teal is-pulse" : ""}`}
              onClick={() => dispatch({ type: "observers_flushed", snap: wasm.obsFlush() })}
            >
              2. Flush Observers
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="cta-btn"
              onClick={() => dispatch({ type: "postcard_pushed", snap: wasm.obsPush(nextCode) })}
            >
              <span
                className={`obs-btn-dot ${nextCode === 2 ? "is-coral" : "is-sky"}`}
                aria-hidden="true"
              />
              <span>Drop Postcard ({nextMeta.label})</span>
            </button>
            <button
              type="button"
              className={`cta-btn is-primary${hasWrite ? " is-pulse" : ""}`}
              onClick={() => dispatch({ type: "turntable_spun", snap: wasm.obsSwap() })}
            >
              <span aria-hidden="true">&#8635;</span>
              <span>Spin Turntable (swap)</span>
            </button>
          </>
        )
      }
      outcome={outcome}
      code={code}
      codeLang="blood"
      codeHighlightLine={codeHighlightLine}
      codeNote={codeNote}
    >
      <div className="obs-stage">
        {mode === "rain" ? (
          <RainSensorStage snap={snap} />
        ) : (
          <MailTurntableStage snap={snap} rot={rot} />
        )}
      </div>
    </LabCard>
  );
}
