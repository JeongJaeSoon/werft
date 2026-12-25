// Format, separator, control and private-use characters: a recorded name may
// carry one meant to reorder or hide what is drawn beside it.
const UNDRAWN = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu;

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

/** A file's text without its front matter, whose name and description stand above it. */
export function withoutFrontMatter(body: string): string {
  return body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
}
