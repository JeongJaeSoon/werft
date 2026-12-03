import { describe, expect, test } from "bun:test";

import { canonicalJson, canonicalJsonOfJson } from "./canonical-json.ts";

describe("canonical JSON", () => {
  test("the JSON form leaves an undefined property out and reads -0 as 0, as JSON.stringify does", () => {
    expect(canonicalJsonOfJson({ b: undefined, a: -0, c: [undefined] })).toBe(
      '{"a":0,"c":[null]}',
    );
    expect(() => canonicalJson({ b: undefined })).toThrow(TypeError);
  });
});
