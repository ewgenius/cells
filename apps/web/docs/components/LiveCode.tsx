import type { ReactNode } from "react";
import { tokenizeLine } from "./tokenize.ts";

export interface CodePill {
  token: string;
  tone?: "red" | "dim";
}

interface LiveCodeProps {
  code: string;
  lang?: "blood" | "js" | "text";
  pills?: CodePill[];
  annotations?: Record<number, string>;
  activeLines?: number[];
  anchorLines?: number[];
  className?: string;
}

function renderWithPills(text: string, baseClass: string, pills: CodePill[]): ReactNode {
  if (pills.length === 0) {
    return baseClass ? <span className={baseClass}>{text}</span> : text;
  }
  const hit = pills.find((p) => p.token && text.includes(p.token));
  if (!hit) {
    return baseClass ? <span className={baseClass}>{text}</span> : text;
  }
  const idx = text.indexOf(hit.token);
  const before = text.slice(0, idx);
  const after = text.slice(idx + hit.token.length);
  const pillCls = hit.tone === "dim" ? "code-pill-dim" : "code-pill-red";
  return (
    <>
      {before && (baseClass ? <span className={baseClass}>{before}</span> : before)}
      <span className={pillCls}>{hit.token}</span>
      {after && renderWithPills(after, baseClass, pills)}
    </>
  );
}

export function LiveCode({
  code,
  lang = "blood",
  pills = [],
  annotations = {},
  activeLines = [],
  anchorLines = [],
  className = "",
}: LiveCodeProps) {
  const lines = code.trim().split("\n");
  const activeSet = new Set(activeLines);
  const anchorSet = new Set(anchorLines);

  return (
    <pre className={`live-code ${className}`.trim()}>
      <code>
        {lines.map((line, li) => {
          const lineNo = li + 1;
          const tokens = tokenizeLine(line, lang);
          const isActive = activeSet.has(lineNo);
          const hasAnchor = anchorSet.has(lineNo);
          const note = annotations[lineNo];
          return (
            <span
              key={li}
              className={`live-code-line ${isActive ? "is-active" : ""}`}
            >
              {tokens.map((tok, ti) => (
                <span key={ti}>
                  {renderWithPills(
                    tok.text,
                    tok.kind === "plain" ? "" : `tok-${tok.kind}`,
                    pills,
                  )}
                </span>
              ))}
              {note && <span className="code-annot"> {note}</span>}
              {hasAnchor && <span className="code-anchor-dot" aria-hidden="true" />}
              {li < lines.length - 1 ? "\n" : ""}
            </span>
          );
        })}
      </code>
    </pre>
  );
}
