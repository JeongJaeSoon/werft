import type { EgressEntryMethod } from "@werft-ai/contracts";
import {
  checkPathPattern,
  ENTRY_METHODS,
  MAX_PATTERN_LENGTH,
  MAX_PATTERN_REPEAT,
  MAX_PATTERN_STATES,
  type PatternProblem,
  READ_ONLY_METHODS,
} from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";

/**
 * What one address's path patterns may take together, each counted as its
 * UTF-8 bytes and 4 more (what an array element costs at most): the entry's
 * unique index keeps the whole array in one row, and PostgreSQL refuses an
 * index row past about 2.7 kB with an error no caller could act on.
 */
export const PATH_PATTERNS_BYTES_MAX = 2_000;

const FAULTS: Record<
  PatternProblem["code"],
  (problem: PatternProblem) => string
> = {
  syntax: ({ at }) =>
    `is not a regular expression of the kind kept (no lookaround, backreference, lazy quantifier or named group), at character ${at + 1}`,
  too_long: () => `is longer than ${MAX_PATTERN_LENGTH} characters`,
  repeat_too_large: ({ at }) =>
    `repeats more than ${MAX_PATTERN_REPEAT} times, at character ${at + 1}`,
  too_complex: ({ states }) =>
    `compiles to ${states} states, more than ${MAX_PATTERN_STATES}`,
};

export type EgressEntryRules = {
  /** Null: every method. Otherwise each once, in the order they are kept. */
  methods: EgressEntryMethod[] | null;
  /** Each once, in the order written. */
  pathPatterns: string[];
};

/**
 * The methods and path patterns an allowed address is saved with, or the 400
 * that says which pattern the proxy could not hold to. The proxy compiles the
 * same patterns with the same code, so one that passes here is read there.
 * Methods left out or null open read only; all seven named are kept as null,
 * the every-method row the proxy passes through without reading its HTTPS.
 */
export function egressEntryRulesOf(body: {
  methods?: readonly EgressEntryMethod[] | null | undefined;
  path_patterns?: readonly string[] | undefined;
}): EgressEntryRules {
  const named = body.methods ?? READ_ONLY_METHODS;
  const patterns = body.path_patterns ?? [];
  for (const [index, pattern] of patterns.entries()) {
    const check = checkPathPattern(pattern);
    if (check.ok) continue;
    throw new SessionServiceError(
      "BAD_REQUEST",
      `Path pattern ${index + 1} ${FAULTS[check.code](check)}; nothing was saved`,
      undefined,
      {
        reason_code: "path_pattern_invalid",
        index,
        problem: check.code,
        at: check.at,
        ...(check.states === undefined ? {} : { states: check.states }),
      },
    );
  }
  const pathPatterns = [...new Set(patterns)];
  const bytes = pathPatterns.reduce(
    (sum, pattern) => sum + Buffer.byteLength(pattern) + 4,
    0,
  );
  if (bytes > PATH_PATTERNS_BYTES_MAX) {
    throw new SessionServiceError(
      "BAD_REQUEST",
      `One address's path patterns are kept in ${PATH_PATTERNS_BYTES_MAX} bytes together, each counted as its UTF-8 bytes and 4 more; these take ${bytes}. Split them over more than one row of the address; nothing was saved`,
      undefined,
      { reason_code: "path_patterns_too_long", bytes },
    );
  }
  const methods = ENTRY_METHODS.filter((method) => named.includes(method));
  return {
    methods: methods.length === ENTRY_METHODS.length ? null : methods,
    pathPatterns,
  };
}
