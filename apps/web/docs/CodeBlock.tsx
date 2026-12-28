import { useState } from "react";

interface CodeBlockProps {
  code: string;
  lang?: "blood" | "js" | "sh" | "text";
  label?: string;
}

interface Token {
  kind: "plain" | "kw" | "str" | "num" | "cmt" | "type";
  text: string;
}

const BLOOD_KW = new Set([
  "let", "mut", "move", "fn", "pub", "priv", "struct", "enum", "if", "else",
  "for", "in", "while", "match", "return", "break", "continue", "true", "false",
  "test", "assert", "try", "catch", "fail", "fails", "needs", "namespace", "export",
  "const", "async", "await", "function",
]);

function tokenizeLine(line: string, lang: string): Token[] {
  if (lang === "text") return [{ kind: "plain", text: line }];
  const tokens: Token[] = [];
  let i = 0;
  const n = line.length;

  while (i < n) {
    const ch = line[i];
    const next = line[i + 1];

    // Comments
    if ((lang !== "sh" && ch === "/" && next === "/") || (lang === "sh" && ch === "#")) {
      tokens.push({ kind: "cmt", text: line.slice(i) });
      break;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (line[j] === "\\") { j += 2; continue; }
        if (line[j] === ch) { j += 1; break; }
        j += 1;
      }
      tokens.push({ kind: "str", text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Numbers
    if (ch >= "0" && ch <= "9" && (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1]))) {
      let j = i;
      while (j < n && /[A-Za-z0-9_.]/.test(line[j])) j += 1;
      tokens.push({ kind: "num", text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Identifiers / keywords / types
    if (/[A-Za-z_@]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(line[j])) j += 1;
      const word = line.slice(i, j);
      if (word.startsWith("@") || (lang !== "sh" && BLOOD_KW.has(word))) {
        tokens.push({ kind: "kw", text: word });
      } else if (lang !== "sh" && word[0] >= "A" && word[0] <= "Z") {
        tokens.push({ kind: "type", text: word });
      } else {
        tokens.push({ kind: "plain", text: word });
      }
      i = j;
      continue;
    }

    tokens.push({ kind: "plain", text: ch });
    i += 1;
  }

  return tokens;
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
