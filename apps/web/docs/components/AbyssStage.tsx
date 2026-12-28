import type { ReactNode } from "react";
import { CodeSnippet } from "./CodeSnippet.tsx";

export type AbyssTone = "phosphor" | "amber" | "crimson" | "dim";

export interface InspectorField {
  label: string;
  value: string;
  tone?: AbyssTone;
}

export interface InspectorEntity {
  label: string;
  index: number;
  gen: number;
  hex: string;
  archetype: string;
  tableFields: InspectorField[];
  sparseTags: string[];
}

export interface RewindConfig {
  ticks: number[];
  currentTick: number;
  checksum?: string;
  onScrub: (tick: number) => void;
}

export interface AbyssStageProps {
  codeTag: string;
  title: string;
  brief: string;
  modes?: Array<{ id: string; label: string }>;
  activeMode?: string;
  onModeChange?: (id: string) => void;
  running: boolean;
  onToggleRun: () => void;
  onReset: () => void;
  rewind?: RewindConfig;
  status?: { badge: string; tone: AbyssTone; text: string };
  tick: number;
  inspector: InspectorEntity | null;
  controls?: ReactNode;
  children: ReactNode;
  code?: string;
  codeLang?: "blood" | "js" | "text";
  codeHighlightLine?: number;
  codeNote?: string;
}

function findTickIndex(ticks: number[], currentTick: number): number {
  if (ticks.length <= 1) return 0;
  const exact = ticks.indexOf(currentTick);
  if (exact >= 0) return exact;

  let bestIdx = 0;
  let bestDist = Math.abs(ticks[0] - currentTick);
  for (let i = 1; i < ticks.length; i += 1) {
    const dist = Math.abs(ticks[i] - currentTick);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function formatArchetype(archetype: string): string {
  const trimmed = archetype.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) return trimmed;
  return `[${trimmed}]`;
}

export function AbyssStage({
  codeTag,
  title,
  brief,
  modes,
  activeMode,
  onModeChange,
  running,
  onToggleRun,
  onReset,
  rewind,
  status,
  tick,
  inspector,
  controls,
  children,
  code,
  codeLang = "blood",
  codeHighlightLine,
  codeNote,
}: AbyssStageProps) {
  const hasModes = modes !== undefined && modes.length > 0;
  const hasRewind = rewind !== undefined && rewind.ticks.length > 0;
  const rewindIdx = hasRewind ? findTickIndex(rewind.ticks, rewind.currentTick) : 0;
  const rewindMin = hasRewind ? rewind.ticks[0] : 0;
  const rewindMax = hasRewind ? rewind.ticks[rewind.ticks.length - 1] : 0;
  const hasCode = code !== undefined && code.trim().length > 0;
  const codeTone: AbyssTone = status?.tone ?? "phosphor";

  return (
    <article className="abyss-stage">
      <header className="abyss-head">
        <div className="abyss-heading">
          <div className="abyss-title-row">
            <span className="abyss-code-tag">
              <span className="abyss-led" aria-hidden="true" />
              <span>{codeTag}</span>
            </span>
            <h3 className="abyss-title">{title}</h3>
          </div>
          <p className="abyss-brief">{brief}</p>
        </div>

        {hasModes && (
          <div className="abyss-modes" role="tablist" aria-label={`${title} modes`}>
            {modes.map((mode) => {
              const isActive = mode.id === activeMode;
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`abyss-mode-btn${isActive ? " is-active" : ""}`}
                  onClick={() => onModeChange?.(mode.id)}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>
        )}
      </header>

      <div className="abyss-body">
        <div className="abyss-main-col">
          <div className="abyss-viewport">
            {children}
            <div className="abyss-scanlines" aria-hidden="true" />
            <span className="abyss-reticle is-tl" aria-hidden="true" />
            <span className="abyss-reticle is-tr" aria-hidden="true" />
            <span className="abyss-reticle is-bl" aria-hidden="true" />
            <span className="abyss-reticle is-br" aria-hidden="true" />
          </div>

          <div className="abyss-transport">
            <div className="abyss-transport-btns">
              <button
                type="button"
                className={`abyss-btn is-phosphor${running ? "" : " is-pulse"}`}
                aria-pressed={running}
                onClick={onToggleRun}
              >
                {running ? (
                  <>
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                      <rect x="2" y="1.5" width="3" height="9" rx="0.6" />
                      <rect x="7" y="1.5" width="3" height="9" rx="0.6" />
                    </svg>
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                      <path d="M2.5 1.75v8.5L10 6 2.5 1.75Z" />
                    </svg>
                    <span>Play</span>
                  </>
                )}
              </button>

              <button
                type="button"
                className="abyss-btn"
                onClick={onReset}
                title="Reset simulation state"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M3 8a5 5 0 1 1 1.46 3.54"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                  <path
                    d="M3 4.5V8h3.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Reset</span>
              </button>
            </div>

            {hasRewind && (
              <div className="abyss-rewind">
                <div className="abyss-rewind-meta">
                  <span className="abyss-rewind-label">REWIND</span>
                  <span className="abyss-rewind-range">
                    t{rewindMin}..t{rewindMax}
                  </span>
                  <span className="abyss-rewind-cur">t{rewind.currentTick}</span>
                </div>
                <input
                  type="range"
                  className="abyss-range"
                  aria-label="Rewind tick scrubber"
                  min={0}
                  max={Math.max(0, rewind.ticks.length - 1)}
                  step={1}
                  value={rewindIdx}
                  disabled={rewind.ticks.length <= 1}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    const nextTick = rewind.ticks[idx];
                    if (nextTick !== undefined) rewind.onScrub(nextTick);
                  }}
                />
                {rewind.checksum && (
                  <span className="abyss-checksum" title="State checksum">
                    {rewind.checksum}
                  </span>
                )}
              </div>
            )}
          </div>

          {status && (
            <div
              className={`abyss-status is-${status.tone}`}
              role="status"
              aria-live="polite"
            >
              <span className={`abyss-status-badge is-${status.tone}`}>
                {status.badge}
              </span>
              <span className="abyss-status-text">{status.text}</span>
            </div>
          )}
        </div>

        <aside className="abyss-side-col" aria-label="Entity inspector and controls">
          <section className="ecs-inspector">
            <header className="ecs-inspector-head">
              <span className="ecs-inspector-heading">
                <span className="ecs-inspector-pip" aria-hidden="true" />
                <span>ENTITY INSPECTOR</span>
              </span>
              <span className="ecs-inspector-tick">tick {tick}</span>
            </header>

            {inspector === null ? (
              <p className="ecs-inspector-empty">
                Click any entity in the viewport to inspect live state.
              </p>
            ) : (
              <div className="ecs-inspector-body">
                <div className="ecs-inspector-title-row">
                  <span className="ecs-entity-label">{inspector.label}</span>
                  <span className="ecs-archetype">
                    {formatArchetype(inspector.archetype)}
                  </span>
                </div>

                <div className="ecs-entity-id">
                  <span className="ecs-id-cell">
                    <span className="ecs-id-k">idx</span>
                    <span className="ecs-id-v">#{inspector.index}</span>
                  </span>
                  <span className="ecs-id-cell">
                    <span className="ecs-id-k">gen</span>
                    <span className="ecs-id-v">{inspector.gen}</span>
                  </span>
                  <span className="ecs-id-cell is-hex">
                    <span className="ecs-id-v">{inspector.hex}</span>
                  </span>
                </div>

                <div className="ecs-inspector-section">
                  <div className="ecs-section-label">Table</div>
                  {inspector.tableFields.length === 0 ? (
                    <span className="ecs-none">none</span>
                  ) : (
                    <div className="ecs-field-grid">
                      {inspector.tableFields.map((field) => (
                        <div key={field.label} className="ecs-field-row">
                          <span className="ecs-field-k">{field.label}</span>
                          <span
                            className={`ecs-field-v${field.tone ? ` is-${field.tone}` : ""}`}
                          >
                            {field.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="ecs-inspector-section">
                  <div className="ecs-section-label">Sparse</div>
                  {inspector.sparseTags.length === 0 ? (
                    <span className="ecs-none">none</span>
                  ) : (
                    <div className="ecs-tag-row">
                      {inspector.sparseTags.map((tag) => (
                        <span key={tag} className="abyss-chip is-phosphor">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {controls && <div className="abyss-case-controls">{controls}</div>}
        </aside>
      </div>

      {hasCode && (
        <CodeSnippet
          code={code}
          lang={codeLang}
          highlightLine={codeHighlightLine}
          highlightTone={codeTone}
          note={codeNote}
        />
      )}
    </article>
  );
}
