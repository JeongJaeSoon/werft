import { describe, expect, test } from "bun:test";
import { egressEntryMethodSchema } from "@werft-ai/contracts";
import { ENTRY_METHODS } from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type EgressEntryRules,
  egressEntryRulesOf,
  PATH_PATTERNS_BYTES_MAX,
} from "./egress-entry-rules.ts";

function refusal(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return { code: error.code, message: error.message, details: error.details };
  }
  throw new Error("not refused");
}

describe("the methods an allowed address is saved with", () => {
  test("the API takes the seven the proxy judges by, in its order", () => {
    expect(egressEntryMethodSchema.options).toEqual([
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
    ]);
    expect([...ENTRY_METHODS]).toEqual(egressEntryMethodSchema.options);
  });

  test("[보안] left out or null is read only, and no path pattern is every path", () => {
    const readOnly: EgressEntryRules = {
      methods: ["GET", "HEAD", "OPTIONS"],
      pathPatterns: [],
    };
    expect(egressEntryRulesOf({})).toEqual(readOnly);
    expect(egressEntryRulesOf({ methods: null, path_patterns: [] })).toEqual(
      readOnly,
    );
  });

  test("all seven named is every method, kept as null", () => {
    expect(
      egressEntryRulesOf({ methods: [...ENTRY_METHODS].reverse() }),
    ).toEqual({ methods: null, pathPatterns: [] });
  });

  test("each method is kept once, in the kept order whatever order it came in", () => {
    expect(
      egressEntryRulesOf({ methods: ["POST", "OPTIONS", "GET", "POST"] }),
    ).toEqual({ methods: ["GET", "POST", "OPTIONS"], pathPatterns: [] });
  });
});

describe("the path patterns an allowed address is saved with", () => {
  test("each is kept once, in the order written", () => {
    expect(
      egressEntryRulesOf({
        path_patterns: ["^/v1/", "^/docs/[^/]+$", "^/v1/"],
      }).pathPatterns,
    ).toEqual(["^/v1/", "^/docs/[^/]+$"]);
  });

  test("[보안] one the proxy could not read is refused, naming which and where", () => {
    expect(
      refusal(() => egressEntryRulesOf({ path_patterns: ["^/ok", "(a"] })),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "Path pattern 2 is not a regular expression of the kind kept (no lookaround, backreference, lazy quantifier or named group), at character 1; nothing was saved",
      details: {
        reason_code: "path_pattern_invalid",
        index: 1,
        problem: "syntax",
        at: 0,
      },
    });
    expect(
      refusal(() => egressEntryRulesOf({ path_patterns: ["^/a(?=b)"] }))
        .details,
    ).toEqual({
      reason_code: "path_pattern_invalid",
      index: 0,
      problem: "syntax",
      at: 4,
    });
  });

  test("one too long, repeating too often or compiling to too many states is refused with its numbers", () => {
    expect(
      refusal(() => egressEntryRulesOf({ path_patterns: ["a".repeat(513)] })),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "Path pattern 1 is longer than 512 characters; nothing was saved",
      details: {
        reason_code: "path_pattern_invalid",
        index: 0,
        problem: "too_long",
        at: 512,
      },
    });
    expect(
      refusal(() => egressEntryRulesOf({ path_patterns: ["^/a{101}"] })),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "Path pattern 1 repeats more than 100 times, at character 4; nothing was saved",
      details: {
        reason_code: "path_pattern_invalid",
        index: 0,
        problem: "repeat_too_large",
        at: 3,
      },
    });
    expect(
      refusal(() => egressEntryRulesOf({ path_patterns: ["(a{100}){100}"] })),
    ).toEqual({
      code: "BAD_REQUEST",
      message:
        "Path pattern 1 compiles to 10001 states, more than 1000; nothing was saved",
      details: {
        reason_code: "path_pattern_invalid",
        index: 0,
        problem: "too_complex",
        at: 0,
        states: 10001,
      },
    });
  });

  test("together they take 2,000 bytes at most, each counted with 4 more, and one byte over is refused with the count", () => {
    expect(PATH_PATTERNS_BYTES_MAX).toBe(2000);
    // 4 × (496 + 4) = 2,000.
    const full = ["a", "b", "c", "d"].map((letter) => letter.repeat(496));
    expect(egressEntryRulesOf({ path_patterns: full }).pathPatterns).toEqual(
      full,
    );
    const over = [...full.slice(0, 3), "d".repeat(497)];
    expect(refusal(() => egressEntryRulesOf({ path_patterns: over }))).toEqual({
      code: "BAD_REQUEST",
      message:
        "One address's path patterns are kept in 2000 bytes together, each counted as its UTF-8 bytes and 4 more; these take 2001. Split them over more than one row of the address; nothing was saved",
      details: { reason_code: "path_patterns_too_long", bytes: 2001 },
    });
  });

  test("a character of three bytes counts as three, and a pattern written twice counts once", () => {
    // 286 × (3 + 4) = 2,002.
    const hangul = Array.from({ length: 286 }, (_, i) =>
      String.fromCharCode(0xac00 + i),
    );
    expect(
      refusal(() => egressEntryRulesOf({ path_patterns: hangul })).details,
    ).toEqual({ reason_code: "path_patterns_too_long", bytes: 2002 });
    expect(
      egressEntryRulesOf({ path_patterns: hangul.slice(0, 285) }).pathPatterns
        .length,
    ).toBe(285);
    const twice = ["a".repeat(500), "a".repeat(500), "b".repeat(500)];
    expect(egressEntryRulesOf({ path_patterns: twice }).pathPatterns).toEqual([
      "a".repeat(500),
      "b".repeat(500),
    ]);
  });
});
