import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";

import { canonicalJson, canonicalJsonOfJson } from "./canonical-json.ts";

// Keys whose order localeCompare and code units disagree on: collation puts
// `_` before letters and case after them, code units put `A` < `_` < `a`.
const key = fc.oneof(
  fc.constantFrom("a_b", "aB", "ab", "Ab", "_", "Z", "é", "10", "9", ""),
  fc.string({ unit: "binary", maxLength: 4 }),
);
const { value } = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    fc.oneof(
      fc.constant(null),
      fc.boolean(),
      fc.string({ unit: "binary", maxLength: 6 }),
      fc
        .double({ noNaN: true, noDefaultInfinity: true })
        .map((number) => (Object.is(number, -0) ? 0 : number)),
    ),
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(key, tie("value"), { maxKeys: 6 }),
  ),
}));

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rebuilt(input: unknown, order: (keys: string[]) => string[]): unknown {
  if (Array.isArray(input)) return input.map((item) => rebuilt(item, order));
  if (input === null || typeof input !== "object") return input;
  const record = input as Record<string, unknown>;
  return Object.fromEntries(
    order(Object.keys(record)).map((name) => [
      name,
      rebuilt(record[name], order),
    ]),
  );
}

describe("canonical JSON", () => {
  // Sorting is by code unit, so no locale reaches the text.
  test("writes keys in code unit order whatever order they came in, and reads back to the same text", () => {
    assertProperty(
      fc.property(value, (input) => {
        const text = canonicalJson(input);
        expect(text).toBe(
          JSON.stringify(rebuilt(input, (keys) => keys.sort(byCodeUnit))),
        );
        expect(canonicalJson(rebuilt(input, (keys) => keys.reverse()))).toBe(
          text,
        );
        expect(canonicalJson(JSON.parse(text))).toBe(text);
        expect(canonicalJsonOfJson(input)).toBe(text);
      }),
    );
  });

  test("the JSON form leaves an undefined property out and reads -0 as 0, as JSON.stringify does", () => {
    expect(canonicalJsonOfJson({ b: undefined, a: -0, c: [undefined] })).toBe(
      '{"a":0,"c":[null]}',
    );
    expect(() => canonicalJson({ b: undefined })).toThrow(TypeError);
  });
});
