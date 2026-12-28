import type { ReactNode } from "react";
import { CodeSnippet } from "./CodeSnippet.tsx";

export interface LabCardMode {
  id: string;
  label: string;
}

export interface LabCardOutcome {
  badge: string;
  tone: "coral" | "teal" | "amber" | "neutral";
  text: string;
}

export interface LabCardProps {
  eyebrow?: string;
  title: string;
  goal: string;
  modes?: LabCardMode[];
  activeMode?: string;
  onModeChange?: (id: string) => void;
  onReset?: () => void;
  children: ReactNode;
  controls?: ReactNode;
  outcome?: LabCardOutcome;
  code?: string;
  codeLang?: "blood" | "js" | "text";
  codeHighlightLine?: number;
  codeNote?: string;
}

export function LabCard({
  eyebrow,
  title,
  goal,
  modes,
  activeMode,
  onModeChange,
  onReset,
  children,
  controls,
  outcome,
  code,
  codeLang = "blood",
  codeHighlightLine,
  codeNote,
}: LabCardProps) {
  const hasModes = modes !== undefined && modes.length > 0;
  const hasCode = code !== undefined && code.trim().length > 0;
  const highlightTone =
    outcome?.tone === "teal" || outcome?.tone === "amber" ? outcome.tone : "coral";

  return (
    <article className="lab-card">
      <header className="lab-card-head">
        <div className="lab-card-heading">
          <div className="lab-card-title-row">
            {eyebrow && <span className="lab-eyebrow">{eyebrow}</span>}
            <h3 className="lab-title">{title}</h3>
          </div>
          <p className="lab-goal">{goal}</p>
        </div>

        {(hasModes || onReset) && (
          <div className="lab-card-tools">
            {hasModes && (
              <div className="mode-switch" role="tablist" aria-label={`${title} modes`}>
                {modes.map((mode) => {
                  const isActive = mode.id === activeMode;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`mode-pill${isActive ? " is-active" : ""}`}
                      onClick={() => onModeChange?.(mode.id)}
                    >
                      {mode.label}
                    </button>
                  );
                })}
              </div>
            )}

            {onReset && (
              <button
                type="button"
                className="lab-reset-btn"
                onClick={onReset}
                title="Reset lab state"
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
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
            )}
          </div>
        )}
      </header>

      <div className="stage-canvas">{children}</div>

      {controls && <div className="lab-controls-bar">{controls}</div>}

      {outcome && (
        <div
          className={`outcome-banner is-${outcome.tone}`}
          role="status"
          aria-live="polite"
        >
          <span className={`outcome-badge is-${outcome.tone}`}>{outcome.badge}</span>
          <span className="outcome-text">{outcome.text}</span>
        </div>
      )}

      {hasCode && (
        <CodeSnippet
          code={code}
          lang={codeLang}
          highlightLine={codeHighlightLine}
          highlightTone={highlightTone}
          note={codeNote}
        />
      )}
    </article>
  );
}
