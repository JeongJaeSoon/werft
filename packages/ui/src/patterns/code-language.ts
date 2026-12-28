import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

import type { Ink, Run } from "./command-lines.ts";

/*
 * The language of a block of code and its colours. Without a language it is
 * told from the text, and when that is not sure the block keeps no colours
 * rather than wrong ones.
 */

const LANGUAGES = {
  yaml,
  json,
  typescript,
  javascript,
  python,
  sql,
  xml,
  css,
  go,
} as const;
for (const [name, language] of Object.entries(LANGUAGES))
  hljs.registerLanguage(name, language);
// To be told apart from the others; its colours come from command-lines.ts.
hljs.registerLanguage("bash", bash);

/** `bash` is drawn as a command and `diff` as an output, here and everywhere. */
export type CodeLanguage = keyof typeof LANGUAGES | "bash" | "diff";

export const LANGUAGE_NAMES: Readonly<Record<CodeLanguage, string>> = {
  yaml: "YAML",
  json: "JSON",
  bash: "Shell",
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
  sql: "SQL",
  diff: "Diff",
  xml: "HTML",
  css: "CSS",
  go: "Go",
};

const ALIASES: Readonly<Record<string, CodeLanguage>> = {
  yml: "yaml",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  py: "python",
  html: "xml",
  patch: "diff",
};

/** Longer than this is not worth reading eleven ways to colour it. */
const GUESS_AT_MOST = 20_000;

function guessed(text: string): CodeLanguage | null {
  if (text.length > GUESS_AT_MOST) return null;
  if (/^(diff --git |@@ -\d)/m.test(text)) return "diff";
  const best = hljs.highlightAuto(text, [...Object.keys(LANGUAGES), "bash"]);
  const next = best.secondBest;
  // One is the other with types: which of the two it is hardly shows.
  const kin =
    /^(java|type)script$/.test(best.language ?? "") &&
    /^(java|type)script$/.test(next?.language ?? "");
  return best.relevance >= 5 &&
    (kin || best.relevance - (next?.relevance ?? 0) >= 2)
    ? (best.language as CodeLanguage)
    : null;
}

/** What is written on the block, else what the text shows; null when neither says. */
export function languageOf(
  text: string,
  written: string | null | undefined,
): CodeLanguage | null {
  const said = (written ?? "").trim().toLowerCase();
  if (said === "") return guessed(text);
  if (Object.hasOwn(LANGUAGE_NAMES, said)) return said as CodeLanguage;
  return Object.hasOwn(ALIASES, said) ? (ALIASES[said] ?? null) : null;
}

const INK_OF: readonly (readonly [RegExp, Ink])[] = [
  [
    /^hljs-(attr|keyword|built_in|title|name|selector-tag|selector-class)$/,
    "name",
  ],
  [/^hljs-(string|regexp)$/, "string"],
  [/^hljs-(number|literal|type|variable|symbol|params)$/, "option"],
  [/^hljs-(comment|meta|punctuation|bullet)$/, "quiet"],
];
const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
};

/**
 * highlight.js answers in HTML of its own making; it is read back into runs,
 * so none of it is set as HTML. Text that would not come out as it went in is
 * drawn without colours.
 */
export function codeRuns(
  text: string,
  language: keyof typeof LANGUAGES,
): readonly Run[] {
  const html = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  const runs: Run[] = [];
  const open: (Ink | undefined)[] = [];
  for (const [piece] of html.matchAll(/<[^>]*>|[^<]+/g)) {
    if (piece === "</span>") open.pop();
    else if (piece.startsWith("<")) {
      const name = /class="([\w-]+)/.exec(piece)?.[1] ?? "";
      const ink = INK_OF.find(([names]) => names.test(name))?.[1];
      open.push(ink ?? open.at(-1));
    } else
      runs.push({
        text: piece.replace(/&[\w#]+;/g, (each) => ENTITIES[each] ?? each),
        ink: open.at(-1),
      });
  }
  return runs.map((run) => run.text).join("") === text ? runs : [{ text }];
}
