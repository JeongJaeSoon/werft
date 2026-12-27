/**
 * Someone else's words in a text Werft writes, as a JSON string: they cannot
 * end their line, close their quote or reorder what is around them.
 */
export function quotedText(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\p{Cf}\p{Zl}\p{Zp}\u007f-\u009f]/gu,
    (found) =>
      found
        .split("")
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join(""),
  );
}
