import { MAX_PUSH_REFUSAL_FILES } from "@werft-ai/contracts";
import type { PushScanner } from "../ports/push-scan.ts";

/** The arguments whose text a call puts on GitHub as it was given. */
const WRITTEN = [
  "title",
  "body",
  "summary",
  "changes",
  "rationale",
  "testing",
  "notes",
  "marker",
] as const;

type Written = Partial<
  Record<(typeof WRITTEN)[number], string | readonly string[] | undefined>
>;

export type WrittenTextRefusal =
  /** `places`: the argument, its line and the rule. Never the value. */
  | { refusal: "secret_found"; places: string[] }
  | { refusal: "secret_check_unfinished" };

/** Null for text that may go. */
export type WrittenTextCheck = (
  written: Written,
) => Promise<WrittenTextRefusal | null>;

/**
 * Looks for secrets in what a call would write on GitHub, with the scan of a
 * push. The arguments are read as one text, so that a key split over several
 * is found, and as they were given: what the cleaning takes out later would
 * otherwise go out with a hole and nobody told.
 */
export function createWrittenTextCheck(deps: {
  scanner: PushScanner;
  logger: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
}): WrittenTextCheck {
  return async (written) => {
    const lines: string[] = [];
    const places: string[] = [];
    for (const name of WRITTEN) {
      const given = written[name];
      for (const [at, text] of [given ?? []].flat().entries()) {
        const argument = typeof given === "string" ? name : `${name}[${at}]`;
        for (const [index, line] of text.split("\n").entries()) {
          lines.push(line);
          places.push(`${argument} line ${index + 1}`);
        }
      }
    }
    if (lines.length === 0) return null;
    const scan = await deps.scanner
      .scan([{ bytes: Buffer.from(lines.join("\n")), path: "text" }])
      .catch(() => ({ kind: "failed", reason: "tool_failed" }) as const);
    if (scan.kind === "failed") {
      deps.logger.warn("A text for GitHub was not checked for secrets", {
        reason: scan.reason,
      });
      return { refusal: "secret_check_unfinished" };
    }
    const found = new Set(
      scan.findings.map(({ line, rule }) => `${places[line - 1]} (${rule})`),
    );
    return found.size === 0
      ? null
      : {
          refusal: "secret_found",
          places: [...found].slice(0, MAX_PUSH_REFUSAL_FILES),
        };
  };
}
