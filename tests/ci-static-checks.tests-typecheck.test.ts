import { describe, expect, test } from "bun:test";
import {
  baselines,
  grown,
  sizesOf,
} from "../.github/scripts/baseline-ratchet.ts";
import {
  BASELINE_FILE,
  baselineSource,
  compare,
  readErrors,
} from "../scripts/typecheck-test-imports.ts";
import { testTypeErrors } from "./typecheck.baseline.ts";

const output = [
  "tests/a.test.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  "tests/a.test.ts(9,1): error TS2345: Argument of type 'X' is not assignable",
  "  to parameter of type 'Y'.",
  "tests/b.test.ts(1,1): error TS18048: 'x' is possibly 'undefined'.",
].join("\n");

describe("the tests/ typecheck", () => {
  test("counts every error code per file, not only the import errors", () => {
    expect(readErrors(output)).toEqual({
      broken: [],
      counts: { "tests/a.test.ts": 2, "tests/b.test.ts": 1 },
    });
  });

  test("a broken import, or an error of no file, fails whatever the baseline holds", () => {
    const broken =
      "tests/c.test.ts(1,20): error TS2307: Cannot find module './gone.ts'.";
    const config = "error TS5083: Cannot read file 'tsconfig.base.json'.";
    expect(readErrors(`${output}\n${broken}\n${config}`)).toEqual({
      broken: [broken, config],
      counts: { "tests/a.test.ts": 2, "tests/b.test.ts": 1 },
    });
  });

  test("the same counts pass, one more error fails, one fewer asks to lower the baseline", () => {
    const baseline = { "tests/a.test.ts": 2, "tests/b.test.ts": 1 };
    expect(compare(readErrors(output).counts, baseline)).toEqual({
      grew: [],
      shrank: [],
    });
    const more = `${output}\ntests/b.test.ts(4,4): error TS2339: Property 'y' does not exist.`;
    expect(compare(readErrors(more).counts, baseline)).toEqual({
      grew: ["tests/b.test.ts: 1 -> 2 type errors"],
      shrank: [],
    });
    const newFile = `${output}\ntests/new.test.ts(1,1): error TS2339: Property 'y' does not exist.`;
    expect(compare(readErrors(newFile).counts, baseline).grew).toEqual([
      "tests/new.test.ts: 0 -> 1 type errors",
    ]);
    expect(compare({ "tests/a.test.ts": 2 }, baseline)).toEqual({
      grew: [],
      shrank: ["tests/b.test.ts: 1 -> 0 type errors"],
    });
  });

  test("the baseline file is what --update writes, sorted by file", () => {
    const written = baselineSource({ "tests/b.ts": 1, "tests/a.ts": 2 });
    expect(written).toContain(
      'export const testTypeErrors: Readonly<Record<string, number>> = {\n  "tests/a.ts": 2,\n  "tests/b.ts": 1,\n};\n',
    );
    const sorted = Object.keys(testTypeErrors);
    expect(sorted).toEqual([...sorted].sort());
    expect(Object.values(testTypeErrors).every((n) => n > 0)).toBe(true);
  });

  test("the baseline ratchet holds the total, so a PR cannot raise it unlabelled", () => {
    expect(baselines).toContainEqual({
      file: BASELINE_FILE,
      exports: ["testTypeErrors"],
    });
    const base = sizesOf("testTypeErrors", {
      "tests/a.ts": 2,
      "tests/b.ts": 1,
    });
    expect(base).toEqual({ testTypeErrors: 3 });
    expect(grown(base, sizesOf("testTypeErrors", { "tests/a.ts": 4 }))).toEqual(
      ["testTypeErrors: 3 -> 4"],
    );
    expect(grown(base, sizesOf("testTypeErrors", { "tests/a.ts": 1 }))).toEqual(
      [],
    );
  });
});
