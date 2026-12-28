import { useState } from "react";
import { tokenizeLine } from "./components/tokenize.ts";

interface CodeBlockProps {
  code: string;
  lang?: "blood" | "js" | "sh" | "text";
  label?: string;
}

export function CodeBlock({ code, lang = "blood", label }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(code.trim()).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => {},
    );
  };

  const lines = code.trim().split("\n");

  return (
    <div className="code-wrap">
      <div className="code-bar">
        <span className="code-lang">{label ?? lang}</span>
        <button type="button" className="code-copy" onClick={handleCopy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="code-pre">
        <code>
          {lines.map((line, li) => (
            <span key={li} className="code-line">
              {tokenizeLine(line, lang).map((tok, ti) =>
                tok.kind === "plain" ? (
                  tok.text
                ) : (
                  <span key={ti} className={`tok-${tok.kind}`}>
                    {tok.text}
                  </span>
                ),
              )}
              {li < lines.length - 1 ? "\n" : ""}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
