import { UNDRAWN } from "@werft-ai/ui";

// A recorded name may carry one meant to reorder or hide what is beside it.
const named = (char: string) =>
  `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;

/** The path with every character that is not drawn as itself named instead. */
export function shownPath(path: string): string {
  return path.replace(UNDRAWN, named);
}

/** A body drawn the same way, its line breaks and tabs kept. */
export function shownBody(body: string): string {
  return body.replace(UNDRAWN, (char) =>
    char === "\n" || char === "\t" ? char : named(char),
  );
}

/** Numbers of lines, as `2, 5–30`. */
export function lineRuns(lines: readonly number[]): string {
  const runs: [first: number, last: number][] = [];
  for (const line of lines) {
    const run = runs.at(-1);
    if (run && line === run[1] + 1) run[1] = line;
    else runs.push([line, line]);
  }
  return runs
    .map(([first, last]) => (first === last ? first : `${first}–${last}`))
    .join(", ");
}

/** Lines above the text itself: its name and description between two rules. */
export const headLines = (body: string) =>
  body.slice(0, body.length - withoutFrontMatter(body).length).split("\n")
    .length - 1;

/** A file's text without its front matter, whose name and description stand above it. */
export function withoutFrontMatter(body: string): string {
  return body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
}
