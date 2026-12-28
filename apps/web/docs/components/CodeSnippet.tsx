import { tokenizeLine } from "./tokenize.ts";

export type CodeHighlightTone =
  | "phosphor"
  | "amber"
  | "crimson"
  | "dim"
  | "coral"
  | "teal";

export interface CodeSnippetProps {
  code: string;
  lang?: "blood" | "js" | "text";
  highlightLine?: number;
  highlightTone?: CodeHighlightTone;
  note?: string;
}

function normalizeTone(tone: CodeHighlightTone): "phosphor" | "amber" | "crimson" | "dim" {
  if (tone === "teal") return "phosphor";
  if (tone === "coral") return "crimson";
  return tone;
}

export function CodeSnippet({
  code,
  lang = "blood",
  highlightLine,
  highlightTone = "phosphor",
  note,
}: CodeSnippetProps) {
  const lines = code.replace(/^\n+|\n+$/g, "").split("\n");
  const showHighlight =
    highlightLine !== undefined && highlightLine >= 1 && highlightLine <= lines.length;
  const tone = normalizeTone(highlightTone);

  return (
    <div className="code-snippet">
      <div className="code-snippet-head">
        <span className={`code-snippet-lang is-${lang}`}>
          <span className="code-snippet-dot" aria-hidden="true" />
          {lang}
        </span>
        {showHighlight && (
          <span className={`code-snippet-line-pill is-${tone}`}>
            LINE {highlightLine}
          </span>
        )}
      </div>

      <pre className="code-snippet-pre">
        <code>
          {lines.map((line, idx) => {
            const lineNum = idx + 1;
            const isActive = showHighlight && lineNum === highlightLine;
            const tokens = tokenizeLine(line, lang);

            return (
              <span
                key={lineNum}
                className={
                  isActive
                    ? `code-snippet-line is-highlight is-${tone}`
                    : "code-snippet-line"
                }
              >
                <span className="code-snippet-ln" aria-hidden="true">
                  {lineNum}
                </span>
                <span className="code-snippet-txt">
                  {tokens.length === 0
                    ? " "
                    : tokens.map((tok, ti) =>
                        tok.kind === "plain" ? (
                          tok.text
                        ) : (
                          <span key={ti} className={`tok-${tok.kind}`}>
                            {tok.text}
                          </span>
                        ),
                      )}
                </span>
              </span>
            );
          })}
        </code>
      </pre>

      {note && (
        <div className={`code-snippet-note${showHighlight ? ` is-${tone}` : ""}`}>
          <span className="code-snippet-note-dot" aria-hidden="true" />
          <span>{note}</span>
        </div>
      )}
    </div>
  );
}
