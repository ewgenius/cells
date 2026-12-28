import { useState } from "react";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardOutcome } from "../components/LabCard.tsx";
import type { DocsWasm, EntityDemoSnap, EntityHandleSnap } from "../wasm.ts";
import "./EntityLab.css";

interface EntityLabProps {
  wasm: DocsWasm;
}

type LabMode = "safe" | "raw";

const STEP_LABELS = [
  "Checked in",
  "Checked out",
  "Bob moved in",
  "Card swiped",
] as const;

const ROOM_XS = [172, 316, 460, 604] as const;
const DOOR_W = 86;
const DOOR_H = 122;
const DOOR_Y = 58;
const SCONCE_XS = [244, 388, 532] as const;

const SAFE_CODE = `let alice_card = w.spawn()   // room 102, ed. 1
w.despawn(alice_card)?       // Alice checks out
let bob = w.spawn()          // room 102, ed. 2
w.is_alive(alice_card)       // false: Bob is safe`;

const RAW_CODE = `let room_slot = 1            // raw index only (no ed.)
w.despawn(alice)?            // Alice checks out
let bob = w.spawn()          // reuses slot 1 (ed. 2)
unlock_door(slot[room_slot]) // opens Bob's door!`;

function deriveRoomOccupants(handles: EntityHandleSnap[]): (EntityHandleSnap | null)[] {
  return [0, 1, 2, 3].map((idx) => {
    const matches = handles.filter((h) => h.index === idx);
    const live = matches.find((h) => h.alive);
    return live ?? matches[matches.length - 1] ?? null;
  });
}

function getStepCta(step: number): { label: string; nextStep: number; pulse: boolean } {
  if (step === 0) return { label: "1. Check Alice Out", nextStep: 1, pulse: true };
  if (step === 1) return { label: "2. Check Bob Into 102", nextStep: 2, pulse: true };
  if (step === 2) return { label: "3. Swipe Alice's Old Keycard", nextStep: 3, pulse: true };
  return { label: "↺ Replay", nextStep: 0, pulse: false };
}

function getOutcome(
  mode: LabMode,
  snap: EntityDemoSnap,
  bobGen: number,
): LabCardOutcome {
  if (snap.step === 0) {
    return {
      badge: "Checked in",
      tone: "neutral",
      text: snap.last_probe,
    };
  }
  if (snap.step === 1) {
    return {
      badge: "Vacant",
      tone: "amber",
      text: "Alice checked out of Room 102. Slot #1 is now vacant, but room service still holds her old card.",
    };
  }
  if (snap.step === 2) {
    return {
      badge: "Slot reused",
      tone: "amber",
      text:
        mode === "safe"
          ? `Bob checked into Room 102 (ed. ${bobGen}). Alice's saved card still carries ed. ${snap.locked_gen}.`
          : `Bob checked into Room 102 (slot #${snap.locked_index}). Alice's saved card only remembers slot #${snap.locked_index}.`,
    };
  }
  if (mode === "safe" && snap.last_fire_blocked) {
    return {
      badge: "Bob protected",
      tone: "teal",
      text: `Keycard blocked: card says ed. ${snap.locked_gen}, Room 102 is now ed. ${bobGen}. Bob stays undisturbed.`,
    };
  }
  return {
    badge: "Wrong room",
    tone: "coral",
    text: `Raw index #${snap.locked_index} unlocked Bob's room! Without a generation check, Alice's old card barges right in.`,
  };
}

function getCodeNote(mode: LabMode, step: number, lockedGen: number, bobGen: number): string {
  if (mode === "safe") {
    if (step === 0) return "Every spawn returns a 64-bit EntityId packing both room index and edition (generation).";
    if (step === 1) return "Checking Alice out marks slot #1 free and retires edition 1.";
    if (step === 2) return `Reusing slot #1 bumps the room to edition ${bobGen}; old handles keep edition ${lockedGen}.`;
    return `is_alive checks index and edition together, so ed. ${lockedGen} != ed. ${bobGen} fails safely.`;
  }
  if (step === 0) return "A raw slot index drops the edition bits and remembers only room offset 1.";
  if (step === 1) return "After Alice checks out, slot #1 goes back to the free list.";
  if (step === 2) return "Bob inherits the exact same room index, so the old index points straight at him.";
  return "No edition check exists, so the stale index unlocks Bob's occupied room by mistake.";
}

export function EntityLab({ wasm }: EntityLabProps) {
  const [mode, setMode] = useState<LabMode>("safe");
  const [snap, setSnap] = useState<EntityDemoSnap>(() => wasm.entStep(0));

  const isSafe = mode === "safe";
  const occupants = deriveRoomOccupants(snap.handles);
  const heroRoom = occupants[1];
  const lockedHandle = snap.handles.find((h) => h.raw === snap.locked_raw) ?? null;

  const heroAlive = Boolean(heroRoom && heroRoom.alive);
  const bobInRoom = snap.step >= 2 && heroAlive;
  const bobGen = bobInRoom && heroRoom ? heroRoom.gen : snap.locked_gen + 1;
  const cardSwiped = snap.step === 3;
  const blockedSafe = isSafe && cardSwiped && snap.last_fire_blocked;
  const bargedRaw = !isSafe && cardSwiped && heroAlive;

  const cta = getStepCta(snap.step);
  const outcome = getOutcome(mode, snap, bobGen);
  const code = isSafe ? SAFE_CODE : RAW_CODE;
  const codeHighlightLine = snap.step + 1;
  const codeNote = getCodeNote(mode, snap.step, snap.locked_gen, bobGen);

  const progressTone = bargedRaw
    ? "is-coral"
    : snap.step === 1 || snap.step === 2
      ? "is-amber"
      : blockedSafe
        ? "is-teal"
        : "";

  const readerLedColor = blockedSafe
    ? "#3ec9a7"
    : bargedRaw
      ? "#ff6b72"
      : snap.step === 1 || snap.step === 2
        ? "#f4b942"
        : "#5fa8ff";

  const plaqueStroke = blockedSafe
    ? "rgba(62, 201, 167, 0.7)"
    : bargedRaw
      ? "rgba(242, 84, 91, 0.85)"
      : snap.step >= 1
        ? "rgba(244, 185, 66, 0.65)"
        : "rgba(255, 255, 255, 0.22)";

  const keycardClass = blockedSafe
    ? "ent-keycard-group is-swiped-safe"
    : bargedRaw
      ? "ent-keycard-group is-swiped-raw"
      : snap.step === 2
        ? "ent-keycard-group is-ready"
        : "ent-keycard-group";

  return (
    <LabCard
      eyebrow="Lab 01"
      title="Hotel Room Keycards"
      goal="Check Alice out of Room 102, check Bob into the same room, then swipe Alice's old keycard."
      modes={[
        { id: "safe", label: "EntityId (Safe)" },
        { id: "raw", label: "Raw Index (Bug)" },
      ]}
      activeMode={mode}
      onModeChange={(id) => setMode(id as LabMode)}
      onReset={() => setSnap(wasm.entStep(0))}
      controls={
        <button
          type="button"
          className={`cta-btn is-primary${cta.pulse ? " is-pulse" : ""}`}
          onClick={() => setSnap(wasm.entStep(cta.nextStep))}
        >
          {cta.label}
        </button>
      }
      outcome={outcome}
      code={code}
      codeLang="blood"
      codeHighlightLine={codeHighlightLine}
      codeNote={codeNote}
    >
      <div className="ent-stage">
        <svg
          className="ent-scene"
          viewBox="0 0 680 225"
          role="img"
          aria-label={`Hotel hallway with Room 102 at step ${snap.step} in ${isSafe ? "EntityId safe" : "raw index bug"} mode`}
        >
          <defs>
            <linearGradient id="ent-wall-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#121520" />
              <stop offset="68%" stopColor="#191d2b" />
              <stop offset="100%" stopColor="#141824" />
            </linearGradient>
            <radialGradient id="ent-sconce-glow" cx="50%" cy="38%" r="50%">
              <stop offset="0%" stopColor="#f4b942" stopOpacity="0.34" />
              <stop offset="55%" stopColor="#f4b942" stopOpacity="0.1" />
              <stop offset="100%" stopColor="#f4b942" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="ent-carpet-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2c1922" />
              <stop offset="48%" stopColor="#3c1e28" />
              <stop offset="100%" stopColor="#1f1219" />
            </linearGradient>
            <linearGradient id="ent-door-wood" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2d262b" />
              <stop offset="100%" stopColor="#211b21" />
            </linearGradient>
            <linearGradient id="ent-door-hero" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#3a2c2e" />
              <stop offset="100%" stopColor="#261d21" />
            </linearGradient>
            <linearGradient id="ent-room-spill" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#f2545b" stopOpacity="0.62" />
              <stop offset="100%" stopColor="#f4b942" stopOpacity="0.18" />
            </linearGradient>
            <linearGradient id="ent-card-face" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#283044" />
              <stop offset="100%" stopColor="#171b27" />
            </linearGradient>
            <radialGradient id="ent-led-glow-safe" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#3ec9a7" stopOpacity="0.85" />
              <stop offset="100%" stopColor="#3ec9a7" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="ent-led-glow-raw" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ff6b72" stopOpacity="0.9" />
              <stop offset="100%" stopColor="#ff6b72" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="ent-led-glow-amber" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f4b942" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#f4b942" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Back wall */}
          <rect x="0" y="0" width="680" height="184" fill="url(#ent-wall-grad)" />

          {/* Crown molding */}
          <rect x="0" y="0" width="680" height="10" fill="#0d1018" />
          <line x1="0" y1="10" x2="680" y2="10" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
          <line x1="0" y1="14" x2="680" y2="14" stroke="rgba(244,185,66,0.16)" strokeWidth="1" />

          {/* Wainscoting */}
          <rect x="0" y="132" width="680" height="52" fill="#171b27" />
          <line x1="0" y1="132" x2="680" y2="132" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
          <line x1="0" y1="136" x2="680" y2="136" stroke="rgba(0,0,0,0.4)" strokeWidth="1" />
          {[28, 229, 373, 517].map((wx) => (
            <rect
              key={wx}
              x={wx}
              y="143"
              width="30"
              height="31"
              rx="2"
              fill="none"
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
            />
          ))}

          {/* Baseboard */}
          <rect x="0" y="177" width="680" height="7" fill="#0e1119" />
          <line x1="0" y1="177" x2="680" y2="177" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />

          {/* Floor & carpet runner */}
          <rect x="0" y="184" width="680" height="41" fill="#0c0e14" />
          <polygon points="18,184 662,184 676,225 4,225" fill="url(#ent-carpet-grad)" />
          <line x1="20" y1="189" x2="660" y2="189" stroke="rgba(244,185,66,0.34)" strokeWidth="1.2" />
          <line x1="8" y1="217" x2="672" y2="217" stroke="rgba(244,185,66,0.28)" strokeWidth="1.2" />
          <line x1="16" y1="203" x2="664" y2="203" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="8 10" />

          {/* Warm wall sconces */}
          {SCONCE_XS.map((sx) => (
            <g key={sx}>
              <ellipse cx={sx} cy="56" rx="58" ry="52" fill="url(#ent-sconce-glow)" />
              <rect x={sx - 7} y="44" width="14" height="22" rx="3" fill="#2c2620" stroke="#9b7b3e" strokeWidth="1" />
              <polygon points={`${sx - 9},48 ${sx + 9},48 ${sx + 6},34 ${sx - 6},34`} fill="#f7cf74" />
              <rect x={sx - 5} y="37" width="10" height="8" rx="1" fill="#fff2cc" opacity="0.72" />
              <rect x={sx - 2} y="66" width="4" height="6" rx="1" fill="#b7914a" />
            </g>
          ))}

          {/* Four hotel doors */}
          {ROOM_XS.map((cx, idx) => {
            const x = cx - DOOR_W / 2;
            const roomNum = 101 + idx;
            const occ = occupants[idx];
            const isHero = idx === 1;
            const isAlive = Boolean(occ && occ.alive);
            const guestLabel =
              idx === 3 && !isAlive
                ? "Vacant"
                : isHero
                  ? snap.step === 1
                    ? "Vacant"
                    : bobInRoom
                      ? "Bob"
                      : "Alice"
                  : isAlive && occ
                    ? occ.role
                    : "Vacant";

            const editionText = isHero
              ? snap.step === 1
                ? "ed. 1 off"
                : `ed. ${bobInRoom ? bobGen : snap.locked_gen}`
              : isAlive && occ
                ? `ed. ${occ.gen}`
                : "free";

            const statusColor = isHero
              ? blockedSafe
                ? "#3ec9a7"
                : bargedRaw
                  ? "#ff6b72"
                  : snap.step === 1 || snap.step === 2
                    ? "#f4b942"
                    : "#a5aec0"
              : isAlive
                ? "#8ce0c5"
                : "#6f788c";

            return (
              <g key={roomNum}>
                {/* Subtle hero ceiling highlight */}
                {isHero && (
                  <rect
                    x={x - 12}
                    y="18"
                    width={DOOR_W + 24}
                    height="164"
                    rx="8"
                    fill={
                      blockedSafe
                        ? "rgba(62, 201, 167, 0.06)"
                        : bargedRaw
                          ? "rgba(242, 84, 91, 0.1)"
                          : "rgba(244, 185, 66, 0.04)"
                    }
                  />
                )}

                {/* Outer doorframe */}
                <rect
                  x={x - 6}
                  y={DOOR_Y - 6}
                  width={DOOR_W + 12}
                  height={DOOR_H + 6}
                  rx="4"
                  fill="#0c0e14"
                  stroke={isHero ? plaqueStroke : "rgba(255,255,255,0.12)"}
                  strokeWidth={isHero ? "1.6" : "1"}
                />

                {/* Room interior glow when raw index barges into Room 102 */}
                {isHero && bargedRaw && (
                  <rect
                    x={x}
                    y={DOOR_Y}
                    width={DOOR_W}
                    height={DOOR_H}
                    fill="url(#ent-room-spill)"
                  />
                )}

                {/* Room door panel */}
                <g className={isHero && bargedRaw ? "ent-door-leaf is-ajar" : "ent-door-leaf"}>
                  <rect
                    x={x}
                    y={DOOR_Y}
                    width={DOOR_W}
                    height={DOOR_H}
                    fill={isHero ? "url(#ent-door-hero)" : "url(#ent-door-wood)"}
                    stroke="rgba(255,255,255,0.08)"
                    strokeWidth="1"
                  />

                  {/* Inset door panels */}
                  <rect
                    x={x + 12}
                    y={DOOR_Y + 12}
                    width={DOOR_W - 24}
                    height="46"
                    rx="2"
                    fill="none"
                    stroke="rgba(255,255,255,0.08)"
                    strokeWidth="1.1"
                  />
                  <rect
                    x={x + 12}
                    y={DOOR_Y + 66}
                    width={DOOR_W - 24}
                    height="44"
                    rx="2"
                    fill="none"
                    stroke="rgba(255,255,255,0.07)"
                    strokeWidth="1.1"
                  />

                  {/* Brass peephole */}
                  <circle cx={cx} cy={DOOR_Y + 28} r="2.8" fill="#c79e52" stroke="#18130d" strokeWidth="0.8" />
                  <circle cx={cx} cy={DOOR_Y + 28} r="1.2" fill="#0d0f16" />

                  {/* Guest nameplate inside upper panel */}
                  <rect
                    x={cx - 32}
                    y={DOOR_Y + 38}
                    width="64"
                    height="15"
                    rx="3"
                    fill="rgba(12,14,20,0.72)"
                    stroke={isHero && (blockedSafe || bargedRaw) ? statusColor : "rgba(255,255,255,0.12)"}
                    strokeWidth="0.9"
                  />
                  <text
                    x={cx}
                    y={DOOR_Y + 49}
                    textAnchor="middle"
                    fontFamily="var(--mono)"
                    fontSize="9.5"
                    fontWeight="600"
                    fill={guestLabel === "Vacant" ? "#8b93a7" : "#f2f4f8"}
                  >
                    {guestLabel}
                  </text>

                  {/* Edition plaque in lower panel */}
                  <rect
                    x={cx - 28}
                    y={DOOR_Y + 78}
                    width="56"
                    height="18"
                    rx="4"
                    fill="rgba(12,14,20,0.68)"
                    stroke={isHero ? plaqueStroke : "rgba(255,255,255,0.1)"}
                    strokeWidth="1"
                  />
                  <text
                    x={cx}
                    y={DOOR_Y + 90}
                    textAnchor="middle"
                    fontFamily="var(--mono)"
                    fontSize="9.2"
                    fontWeight={isHero ? "700" : "500"}
                    fill={statusColor}
                  >
                    {editionText}
                  </text>

                  {/* Brass door handle */}
                  <rect x={x + DOOR_W - 22} y={DOOR_Y + 61} width="14" height="4" rx="2" fill="#c9a152" />
                  <circle cx={x + DOOR_W - 20} cy={DOOR_Y + 63} r="2.8" fill="#8e6f31" />
                </g>

                {/* Brass room number header plaque */}
                <rect
                  x={cx - 24}
                  y={DOOR_Y - 26}
                  width="48"
                  height="16"
                  rx="3"
                  fill={isHero ? "#2c241b" : "#1c1f2c"}
                  stroke={isHero ? "#d4ab5a" : "rgba(255,255,255,0.18)"}
                  strokeWidth="1"
                />
                <text
                  x={cx}
                  y={DOOR_Y - 14.5}
                  textAnchor="middle"
                  fontFamily="var(--mono)"
                  fontSize="10.5"
                  fontWeight="700"
                  fill={isHero ? "#f8df9c" : "#d9dfec"}
                >
                  {roomNum}
                </text>

                {/* Tiny floor slot label */}
                <text
                  x={cx}
                  y="207"
                  textAnchor="middle"
                  fontFamily="var(--mono)"
                  fontSize="9"
                  fill={isHero ? "#d4dbea" : "rgba(255,255,255,0.34)"}
                >
                  slot #{idx}
                </text>
              </g>
            );
          })}

          {/* Subtle resting-spot pedestal label on the left wall */}
          <text
            x="62"
            y="102"
            textAnchor="middle"
            fontFamily="var(--mono)"
            fontSize="8.2"
            letterSpacing="0.08em"
            fill="rgba(255,255,255,0.42)"
          >
            SAVED CARD
          </text>
          <rect
            x="14"
            y="114"
            width="96"
            height="54"
            rx="7"
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Subtle anticipation arc before swiping */}
          {snap.step === 2 && (
            <path
              d="M 118 128 C 194 94, 286 90, 361 118"
              fill="none"
              stroke={isSafe ? "rgba(62,201,167,0.62)" : "rgba(242,84,91,0.66)"}
              strokeWidth="1.6"
              strokeDasharray="4 4"
            />
          )}

          {/* Crisp outcome pill right above Room 102 after swipe */}
          {cardSwiped && (
            <g className="ent-callout">
              <rect
                x={blockedSafe ? 246 : 236}
                y="8"
                width={blockedSafe ? 140 : 160}
                height="21"
                rx="10.5"
                fill={blockedSafe ? "rgba(18, 42, 39, 0.96)" : "rgba(56, 20, 26, 0.96)"}
                stroke={blockedSafe ? "#3ec9a7" : "#f2545b"}
                strokeWidth="1.3"
              />
              <text
                x="316"
                y="22"
                textAnchor="middle"
                fontFamily="var(--mono)"
                fontSize="9.8"
                fontWeight="700"
                fill={blockedSafe ? "#a9f5e1" : "#ffc5c8"}
              >
                {blockedSafe
                  ? `BLOCKED: ed. ${snap.locked_gen} != ${bobGen}`
                  : "BARGED IN: slot #1"}
              </text>
            </g>
          )}

          {/* Charming illustrated Room Service Keycard prop */}
          <g className={keycardClass}>
            {/* Card shadow */}
            <rect
              x="14"
              y="118"
              width="96"
              height="54"
              rx="7"
              fill="rgba(0,0,0,0.48)"
            />
            {/* Card body */}
            <rect
              x="14"
              y="114"
              width="96"
              height="54"
              rx="7"
              fill="url(#ent-card-face)"
              stroke={
                blockedSafe
                  ? "#3ec9a7"
                  : bargedRaw
                    ? "#f2545b"
                    : "#d4ab5a"
              }
              strokeWidth="1.5"
            />
            {/* Magnetic stripe */}
            <rect x="14" y="123" width="96" height="8" fill="#0b0d13" />
            {/* Gold chip */}
            <rect x="21" y="139" width="13" height="10" rx="2" fill="#d4ab5a" />
            <line x1="27.5" y1="139" x2="27.5" y2="149" stroke="#6c511f" strokeWidth="0.9" />
            <line x1="21" y1="144" x2="34" y2="144" stroke="#6c511f" strokeWidth="0.9" />

            {/* Keycard text */}
            <text
              x="39"
              y="143"
              fontFamily="var(--mono)"
              fontSize="7.4"
              fontWeight="700"
              fill="#f8df9c"
            >
              ROOM SERVICE
            </text>
            <text
              x="39"
              y="155"
              fontFamily="var(--mono)"
              fontSize="8.2"
              fontWeight="600"
              fill="#f2f4f8"
            >
              {isSafe ? `102 · ed. ${snap.locked_gen}` : "102 · slot #1"}
            </text>
            {!isSafe && (
              <text
                x="102"
                y="163"
                textAnchor="end"
                fontFamily="var(--mono)"
                fontSize="6.8"
                fill="#ff8a90"
              >
                no edition
              </text>
            )}
          </g>

          {/* Hero Room 102 electronic keycard reader rendered above card edge so LED glow stays crisp */}
          <g>
            <ellipse
              className="ent-led-halo"
              cx="372"
              cy={DOOR_Y + 58}
              rx={blockedSafe || bargedRaw ? 24 : 14}
              ry={blockedSafe || bargedRaw ? 24 : 14}
              fill={
                blockedSafe
                  ? "url(#ent-led-glow-safe)"
                  : bargedRaw
                    ? "url(#ent-led-glow-raw)"
                    : "url(#ent-led-glow-amber)"
              }
              opacity={snap.step === 0 ? 0.35 : 0.95}
            />
            <rect
              x="365"
              y={DOOR_Y + 48}
              width="14"
              height="26"
              rx="3"
              fill="#1b202e"
              stroke="#b7914a"
              strokeWidth="1.2"
            />
            <circle
              cx="372"
              cy={DOOR_Y + 56}
              r="3.2"
              fill={readerLedColor}
            />
            <rect
              x="368"
              y={DOOR_Y + 63}
              width="8"
              height="7"
              rx="1"
              fill="#0d1018"
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="0.7"
            />
          </g>
        </svg>

        <div className="ent-footer">
          <div
            className="ent-progress"
            aria-label={`Progress: step ${snap.step + 1} of 4, ${STEP_LABELS[snap.step]}`}
          >
            <div className="ent-progress-track" aria-hidden="true">
              <div
                className={`ent-progress-fill${progressTone ? ` ${progressTone}` : ""}`}
                style={{ width: `${(snap.step / 3) * 100}%` }}
              />
            </div>
            {STEP_LABELS.map((label, idx) => {
              const isDone = idx < snap.step;
              const isCurrent = idx === snap.step;
              const toneClass = isCurrent && progressTone ? ` ${progressTone}` : "";
              return (
                <div
                  key={label}
                  className={`ent-progress-step${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}${toneClass}`}
                >
                  <span className="ent-progress-dot" aria-hidden="true" />
                  <span className="ent-progress-label">{label}</span>
                </div>
              );
            })}
          </div>

          {isSafe && lockedHandle && (
            <div className="ent-bit-strip" aria-label="64-bit EntityId layout for Alice's keycard">
              <div className="ent-bit-cell">
                <span className="ent-bit-k">flags (4b)</span>
                <span className="ent-bit-v">{lockedHandle.flags}</span>
              </div>
              <div
                className={`ent-bit-cell${blockedSafe ? " is-gen-mismatch" : " is-gen"}`}
              >
                <span className="ent-bit-k">generation (28b)</span>
                <span className="ent-bit-v">
                  ed. {lockedHandle.gen}
                  {bobInRoom ? ` vs ${bobGen}` : ""}
                </span>
              </div>
              <div className="ent-bit-cell">
                <span className="ent-bit-k">index (32b)</span>
                <span className="ent-bit-v">#{lockedHandle.index}</span>
              </div>
              <div className="ent-bit-cell">
                <span className="ent-bit-k">raw u64 hex</span>
                <span className="ent-bit-v">{lockedHandle.hex}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </LabCard>
  );
}
