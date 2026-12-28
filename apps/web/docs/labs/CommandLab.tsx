import { useReducer } from "react";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardOutcome } from "../components/LabCard.tsx";
import type {
  CommandDemoSnap,
  CommandEntitySnap,
  CommandPendingSnap,
  DocsWasm,
} from "../wasm.ts";
import "./CommandLab.css";

interface CommandLabProps {
  wasm: DocsWasm;
}

type FlushMode = "normal" | "guarded";

type LastAction =
  | { kind: "idle" }
  | { kind: "queued-clear"; label: string }
  | { kind: "queued-seat" }
  | { kind: "rail-full" }
  | { kind: "flushed-ok"; count: number }
  | { kind: "flushed-void"; tickets: CommandPendingSnap[] }
  | { kind: "reset" };

interface LabState {
  snap: CommandDemoSnap;
  mode: FlushMode;
  action: LastAction;
  bellSeq: number;
}

type LabEvent =
  | { type: "mode-changed"; mode: FlushMode }
  | { type: "table-clicked"; snap: CommandDemoSnap; label: string }
  | { type: "seat-clicked"; snap: CommandDemoSnap; added: boolean }
  | { type: "flushed"; snap: CommandDemoSnap; prevPending: CommandPendingSnap[] }
  | { type: "reset"; snap: CommandDemoSnap };

const MAX_TOTAL_SLOTS = 12;

function assertNever(x: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(x)}`);
}

function reducer(state: LabState, event: LabEvent): LabState {
  switch (event.type) {
    case "mode-changed":
      return { ...state, mode: event.mode };
    case "table-clicked":
      return {
        ...state,
        snap: event.snap,
        action: { kind: "queued-clear", label: event.label },
      };
    case "seat-clicked":
      return {
        ...state,
        snap: event.snap,
        action: event.added ? { kind: "queued-seat" } : { kind: "rail-full" },
      };
    case "flushed": {
      if (event.snap.last_rejected) {
        return {
          ...state,
          snap: event.snap,
          bellSeq: state.bellSeq + 1,
          action: { kind: "flushed-void", tickets: event.prevPending },
        };
      }
      return {
        ...state,
        snap: event.snap,
        bellSeq: state.bellSeq + 1,
        action: { kind: "flushed-ok", count: event.prevPending.length },
      };
    }
    case "reset":
      return {
        snap: event.snap,
        mode: state.mode,
        action: { kind: "reset" },
        bellSeq: 0,
      };
    default:
      return assertNever(event);
  }
}

function isClearTicket(ticket: CommandPendingSnap): boolean {
  return ticket.op.toLowerCase().startsWith("clear");
}

function isSeatTicket(ticket: CommandPendingSnap): boolean {
  return ticket.op.toLowerCase().startsWith("seat");
}

function ticketDisplay(ticket: CommandPendingSnap): {
  kindClass: "is-clear" | "is-seat" | "is-vip";
  badge: string;
  headline: string;
  slotNote: string;
} {
  if (isClearTicket(ticket)) {
    return {
      kindClass: "is-clear",
      badge: "Despawn",
      headline: ticket.op.toUpperCase(),
      slotNote: "deferred",
    };
  }
  if (isSeatTicket(ticket)) {
    return {
      kindClass: "is-seat",
      badge: "Spawn",
      headline: "SEAT NEW TABLE",
      slotNote: "new entity",
    };
  }
  return {
    kindClass: "is-vip",
    badge: "Tag",
    headline: ticket.op.toUpperCase(),
    slotNote: "deferred",
  };
}

function TableSilhouette({
  hp,
  active,
  queued,
}: {
  hp: number;
  active: boolean;
  queued: boolean;
}) {
  const highBill = hp >= 50;
  const chairFill = queued
    ? "rgba(244, 185, 66, 0.32)"
    : active
      ? "rgba(244, 185, 66, 0.24)"
      : "rgba(165, 174, 192, 0.22)";
  const chairStroke = queued
    ? "#f4b942"
    : active
      ? "rgba(244, 185, 66, 0.65)"
      : "rgba(255, 255, 255, 0.22)";
  const tableFill = queued ? "#262321" : "#222839";
  const tableStroke = queued
    ? "#f4b942"
    : active
      ? "rgba(244, 185, 66, 0.58)"
      : "rgba(255, 255, 255, 0.2)";

  return (
    <svg
      className="cmd-table-svg"
      viewBox="0 0 96 58"
      aria-hidden="true"
    >
      {/* Seat dots */}
      <circle cx="24" cy="14" r="5.5" fill={chairFill} stroke={chairStroke} strokeWidth="1.2" />
      <circle cx="72" cy="14" r="5.5" fill={chairFill} stroke={chairStroke} strokeWidth="1.2" />
      <circle cx="24" cy="44" r="5.5" fill={chairFill} stroke={chairStroke} strokeWidth="1.2" />
      <circle cx="72" cy="44" r="5.5" fill={chairFill} stroke={chairStroke} strokeWidth="1.2" />

      {/* Tabletop shadow */}
      <rect x="20" y="15" width="56" height="32" rx="11" fill="rgba(0, 0, 0, 0.4)" />

      {/* Tabletop */}
      <rect
        x="18"
        y="12"
        width="60"
        height="32"
        rx="11"
        fill={tableFill}
        stroke={tableStroke}
        strokeWidth="1.5"
      />
      <rect
        x="22"
        y="15"
        width="52"
        height="26"
        rx="8"
        fill="none"
        stroke="rgba(255, 255, 255, 0.06)"
        strokeWidth="1"
      />

      {/* Plate / meal indicator reflecting hp */}
      {highBill ? (
        <>
          <circle cx="38" cy="28" r="8" fill="#eef1f6" stroke="#b8c0cf" strokeWidth="1" />
          <circle cx="38" cy="28" r="4.5" fill="#f2545b" opacity="0.88" />
          <circle cx="59" cy="28" r="5.5" fill="#eef1f6" stroke="#b8c0cf" strokeWidth="1" />
          <circle cx="59" cy="28" r="2.8" fill="#3ec9a7" opacity="0.9" />
        </>
      ) : (
        <>
          <circle cx="38" cy="28" r="7" fill="rgba(238, 241, 246, 0.24)" stroke="rgba(238, 241, 246, 0.48)" strokeWidth="1" />
          <rect x="52" y="21" width="14" height="14" rx="2" fill="#f7f1e3" stroke="#d1c4a8" strokeWidth="1" />
          <line x1="55" y1="25" x2="63" y2="25" stroke="#5f5547" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="55" y1="29" x2="61" y2="29" stroke="#f2545b" strokeWidth="1.2" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

function buildOutcome(state: LabState): LabCardOutcome {
  const { snap, action } = state;
  if (snap.last_rejected) {
    return {
      badge: "Voided",
      tone: "coral",
      text: snap.last_event,
    };
  }
  if (snap.pending.length > 0) {
    const noun = snap.pending.length === 1 ? "ticket" : "tickets";
    return {
      badge: `${snap.pending.length} Queued`,
      tone: "amber",
      text: snap.last_event || `${snap.pending.length} ${noun} clipped to the rail. Ring the bell to flush.`,
    };
  }
  if (action.kind === "flushed-ok") {
    return {
      badge: "Served",
      tone: "teal",
      text: snap.last_event,
    };
  }
  return {
    badge: `${snap.live} Occupied`,
    tone: "neutral",
    text: snap.last_event,
  };
}

function buildSnippetMeta(state: LabState): {
  code: string;
  highlightLine: number;
  note: string;
} {
  const { mode, snap, action } = state;
  const guarded = mode === "guarded";

  const targetMatch =
    action.kind === "queued-clear"
      ? action.label.toLowerCase().replace(/\s+/g, "_")
      : "table_2";

  const flushLine = guarded
    ? "let spawned = w.flush_commands_guarded(cb, manager_rule)?"
    : "let spawned = w.flush_commands(cb)?";

  const code = [
    "let cb = cells.CommandBuffer.new(0u32)",
    `cb.push_despawn(${targetMatch})`,
    "cb.push_spawn()",
    flushLine,
  ].join("\n");

  if (snap.last_rejected) {
    return {
      code,
      highlightLine: 4,
      note: "One blocked clear ticket voids the whole batch atomically, so the dining room stays untouched.",
    };
  }
  if (action.kind === "queued-clear" && snap.pending.length > 0) {
    return {
      code,
      highlightLine: 2,
      note: "Clear ticket waits on the rail; the table stays live in the World until flush.",
    };
  }
  if (action.kind === "queued-seat" && snap.pending.length > 0) {
    return {
      code,
      highlightLine: 3,
      note: "New guest order sits buffered in CommandBuffer alongside your other pending tickets.",
    };
  }
  if (action.kind === "flushed-ok") {
    return {
      code,
      highlightLine: 4,
      note: guarded
        ? "Manager rule passed every ticket in the batch, so all changes applied together."
        : "flush_commands applied every clipped ticket at once in a single sync point.",
    };
  }
  return {
    code,
    highlightLine: 1,
    note: "Commands stage structural edits safely on the rail before mutating the live World.",
  };
}

function queuedCountForTable(pending: CommandPendingSnap[], entity: CommandEntitySnap): number {
  let count = 0;
  for (const p of pending) {
    if (p.target === entity.raw && isClearTicket(p)) count += 1;
  }
  return count;
}

export function CommandLab({ wasm }: CommandLabProps) {
  const [state, dispatch] = useReducer(reducer, wasm, (w): LabState => ({
    snap: w.cmdSnap(),
    mode: "normal",
    action: { kind: "idle" },
    bellSeq: 0,
  }));

  const { snap, mode, action, bellSeq } = state;
  const guarded = mode === "guarded";
  const pendingCount = snap.pending.length;
  const railFull = snap.entities.length + pendingCount >= MAX_TOTAL_SLOTS;
  const hasQueuedClear = snap.pending.some(isClearTicket);
  const voidedTickets =
    snap.last_rejected && action.kind === "flushed-void" ? action.tickets : [];
  const railTickets = pendingCount > 0 ? snap.pending : voidedTickets;

  const outcome = buildOutcome(state);
  const snippet = buildSnippetMeta(state);

  const handleQueueClear = (entity: CommandEntitySnap) => {
    const nextSnap = wasm.cmdQueueDespawn(entity.raw);
    dispatch({ type: "table-clicked", snap: nextSnap, label: entity.label });
  };

  const handleQueueSeat = () => {
    const prevLen = snap.pending.length;
    const nextSnap = wasm.cmdQueueSpawn();
    dispatch({
      type: "seat-clicked",
      snap: nextSnap,
      added: nextSnap.pending.length > prevLen,
    });
  };

  const handleFlush = () => {
    if (pendingCount === 0) return;
    const prevPending = snap.pending;
    const nextSnap = wasm.cmdFlush(guarded);
    dispatch({ type: "flushed", snap: nextSnap, prevPending });
  };

  const handleReset = () => {
    dispatch({ type: "reset", snap: wasm.cmdReset() });
  };

  const railCountTone = snap.last_rejected
    ? "is-coral"
    : pendingCount > 0
      ? "is-amber"
      : "is-neutral";

  const railCountLabel = snap.last_rejected
    ? "voided"
    : pendingCount === 0
      ? "0 pending"
      : `${pendingCount} on rail`;

  return (
    <LabCard
      eyebrow="Lab 04"
      title="Kitchen Ticket Rail"
      goal="Click tables to clip Clear tickets onto the rail, then ring the bell to flush the whole batch at once."
      modes={[
        { id: "normal", label: "Normal Flush" },
        { id: "guarded", label: "Manager Rule (Block Clear)" },
      ]}
      activeMode={mode}
      onModeChange={(id) =>
        dispatch({ type: "mode-changed", mode: id === "guarded" ? "guarded" : "normal" })
      }
      onReset={handleReset}
      controls={
        <>
          <button
            type="button"
            className={`cta-btn is-primary cmd-bell-btn${pendingCount > 0 ? " is-pulse" : ""}`}
            onClick={handleFlush}
            disabled={pendingCount === 0}
          >
            <span
              key={bellSeq}
              className={`cmd-bell-icon${bellSeq > 0 ? " is-ringing" : ""}`}
              aria-hidden="true"
            >
              🔔
            </span>
            <span>Ring Service Bell (Flush)</span>
            {pendingCount > 0 && (
              <span className="cmd-bell-count">{pendingCount}</span>
            )}
          </button>

          {pendingCount > 0 ? (
            <span
              className={`cmd-ctrl-note${guarded && hasQueuedClear ? " is-warn" : ""}`}
            >
              {guarded && hasQueuedClear
                ? "Manager Rule will VOID the whole batch"
                : `${pendingCount} ${pendingCount === 1 ? "ticket" : "tickets"} waiting on rail`}
            </span>
          ) : (
            <span className="cmd-ctrl-note">
              {snap.flush_count > 0
                ? `${snap.flush_count} ${snap.flush_count === 1 ? "batch" : "batches"} served`
                : "Clip a ticket to enable the bell"}
            </span>
          )}
        </>
      }
      outcome={outcome}
      code={snippet.code}
      codeLang="blood"
      codeHighlightLine={snippet.highlightLine}
      codeNote={snippet.note}
    >
      <div className="cmd-floor">
        {/* Left: Dining Room */}
        <section className="cmd-dining" aria-label="Dining Room">
          <div className="cmd-zone-head">
            <div className="cmd-zone-title-group">
              <span className="cmd-zone-title">Dining Room</span>
              <span className="cmd-zone-count">{snap.live} occupied</span>
            </div>
            <button
              type="button"
              className="cmd-seat-btn"
              onClick={handleQueueSeat}
              disabled={railFull}
              title="Queue a new table spawn ticket"
            >
              <span aria-hidden="true">+</span>
              <span>Seat Guest</span>
            </button>
          </div>

          <div className="cmd-tables">
            {snap.entities.length === 0 ? (
              <div className="cmd-empty-room">
                <strong>Dining room is clear</strong>
                <span>Click + Seat Guest and ring the bell to seat a new table.</span>
              </div>
            ) : (
              snap.entities.map((entity) => {
                const queuedCount = queuedCountForTable(snap.pending, entity);
                const isQueued = queuedCount > 0;
                const lowBill = entity.hp < 50;
                return (
                  <button
                    key={entity.raw}
                    type="button"
                    className={`cmd-table-card${isQueued ? " is-queued" : ""}`}
                    onClick={() => handleQueueClear(entity)}
                    aria-label={`${entity.label}, bill ${entity.hp}${entity.active ? ", VIP" : ""}${isQueued ? `, ${queuedCount} clear ticket queued` : ""}. Click to queue clear ticket.`}
                  >
                    {entity.active && (
                      <span className="cmd-vip-badge">
                        <span aria-hidden="true">★</span>
                        <span>VIP</span>
                      </span>
                    )}
                    {isQueued && (
                      <span className="cmd-pin-badge">
                        {queuedCount > 1 ? `Queued ×${queuedCount}` : "Queued"}
                      </span>
                    )}

                    <TableSilhouette
                      hp={entity.hp}
                      active={entity.active}
                      queued={isQueued}
                    />

                    <div className="cmd-table-meta">
                      <span className="cmd-table-name">{entity.label}</span>
                      <span className={`cmd-table-bill${lowBill ? " is-low" : ""}`}>
                        Bill ${entity.hp}
                      </span>
                    </div>

                    <span className="cmd-table-cue">
                      {isQueued ? "Waiting for bell" : "Click to clear"}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Center pass-through */}
        <div className="cmd-pass" aria-hidden="true">
          <span className={`cmd-pass-chip${pendingCount > 0 ? " is-active" : ""}`}>
            →
          </span>
        </div>

        {/* Right: Kitchen Order Rail */}
        <section className="cmd-rail-zone" aria-label="Kitchen Order Rail">
          <div className="cmd-zone-head">
            <div className="cmd-zone-title-group">
              <span className="cmd-zone-title">Kitchen Order Rail</span>
            </div>
            <span className={`cmd-zone-count ${railCountTone}`}>
              {railCountLabel}
            </span>
          </div>

          <div className="cmd-rail-frame">
            <div className="cmd-rail-bar" aria-hidden="true">
              <span className="cmd-rail-screw" />
              <span className="cmd-rail-etch">CommandBuffer</span>
              <span className="cmd-rail-screw" />
            </div>

            {railTickets.length > 0 ? (
              <div
                className={`cmd-tickets${snap.last_rejected && pendingCount === 0 ? " is-voided" : ""}`}
                aria-label={`${railTickets.length} order tickets`}
              >
                {railTickets.map((ticket, i) => {
                  const view = ticketDisplay(ticket);
                  const orderNum = String(i + 1).padStart(2, "0");
                  return (
                    <div
                      key={`${ticket.op}-${ticket.target}-${i}-${snap.last_rejected ? "v" : "q"}`}
                      className={`cmd-ticket ${view.kindClass}`}
                    >
                      <div className="cmd-ticket-top">
                        <span>#{orderNum}</span>
                        <span>TICKET</span>
                      </div>
                      <span className="cmd-ticket-kind">{view.badge}</span>
                      <div className="cmd-ticket-body">{view.headline}</div>
                      <div className="cmd-ticket-foot">
                        <span>{view.slotNote}</span>
                        <span>{snap.last_rejected && pendingCount === 0 ? "void" : "hold"}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="cmd-rail-empty">
                <span className="cmd-rail-empty-title">No tickets clipped</span>
                <span className="cmd-rail-empty-sub">
                  Click any table to queue a clear, or tap + Seat Guest.
                </span>
              </div>
            )}

            {snap.last_rejected && pendingCount === 0 && (
              <div className="cmd-void-overlay" role="img" aria-label="VOID stamp: batch rejected">
                <div className="cmd-void-stamp">
                  <span className="cmd-void-word">VOID</span>
                  <span className="cmd-void-sub">Batch Rejected</span>
                </div>
                <span className="cmd-void-caption">
                  Dining room untouched
                </span>
              </div>
            )}

            <div
              className={`cmd-guard-strip${
                snap.last_rejected && pendingCount === 0
                  ? " is-void"
                  : guarded
                    ? " is-guarded"
                    : ""
              }`}
            >
              <span className="cmd-guard-dot" aria-hidden="true" />
              <span>
                {snap.last_rejected && pendingCount === 0
                  ? "Guard rejected occupied table clear"
                  : guarded
                    ? "Manager Rule ON: clears void the batch"
                    : "Normal Flush: all tickets apply on bell"}
              </span>
            </div>
          </div>
        </section>
      </div>
    </LabCard>
  );
}
