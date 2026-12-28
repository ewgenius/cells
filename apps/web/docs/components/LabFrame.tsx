import type { ReactNode } from "react";

export interface LabTab {
  id: string;
  label: string;
}

export interface LabAction {
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}

export interface LabStatus {
  badge?: string;
  tone?: "red" | "ok" | "neutral";
  text: string;
}

interface LabFrameProps {
  tabs: LabTab[];
  activeTab: string;
  onTabChange: (id: string) => void;
  actions?: LabAction[];
  prompt: string;
  cue: string;
  children: ReactNode;
  status?: LabStatus;
}

export function LabFrame({
  tabs,
  activeTab,
  onTabChange,
  actions = [],
  prompt,
  cue,
  children,
  status,
}: LabFrameProps) {
  return (
    <div className="lab-frame">
      <div className="lab-topbar">
        <div className="lab-tabs" role="tablist">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`lab-tab ${isActive ? "is-active" : ""}`}
                onClick={() => onTabChange(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {actions.length > 0 && (
          <div className="lab-top-actions">
            {actions.map((act) => (
              <button
                key={act.label}
                type="button"
                disabled={act.disabled}
                className={`lab-top-act ${act.active ? "is-active" : ""}`}
                onClick={act.onClick}
              >
                {act.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="lab-prompt">
        <span className="lab-prompt-setup">{prompt}</span>{" "}
        <span className="lab-prompt-tri" aria-hidden="true">&#9656;</span>{" "}
        <span className="lab-prompt-cue">{cue}</span>
      </p>

      <div className="lab-stage">{children}</div>

      {status && (
        <div className={`lab-status-bar ${status.tone === "red" ? "is-red" : ""}`}>
          {status.badge && (
            <span className={`lab-status-pill is-${status.tone ?? "neutral"}`}>
              {status.badge}
            </span>
          )}
          <span className="lab-status-text">{status.text}</span>
        </div>
      )}
    </div>
  );
}
