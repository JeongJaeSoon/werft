import {
  PRIVATE_KEY_BEGIN,
  PRIVATE_KEY_END,
  REDACTED,
  sanitizeText,
} from "./redaction.ts";

/**
 * Finds the lines of `text` that the log's redaction rules would change: a
 * credential-shaped value, a URL login, or a value after a sensitive name.
 * `lines` are their 1-based numbers, with a private key block counted at its
 * first line. `masked` is `text` with each of those lines, and every line of a
 * key block, replaced whole. Each line is judged alone, so a value on the line
 * after its name is not found.
 */
export function secretLikeLines(text: string): {
  lines: number[];
  masked: string;
} {
  // The captured breaks stay at the odd indexes.
  const parts = text.split(/(\r\n|\r|\n)/);
  const lines: number[] = [];
  let inKey = false;
  for (let at = 0; at < parts.length; at += 2) {
    const line = parts[at] ?? "";
    const found = sanitizeText(line) !== line;
    if (found) lines.push(at / 2 + 1);
    if (found || inKey) parts[at] = REDACTED;
    if (PRIVATE_KEY_BEGIN.test(line) || PRIVATE_KEY_END.test(line)) {
      // One block may end and the next begin on the same line.
      inKey = PRIVATE_KEY_BEGIN.test(line.split(PRIVATE_KEY_END).at(-1) ?? "");
    }
  }
  return { lines, masked: parts.join("") };
}
