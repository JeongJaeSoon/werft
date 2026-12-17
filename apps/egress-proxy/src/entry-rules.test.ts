import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  checkPathPattern,
  compilePathPattern,
  type EntryRefusal,
  type EntryRule,
  type EntryVerdict,
  entryRulesOf,
  hasPathTraversal,
  judgeEntryRequest,
  type PatternProblem,
  READ_ONLY_METHODS,
} from "./entry-rules.ts";

const readOnly: EntryRule = {
  kind: "allow",
  methods: READ_ONLY_METHODS,
  pathPatterns: [],
};

const judge = (rules: EntryRule[], method: string | string[], path = "/") =>
  judgeEntryRequest(rules, {
    methods: Array.isArray(method) ? method : [method],
    path,
    rawPath: path,
  });

const refused = (reason: EntryRefusal): EntryVerdict => ({
  pass: false,
  reason,
});
const passed: EntryVerdict = { pass: true };

describe("entry rules", () => {
  test("is the API's checker, copied byte for byte", async () => {
    expect(await Bun.file(join(import.meta.dir, "entry-rules.ts")).text()).toBe(
      await Bun.file(
        join(import.meta.dir, "../../../packages/system/src/entry-rules.ts"),
      ).text(),
    );
  });

  test("read only passes GET, HEAD and OPTIONS and refuses the rest", () => {
    expect(judge([readOnly], "GET")).toEqual(passed);
    expect(judge([readOnly], "HEAD")).toEqual(passed);
    expect(judge([readOnly], "OPTIONS")).toEqual(passed);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "PROPFIND"]) {
      expect(judge([readOnly], method)).toEqual(refused("method"));
    }
    // A method is its letters: no case folding lets a write through.
    expect(judge([readOnly], "get")).toEqual(refused("method"));
  });

  test("every method a request names must pass, overrides included", () => {
    expect(judge([readOnly], ["POST", "GET"])).toEqual(refused("method"));
    expect(judge([readOnly], ["GET", "DELETE"])).toEqual(refused("method"));
    expect(judge([readOnly], ["GET", "HEAD"])).toEqual(passed);
    expect(judge([readOnly], [])).toEqual(refused("method"));
  });

  test("every method is every method but CONNECT", () => {
    const all: EntryRule = {
      kind: "allow",
      methods: null,
      pathPatterns: ["^/v1/"],
    };
    expect(judge([all], "PROPFIND", "/v1/a")).toEqual(passed);
    expect(judge([all], "CONNECT", "/v1/a")).toEqual(refused("method"));
  });

  test("a path off every pattern is refused; one pattern is enough", () => {
    const rule: EntryRule = {
      kind: "allow",
      methods: ["GET"],
      pathPatterns: ["^/api/npm/.*$", "^/simple/"],
    };
    expect(judge([rule], "GET", "/api/npm/left-pad")).toEqual(passed);
    expect(judge([rule], "GET", "/simple/requests/")).toEqual(passed);
    expect(judge([rule], "GET", "/admin")).toEqual(refused("path"));
    expect(judge([rule], "POST", "/simple/x")).toEqual(refused("method"));
  });

  test("a block wins over every allow it meets", () => {
    const rules: EntryRule[] = [
      { kind: "allow", methods: null, pathPatterns: [] },
      { kind: "block", methods: null, pathPatterns: ["^/v1/admin/"] },
      { kind: "block", methods: ["DELETE"], pathPatterns: [] },
    ];
    expect(judge(rules, "GET", "/v1/admin/users")).toEqual(refused("blocked"));
    expect(judge(rules, "DELETE", "/v1/items/1")).toEqual(refused("blocked"));
    expect(judge(rules, "GET", "/v1/items/1")).toEqual(passed);
  });

  test("a block holds a method however its letters are cased", () => {
    const rules: EntryRule[] = [
      { kind: "allow", methods: null, pathPatterns: [] },
      { kind: "block", methods: ["DELETE"], pathPatterns: [] },
    ];
    for (const method of ["delete", "Delete", "dElEtE"]) {
      expect(judge(rules, method)).toEqual(refused("blocked"));
      expect(judge(rules, ["GET", method])).toEqual(refused("blocked"));
    }
    expect(judge(rules, "get")).toEqual(passed);
    expect(judge(rules, "connect")).toEqual(refused("method"));
  });

  test("a method that is not a token is refused", () => {
    const all: EntryRule = { kind: "allow", methods: null, pathPatterns: [] };
    for (const method of ["", "DELETE, GET", "GET ", "DELETE\t", "ſET"]) {
      expect(judge([all], ["GET", method])).toEqual(refused("method"));
    }
  });

  test("a path is judged by its letters' case", () => {
    const rules: EntryRule[] = [
      { kind: "allow", methods: null, pathPatterns: [] },
      { kind: "block", methods: null, pathPatterns: ["^/admin"] },
    ];
    expect(judge(rules, "GET", "/admin/users")).toEqual(refused("blocked"));
    expect(judge(rules, "GET", "/ADMIN/users")).toEqual(passed);
    expect(judge(rules, "GET", "/Admin")).toEqual(passed);
  });

  test("a path is judged with unreserved characters' encoding decoded", () => {
    const rules: EntryRule[] = [
      { kind: "allow", methods: null, pathPatterns: ["^/v1/"] },
      { kind: "block", methods: null, pathPatterns: ["^/v1/admin"] },
    ];
    for (const path of ["/v1/%61dmin", "/v1/a%64%6D%69%6e"]) {
      expect(judge(rules, "GET", path)).toEqual(refused("blocked"));
    }
    expect(judge(rules, "GET", "/%76%31/items")).toEqual(passed);
    expect(judge(rules, "GET", "/v%31/items")).toEqual(passed);
    // Reserved and other characters stay encoded, once: `%25` is not `%`.
    expect(judge(rules, "GET", "/v1/%2561dmin")).toEqual(passed);
    expect(judge(rules, "GET", "/v1/%20admin")).toEqual(passed);
    expect(judge(rules, "GET", "/v1%3Fadmin")).toEqual(refused("path"));
  });

  test("a reserved character's encoding is not decoded, so it matches no pattern written with the character", () => {
    const rules: EntryRule[] = [
      {
        kind: "allow",
        methods: null,
        pathPatterns: ["^/v1/a;b$", "^/v1/q\\?x$"],
      },
    ];
    expect(judge(rules, "GET", "/v1/a;b")).toEqual(passed);
    expect(judge(rules, "GET", "/v1/q?x")).toEqual(passed);
    for (const path of ["/v1/a%3Bb", "/v1/a%3bb", "/v1/q%3Fx", "/v1/q%3fx"]) {
      expect(judge(rules, "GET", path)).toEqual(refused("path"));
    }
  });

  test("a path that may be read otherwise is refused where paths are judged", () => {
    const rule: EntryRule = {
      kind: "allow",
      methods: null,
      pathPatterns: ["^/v1/"],
    };
    for (const raw of [
      "/v1/../admin",
      "/v1/./a",
      "/v1//a",
      "/v1/a\\b",
      "/v1/%2E%2E/admin",
      "/v1/a%2fb",
      "/v1/a%5Cb",
      "/v1/..",
    ]) {
      expect(hasPathTraversal(raw)).toBe(true);
      expect(
        judgeEntryRequest([rule], {
          methods: ["GET"],
          path: "/v1/a",
          rawPath: raw,
        }),
      ).toEqual(refused("traversal"));
    }
    expect(hasPathTraversal("/v1/a/")).toBe(false);
    expect(hasPathTraversal("/v1/a.b/..c")).toBe(false);
    // No pattern, no path to read otherwise.
    expect(
      judgeEntryRequest([readOnly], {
        methods: ["GET"],
        path: "/admin",
        rawPath: "/v1/../admin",
      }),
    ).toEqual(passed);
  });

  test("a backtracking pattern on a block still matches, in one pass", () => {
    const block: EntryRule = {
      kind: "block",
      methods: null,
      pathPatterns: ["^/((a+)+$|a+!$)"],
    };
    const path = `/${"a".repeat(28)}!`;
    expect(judge([readOnly, block], "GET", path)).toEqual(refused("blocked"));
    expect(judge([readOnly, block], "GET", "/b")).toEqual(passed);
  });

  test("the matcher's work grows with the path, not with backtracking", () => {
    const compiled = compilePathPattern("(a+)+$");
    if (!compiled.ok) throw new Error("did not compile");
    expect(compiled.states).toBe(9);
    const stepsFor = (length: number) => {
      const steps = { count: 0 };
      expect(compiled.test(`/${"a".repeat(length - 2)}!`, steps)).toBe(false);
      return steps.count;
    };
    // At most every state once per position.
    expect(stepsFor(1_024)).toBeLessThanOrEqual(1_025 * 9);
    expect(stepsFor(2_048)).toBeLessThanOrEqual(2_049 * 9);
    // Each further position costs at most every state once more.
    expect(stepsFor(2_048) - stepsFor(1_024)).toBeLessThanOrEqual(1_024 * 9);
    const path = `/${"a".repeat(2_046)}!`;
    const times: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const started = performance.now();
      compiled.test(path);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    expect(times[10]).toBeLessThan(1);
  });

  test("a pattern of too many states is not kept", () => {
    expect(checkPathPattern("(a{100}){100}")).toEqual({
      ok: false,
      code: "too_complex",
      at: 0,
      states: 10_001,
    });
    expect(checkPathPattern("(a{100}){9}a{99}")).toEqual({
      ok: true,
      states: 1_000,
    });
    expect(checkPathPattern("(a{100}){9}a{100}")).toEqual({
      ok: false,
      code: "too_complex",
      at: 0,
      states: 1_001,
    });
  });

  test("the pattern's grammar is the linear subset", () => {
    for (const pattern of [
      "^/api/npm/.*$",
      "^/v[0-9]+/(users|groups)/[^/]+$",
      "^/(?:a|b)?\\.json$",
      "\\d{2,}\\w*\\s?\\/x",
      "^/x{3,}",
      "[-a]",
      "[a-]",
      "(|a)",
    ]) {
      expect(checkPathPattern(pattern).ok).toBe(true);
    }
    const problems: Array<[string, PatternProblem["code"], number]> = [
      ["(?=a)", "syntax", 1],
      ["(?<n>a)", "syntax", 1],
      ["(a)\\1", "syntax", 3],
      ["\\bword", "syntax", 0],
      ["a*?", "syntax", 2],
      ["a**", "syntax", 2],
      ["^*", "syntax", 1],
      ["(a", "syntax", 0],
      ["a)", "syntax", 1],
      ["[z-a]", "syntax", 1],
      ["[]", "syntax", 0],
      ["[abc", "syntax", 0],
      ["a{x}", "syntax", 1],
      ["a{3,2}", "syntax", 1],
      ["}", "syntax", 0],
      ["a{101}", "repeat_too_large", 1],
      ["a{1,101}", "repeat_too_large", 1],
    ];
    for (const [pattern, code, at] of problems) {
      expect({ pattern, check: checkPathPattern(pattern) }).toEqual({
        pattern,
        check: { ok: false, code, at },
      });
    }
    expect(checkPathPattern("a".repeat(513))).toEqual({
      ok: false,
      code: "too_long",
      at: 512,
    });
    expect(checkPathPattern("a".repeat(512)).ok).toBe(true);
  });

  test("matches as RegExp.prototype.test does on the subset", () => {
    const cases: Array<[string, string]> = [
      ["^/api/npm/.*$", "/api/npm/x"],
      ["^/api/npm/.*$", "/x/api/npm/"],
      ["npm", "/api/npm/x"],
      ["^/v[0-9]+/", "/v12/a"],
      ["^/v[0-9]+/", "/v/a"],
      ["x$", "/a/x"],
      ["x$", "/a/xy"],
      ["^/a(b|c){2}$", "/abc"],
      ["^/a(b|c){2}$", "/abcb"],
      ["^/[^/]+/[^/]+/git-upload-pack$", "/o/r/git-upload-pack"],
      ["^/[^/]+/[^/]+/git-upload-pack$", "/o/r/s/git-upload-pack"],
      ["^/a.c$", "/a\nc"],
      ["^/(a*)*$", "/aaa"],
      ["\\.", "/a"],
    ];
    for (const [pattern, path] of cases) {
      const compiled = compilePathPattern(pattern);
      if (!compiled.ok) throw new Error(pattern);
      expect({ pattern, path, hit: compiled.test(path) }).toEqual({
        pattern,
        path,
        hit: new RegExp(pattern).test(path),
      });
    }
  });

  test("a rule that cannot be read refuses: a block matches, an allow does not", () => {
    const broken = ["(", "a{101}"];
    for (const pattern of broken) {
      expect(
        judge(
          [readOnly, { kind: "block", methods: null, pathPatterns: [pattern] }],
          "GET",
          "/x",
        ),
      ).toEqual(refused("rule_error"));
      expect(
        judge(
          [{ kind: "allow", methods: null, pathPatterns: [pattern] }],
          "GET",
          "/x",
        ),
      ).toEqual(refused("rule_error"));
    }
    // Another allow that matches still lets it through.
    expect(
      judge(
        [
          { kind: "allow", methods: null, pathPatterns: ["("] },
          { kind: "allow", methods: null, pathPatterns: ["^/x"] },
        ],
        "GET",
        "/x",
      ),
    ).toEqual(passed);
  });

  test("the answer's rules are read field by field", () => {
    expect(
      entryRulesOf([
        {
          kind: "allow",
          methods: ["GET", "HEAD", "OPTIONS"],
          path_patterns: [],
        },
        { kind: "block", methods: null, path_patterns: ["^/admin"] },
      ]),
    ).toEqual([
      { kind: "allow", methods: ["GET", "HEAD", "OPTIONS"], pathPatterns: [] },
      { kind: "block", methods: null, pathPatterns: ["^/admin"] },
    ]);
    for (const bad of [
      undefined,
      null,
      [],
      {},
      [null],
      [{ kind: "deny", methods: null, path_patterns: [] }],
      [{ kind: "allow", methods: [], path_patterns: [] }],
      [{ kind: "allow", methods: ["CONNECT"], path_patterns: [] }],
      [{ kind: "allow", methods: "GET", path_patterns: [] }],
      [{ kind: "allow", path_patterns: [] }],
      [{ kind: "allow", methods: null }],
      [{ kind: "allow", methods: null, path_patterns: [""] }],
      [{ kind: "allow", methods: null, path_patterns: [1] }],
    ]) {
      expect(entryRulesOf(bad)).toBeNull();
    }
  });
});
