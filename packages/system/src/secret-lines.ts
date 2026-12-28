import { sanitizeText } from "./redaction.ts";
import { inOneLimit } from "./secret-filter.ts";

/**
 * The 1-based numbers of the lines of `text` that the log's redaction rules
 * would change: a credential-shaped value, a URL login, or a value after a
 * sensitive name. Only numbers come back, never the lines. A private key
 * block counts at its first line.
 */
export function secretLikeLines(text: string): number[] {
  return inOneLimit(() =>
    text
      .split(/\r\n|\r|\n/)
      .flatMap((line, index) =>
        sanitizeText(line) !== line ? [index + 1] : [],
      ),
  );
}
