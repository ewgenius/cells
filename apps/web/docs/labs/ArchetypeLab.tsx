import { Fragment, useReducer } from "react";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardOutcome } from "../components/LabCard.tsx";
import type { ArchetypeDemoSnap, ArchetypeEntitySnap, DocsWasm } from "../wasm.ts";
import "./ArchetypeLab.css";

interface ArchetypeLabProps {
  wasm: DocsWasm;
}

type GuidePhase = "luggage" | "light" | "done";

type LabActionKind =
  | { kind: "idle" }
  | { kind: "select"; name: string }
  | { kind: "luggage"; name: string; added: boolean; from: string; to: string; raw: string }
  | { kind: "light"; name: string; turnedOn: boolean; raw: string };

interface LabState {
  snap: ArchetypeDemoSnap;
  selectedRaw: string;
  action: LabActionKind;
  seq: number;
  guide: GuidePhase;
}

type LabEvent =
  | { type: "selected"; entity: ArchetypeEntitySnap }
  | { type: "toggled_luggage"; next: ArchetypeDemoSnap; name: string; added: boolean; raw: string }
  | { type: "toggled_light"; next: ArchetypeDemoSnap; name: string; turnedOn: boolean; raw: string }
  | { type: "reset"; next: ArchetypeDemoSnap };

const ARCH_ORDER = [
  "seat + luggage + vip",
  "seat + luggage",
  "seat + vip",
  "seat",
  "luggage + vip",
  "luggage",
  "vip",
  "empty",
];

const ARCHETYPE_CODE = `let seat = w.register_component(StorageMode.Table)
let luggage = w.register_component(StorageMode.Table)
let vip = w.register_component(StorageMode.Tag)
let light = w.register_component(StorageMode.Sparse)

w.set_word(passenger, luggage, 100)    // moves row to new car
w.remove_component(passenger, luggage) // moves row to new car
w.set_word(passenger, light, 1)        // side map, 0 moves
w.remove_component(passenger, light)   // side map, 0 moves`;

function assertNever(x: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(x)}`);
}

function labReducer(state: LabState, event: LabEvent): LabState {
  switch (event.type) {
    case "selected":
      return {
        ...state,
        selectedRaw: event.entity.raw,
        action: { kind: "select", name: event.entity.label },
      };
    case "toggled_luggage":
      return {
        snap: event.next,
        selectedRaw: event.raw,
        seq: state.seq + 1,
        guide: state.guide === "luggage" ? "light" : state.guide,
        action: {
          kind: "luggage",
          name: event.name,
          added: event.added,
          from: event.next.last_from,
          to: event.next.last_to,
          raw: event.raw,
        },
      };
    case "toggled_light":
      return {
        snap: event.next,
        selectedRaw: event.raw,
        seq: state.seq + 1,
        guide: state.guide === "light" ? "done" : state.guide,
        action: {
          kind: "light",
          name: event.name,
          turnedOn: event.turnedOn,
          raw: event.raw,
        },
      };
    case "reset":
      return {
        snap: event.next,
        selectedRaw: event.next.entities[0]?.raw ?? "0",
        seq: 0,
        guide: "luggage",
        action: { kind: "idle" },
      };
    default:
      return assertNever(event);
  }
}

function initLabState(wasm: DocsWasm): LabState {
  const snap = wasm.archSnap();
  return {
    snap,
    selectedRaw: snap.entities[0]?.raw ?? "0",
    action: { kind: "idle" },
    seq: 0,
    guide: "luggage",
  };
}

interface CarGroup {
  label: string;
  rows: ArchetypeEntitySnap[];
}

function groupCars(entities: ArchetypeEntitySnap[]): CarGroup[] {
  const byLabel = new Map<string, ArchetypeEntitySnap[]>();
  for (const e of entities) {
    const existing = byLabel.get(e.arch_label);
    if (existing) {
      existing.push(e);
    } else {
      byLabel.set(e.arch_label, [e]);
    }
  }
  const labels = Array.from(byLabel.keys()).sort((a, b) => {
    const ia = ARCH_ORDER.indexOf(a);
    const ib = ARCH_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  return labels.map((label) => ({
    label,
    rows: byLabel.get(label) ?? [],
  }));
}

function carAccentClass(label: string): string {
  const hasLuggage = label.includes("luggage");
  const hasVip = label.includes("vip");
  if (hasLuggage && hasVip) return "is-luggage-vip";
  if (hasLuggage) return "is-luggage";
  if (hasVip) return "is-vip";
  return "";
}

function avatarColorClass(label: string): string {
  const lower = label.toLowerCase();
  if (lower === "maya") return "is-maya";
  if (lower === "leo") return "is-leo";
  if (lower === "sam") return "is-sam";
  if (lower === "nora") return "is-nora";
  return "is-guest";
}

function initialsFor(label: string): string {
  const clean = label.trim();
  if (clean.length === 0) return "?";
  return clean.slice(0, 2).toUpperCase();
}

function buildOutcome(
  action: LabActionKind,
  selected: ArchetypeEntitySnap | null,
  rowMoves: number,
): { outcome: LabCardOutcome; highlightLine?: number; note: string } {
  switch (action.kind) {
    case "luggage":
      return {
        outcome: {
          badge: "Car Change +1",
          tone: "coral",
          text: `${action.name} ${action.added ? "packed" : "dropped"} luggage and moved from [${action.from}] to [${action.to}].`,
        },
        highlightLine: action.added ? 6 : 7,
        note: "Table columns are packed per archetype signature, so adding or removing luggage copies the row into a new train car.",
      };
    case "light":
      return {
        outcome: {
          badge: "No Car Change",
          tone: "teal",
          text: `${action.name}'s reading light clicked ${action.turnedOn ? "on" : "off"}. Car Changes stayed ${rowMoves}.`,
        },
        highlightLine: action.turnedOn ? 8 : 9,
        note: "Sparse components live in a separate side map keyed by entity ID, so toggling them never moves archetype rows.",
      };
    case "select": {
      const luggageText = selected?.has_hp ? "with luggage" : "without luggage";
      const lightText = selected?.has_light ? "light on" : "light off";
      return {
        outcome: {
          badge: "Selected",
          tone: "neutral",
          text: `${action.name} is seated in [${selected?.arch_label ?? ""}] (${luggageText}, ${lightText}).`,
        },
        highlightLine: undefined,
        note: "Toggle luggage to force a car move, or flip the reading light to update Sparse storage in place.",
      };
    }
    case "idle":
      return {
        outcome: {
          badge: "Ready",
          tone: "neutral",
          text: selected
            ? `${selected.label} is selected in [${selected.arch_label}]. Compare toggling Table luggage vs the Sparse light.`
            : "Click any passenger to compare Table and Sparse storage.",
        },
        highlightLine: undefined,
        note: "Table and Tag components decide which train car holds a passenger. Sparse attachments never move cars.",
      };
  }
}

function WheelSvg() {
  return (
    <svg className="arch-wheel-svg" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" fill="#2a3142" stroke="#8592ad" strokeWidth="1.5" />
      <circle cx="8" cy="8" r="2.2" fill="#b4bfd4" />
    </svg>
  );
}

function SuitcaseSvg() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5.5 5V3.8A1.3 1.3 0 0 1 6.8 2.5h2.4a1.3 1.3 0 0 1 1.3 1.3V5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="2.2" y="5" width="11.6" height="8.5" rx="1.8" stroke="currentColor" strokeWidth="1.6" fill="rgba(95, 168, 255, 0.25)" />
      <path d="M5.5 5.2v8M10.5 5.2v8" stroke="currentColor" strokeWidth="1.1" opacity="0.65" />
    </svg>
  );
}

function LampSvg({ lit }: { lit: boolean }) {
  return (
    <svg className="arch-lamp-svg" width="28" height="14" viewBox="0 0 28 14" aria-hidden="true">
      <path d="M14 0v3" stroke="#6f7c96" strokeWidth="1.8" strokeLinecap="round" />
      <path
        d="M8.5 8.5C8.5 5.5 11 3 14 3s5.5 2.5 5.5 5.5H8.5Z"
        fill={lit ? "#4a5368" : "#2b3242"}
        stroke={lit ? "#f4b942" : "#566178"}
        strokeWidth="1.2"
      />
      <ellipse
        cx="14"
        cy="9.2"
        rx="4"
        ry="2.2"
        fill={lit ? "#ffe394" : "#1c212e"}
      />
    </svg>
  );
}

export function ArchetypeLab({ wasm }: ArchetypeLabProps) {
  const [state, dispatch] = useReducer(labReducer, wasm, initLabState);
  const { snap, selectedRaw, action, seq, guide } = state;

  const selected = snap.entities.find((e) => e.raw === selectedRaw) ?? snap.entities[0] ?? null;
  const cars = groupCars(snap.entities);
  const feedback = buildOutcome(action, selected, snap.row_moves);

  const metricTone =
    action.kind === "luggage" ? "is-coral" : action.kind === "light" ? "is-teal" : "";

  const handleToggleLuggage = () => {
    if (!selected) return;
    const added = !selected.has_hp;
    const next = wasm.archToggle(selected.raw, 1);
    dispatch({
      type: "toggled_luggage",
      next,
      name: selected.label,
      added,
      raw: selected.raw,
    });
  };

  const handleToggleLight = () => {
    if (!selected) return;
    const turnedOn = !selected.has_light;
    const next = wasm.archToggle(selected.raw, 3);
    dispatch({
      type: "toggled_light",
      next,
      name: selected.label,
      turnedOn,
      raw: selected.raw,
    });
  };

  const handleReset = () => {
    const next = wasm.archReset();
    dispatch({ type: "reset", next });
  };

  return (
    <LabCard
      eyebrow="Lab 02"
      title="Train Cars & Reading Lights"
      goal="Each train car is one archetype table. Pack luggage to move a passenger between cars, or flip their Sparse reading light without moving a single row."
      onReset={handleReset}
      controls={
        <>
          <button
            type="button"
            className={`cta-btn is-primary${guide === "luggage" ? " is-pulse" : ""}`}
            onClick={handleToggleLuggage}
            disabled={!selected}
          >
            Toggle Luggage (Table)
          </button>
          <button
            type="button"
            className={`cta-btn is-amber${guide === "light" ? " is-pulse" : ""}`}
            onClick={handleToggleLight}
            disabled={!selected}
          >
            Flip Reading Light (Sparse)
          </button>
        </>
      }
      outcome={feedback.outcome}
      code={ARCHETYPE_CODE}
      codeLang="blood"
      codeHighlightLine={feedback.highlightLine}
      codeNote={feedback.note}
    >
      <div className="arch-stage">
        <div className="arch-stage-bar">
          <span className="click-cue">
            Click any passenger, then toggle luggage or reading light
          </span>

          <div
            key={`${snap.row_moves}-${action.kind}-${seq}`}
            className={`arch-metric-pill${metricTone ? ` ${metricTone}` : ""}`}
            aria-live="polite"
          >
            <span className="arch-metric-dot" aria-hidden="true" />
            <span>
              Car Changes: <span className="arch-metric-value">{snap.row_moves}</span>
            </span>
          </div>
        </div>

        <div className="arch-rail-scroll">
          <div className="arch-rail-scene" role="region" aria-label="Train cars grouped by archetype signature">
            <div className="arch-train-row">
              {cars.map((car, carIdx) => {
                const isTargetCar =
                  action.kind === "luggage" && car.label === action.to;

                return (
                  <Fragment key={car.label}>
                    {carIdx > 0 && (
                      <div className="arch-coupler" aria-hidden="true">
                        <span className="arch-coupler-bar" />
                        <span className="arch-coupler-pin" />
                      </div>
                    )}

                    <section
                      className={`arch-car ${carAccentClass(car.label)}${isTargetCar ? " is-target" : ""}`}
                      aria-label={`Train car ${car.label}`}
                    >
                      <div className="arch-car-roof" aria-hidden="true">
                        <span className="arch-car-roof-stripe" />
                      </div>

                      <div className="arch-car-body">
                        <header className="arch-car-head">
                          <span className="arch-car-sig">[{car.label}]</span>
                          <span className="arch-car-count">
                            {car.rows.length} {car.rows.length === 1 ? "row" : "rows"}
                          </span>
                        </header>

                        <div className="arch-car-cabin">
                          {car.rows.map((passenger) => {
                            const isSelected = selected?.raw === passenger.raw;
                            const isMoved =
                              action.kind === "luggage" && action.raw === passenger.raw;
                            const isLampFlick =
                              action.kind === "light" && action.raw === passenger.raw;

                            const seatClasses = [
                              "arch-seat-btn",
                              passenger.has_light ? "is-lit" : "",
                              isSelected ? "is-selected" : "",
                              isMoved ? "is-moved" : "",
                              isLampFlick ? "is-lamp-flick" : "",
                            ]
                              .filter(Boolean)
                              .join(" ");

                            return (
                              <button
                                key={`${passenger.raw}-${isMoved || isLampFlick ? seq : 0}`}
                                type="button"
                                className={seatClasses}
                                aria-pressed={isSelected}
                                onClick={() => dispatch({ type: "selected", entity: passenger })}
                                aria-label={`${passenger.label}, car ${car.label}, luggage ${passenger.has_hp ? "yes" : "no"}, vip ${passenger.has_active ? "yes" : "no"}, reading light ${passenger.has_light ? "on" : "off"}`}
                              >
                                {isSelected && (
                                  <span className="arch-selected-tag">Selected</span>
                                )}

                                <span className="arch-seat-inner">
                                  <span className="arch-lamp-wrap" aria-hidden="true">
                                    <span className="arch-lamp-cone" />
                                    <LampSvg lit={passenger.has_light} />
                                  </span>

                                  <span
                                    className={`arch-avatar ${avatarColorClass(passenger.label)}`}
                                    aria-hidden="true"
                                  >
                                    {initialsFor(passenger.label)}
                                  </span>

                                  <span className="arch-seat-name">{passenger.label}</span>

                                  <span className="arch-traits">
                                    {(passenger.has_hp || passenger.has_active) ? (
                                      <span className="arch-trait-row">
                                        {passenger.has_hp && (
                                          <span className="arch-trait-luggage" title="Table component: luggage">
                                            <SuitcaseSvg />
                                            <span>bag</span>
                                          </span>
                                        )}
                                        {passenger.has_active && (
                                          <span className="arch-trait-vip" title="Tag component: vip">
                                            VIP
                                          </span>
                                        )}
                                      </span>
                                    ) : (
                                      <span className="arch-trait-bare">seat only</span>
                                    )}

                                    {passenger.has_light && (
                                      <span className="arch-trait-light" title="Sparse component: reading light">
                                        light on
                                      </span>
                                    )}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="arch-undercarriage" aria-hidden="true">
                        <span className="arch-chassis-beam" />
                        <span className="arch-bogie">
                          <WheelSvg />
                          <WheelSvg />
                        </span>
                        <span className="arch-bogie">
                          <WheelSvg />
                          <WheelSvg />
                        </span>
                      </div>
                    </section>
                  </Fragment>
                );
              })}
            </div>

            <div className="arch-track" aria-hidden="true">
              <div className="arch-rail-top" />
              <div className="arch-sleepers" />
              <div className="arch-ballast" />
            </div>
          </div>
        </div>
      </div>
    </LabCard>
  );
}
