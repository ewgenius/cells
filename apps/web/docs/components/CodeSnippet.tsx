import { tokenizeLine } from "./tokenize.ts";

export interface CodeSnippetProps {
  code: string;
  lang?: "blood" | "js" | "text";
  highlightLine?: number;
  highlightTone?: "coral" | "teal" | "amber";
  note?: string;
}

export function CodeSnippet({
  code,
  lang = "blood",
  highlightLine,
  highlightTone = "coral",
  note,
}: CodeSnippetProps) {
  const lines = code.replace(/^\n+|\n+$/g, "").split("\n");
  const showHighlight = highlightLine !== undefined && highlightLine >= 1 && highlightLine <= lines.length;

  return (
    <div className="code-snippet">
      <div className="code-snippet-head">
        <span className={`code-snippet-lang is-${lang}`}>
          <span className="code-snippet-dot" aria-hidden="true" />
          {lang}
        </span>
        {showHighlight && (
          <span className={`code-snippet-line-pill is-${highlightTone}`}>
            Line {highlightLine}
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
                    ? `code-snippet-line is-highlight is-${highlightTone}`
                    : "code-snippet-line"
                }
              >
                <span className="code-snippet-ln" aria-hidden="true">
                  {lineNum}
                </span>
                <span className="code-snippet-txt">
                  {tokens.length === 0 ? " " : tokens.map((tok, ti) =>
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
        <div className={`code-snippet-note${showHighlight ? ` is-${highlightTone}` : ""}`}>
          <span className="code-snippet-note-dot" aria-hidden="true" />
          <span>{note}</span>
        </div>
      )}
    </div>
  );
}
