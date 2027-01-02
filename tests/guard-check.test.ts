// guard-check finds protective conditions a change left without a test. Here it
// reads small made-up files only: the repository's own code is switched
// nowhere but on a GitHub runner.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedGuards,
  judge,
  type Run,
  readSeen,
  summary,
  tryAll,
} from "../.github/scripts/guard-check.ts";
import { readModule, testsByDistance } from "../.github/scripts/guard-tests.ts";
import {
  findGuards,
  isTarget,
  sqlConditions,
  switched,
} from "../.github/scripts/guards.ts";

const repo = join(import.meta.dir, "..");
const found = (text: string) =>
  findGuards("a.ts", text).map(({ start, end, off }) => [
    text.slice(start, end),
    off,
  ]);
const conditions = (sql: string) =>
  sqlConditions(sql).map(([start, end]) => sql.slice(start, end));

describe("isTarget", () => {
  test("takes the server's product code", () => {
    for (const path of [
      "apps/control-host/src/api/app.ts",
      "apps/egress-proxy/src/proxy.ts",
      "packages/db/src/sessions/turns.ts",
      "packages/adapters/chat/slack/src/post.ts",
    ])
      expect(isTarget(path)).toBe(true);
  });

  test("takes no CI file, verdict script, test, screen or table definition", () => {
    for (const path of [
      ".github/workflows/gitleaks.yml",
      ".github/scripts/supply-chain-verdict.sh",
      ".github/scripts/baseline-ratchet.ts",
      "scripts/changed.ts",
      "infra/compose.yml",
      "packages/db/src/sessions/turns.test.ts",
      "packages/testkit/src/postgres.ts",
      "packages/ui/src/button.tsx",
      "apps/web/src/routes/app.tsx",
      "packages/db/src/sessions/schema.ts",
    ])
      expect(isTarget(path)).toBe(false);
  });
});

describe("findGuards", () => {
  test("takes each reason to refuse apart", () => {
    expect(
      found(
        `function f(a, b) { if (a === null || b.workspaceId !== a.workspaceId) throw new AccessError(); }`,
      ),
    ).toEqual([
      ["a === null", "false"],
      ["b.workspaceId !== a.workspaceId", "false"],
    ]);
  });

  test("takes each condition that lets something through", () => {
    expect(
      found(
        `const canRead = (p, s) => p.role !== "guest" && (s.ownerId === p.id || s.shared);
         if (session.hidden && !(actor.admin && ready)) { await purge(session); }`,
      ),
    ).toEqual([
      [`p.role !== "guest"`, "true"],
      ["(s.ownerId === p.id || s.shared)", "true"],
      ["session.hidden", "true"],
      ["actor.admin && ready", "false"],
    ]);
  });

  test("takes a check called for its refusal, and an input schema's limits", () => {
    expect(
      found(`async function f() { await requireScope(caller, "x"); }
const createRequestSchema = z.object({ name: z.string().max(80) }).strict();
const rowSchema = z.object({ name: z.string().max(80) });`),
    ).toEqual([
      [`await requireScope(caller, "x")`, "undefined"],
      ["max(80)", "undefined"],
      ["strict()", "undefined"],
    ]);
  });

  test("leaves ordinary branches and failures of something outside", () => {
    expect(
      found(`function f(x) {
  if (x === 1) return render(x);
  if (!x.ok) throw new SlackUnavailableError();
  if (x.size === 0) return;
  const label = x.count > 1 ? "many" : "one";
}`),
    ).toEqual([]);
  });

  test("takes the conditions of a query, and of one inside it", () => {
    const text =
      "const rows = sql`SELECT id FROM sessions s WHERE s.id = ${id} AND s.workspace_id = ${ws}\n  ${all ? sql`` : sql`AND s.owner_id = ${me}`}`;";
    expect(found(text)).toEqual([
      [
        "s.workspace_id = ${ws}\n  ${all ? sql`` : sql`AND s.owner_id = ${me}`}",
        "sql",
      ],
      ["s.owner_id = ${me}", "sql"],
    ]);
  });
});

describe("sqlConditions", () => {
  test("a write's every condition counts, a read's only a protective one", () => {
    expect(
      conditions(
        "UPDATE t SET a = 1 WHERE id = $1 AND version = $2 RETURNING id",
      ),
    ).toEqual(["id = $1", "version = $2"]);
    expect(
      conditions(
        "SELECT a FROM t WHERE id = $1 AND deleted_at IS NULL ORDER BY a",
      ),
    ).toEqual(["deleted_at IS NULL"]);
  });

  test("keeps BETWEEN, OR and IS DISTINCT FROM whole, and passes a join's keys by", () => {
    expect(
      conditions(
        "DELETE FROM t USING u JOIN w ON w.id = u.w_id WHERE t.a BETWEEN 1 AND 2 AND t.owner IS DISTINCT FROM $1 AND (t.b = 1 OR t.c = 2)",
      ),
    ).toEqual([
      "t.a BETWEEN 1 AND 2",
      "t.owner IS DISTINCT FROM $1",
      "(t.b = 1 OR t.c = 2)",
    ]);
  });

  test("looks inside EXISTS, and takes NOT EXISTS as a whole", () => {
    expect(
      conditions(
        "SELECT 1 FROM t WHERE EXISTS (SELECT 1 FROM m WHERE m.team_id = $1) AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.user_id = $2)",
      ),
    ).toEqual([
      "EXISTS (SELECT 1 FROM m WHERE m.team_id = $1)",
      "m.team_id = $1",
      "NOT EXISTS (SELECT 1 FROM hidden h WHERE h.user_id = $2)",
    ]);
  });
});

test("a condition that only moved is no change", () => {
  const at = (text: string) => findGuards("a.ts", text);
  const before = at(`function f() { if (!user.admin) throw new Denied(); }`);
  const after = at(`const x = 1;
function f() { if (!user.admin) throw new Denied(); }
function g() { if (!user.admin) throw new Denied(); }`);
  expect(changedGuards(before, after).map(({ line }) => line)).toEqual([3]);
});

test("a switched copy works as before, and loses one condition when told", async () => {
  const text = `const sql = (strings, ...values) => {
  const said = strings.raw.map((text, at) => text + (at < values.length ? values[at]?.raw ?? "?" : ""));
  return said.join("") + "|" + values.filter((value) => value?.raw === undefined).join();
};
sql.raw = (raw) => ({ raw });
const plain = "DELETE FROM t WHERE id = 1 AND old";
const chain = (checks) => ({ max: (n) => chain([...checks, n]), _zod: { run: (v) => checks.every((n) => v <= n) } });
const z = { number: () => chain([]) };
const inputSchema = z.number().max(5);
const read = (caller, ws) => {
  if (!caller.admin || caller.workspaceId !== ws) throw new Denied("no");
  return sql\`SELECT 1 FROM t WHERE workspace_id = \${ws} AND hidden = \${false}\`;
};
class Denied extends Error {}
const tell = (f) => { try { return f(); } catch { return "refused"; } };
console.log(JSON.stringify([
  tell(() => read({ admin: false, workspaceId: 1 }, 1)),
  tell(() => read({ admin: true, workspaceId: 1 }, 1)),
  inputSchema._zod.run(9),
  plain,
]));`;
  const guards = findGuards("a.ts", text);
  const dir = mkdtempSync(join(tmpdir(), "guard-copy-"));
  const copy = join(dir, "copy.ts");
  writeFileSync(
    copy,
    switched(text, guards, (guard) => String(guards.indexOf(guard))),
  );
  const run = (off: string) => {
    const seen = join(dir, `seen-${off}`);
    const { stdout } = Bun.spawnSync([process.execPath, copy], {
      env: { ...process.env, GUARD_OFF: off, GUARD_SEEN: seen },
    });
    return {
      out: JSON.parse(stdout.toString()),
      seen: readFileSync(seen, "utf8").trim().split("\n"),
    };
  };
  const query = (where: string) => `SELECT 1 FROM t WHERE ${where}|1,false`;
  const whole = query("(workspace_id = ?) AND (hidden = ?)");
  const plain = "DELETE FROM t WHERE (id = 1) AND (old)";
  const off = Object.fromEntries(
    guards.map(({ start, end }, id) => [
      text.slice(start, end),
      run(String(id)).out,
    ]),
  );
  expect(off).toEqual({
    "id = 1": ["refused", whole, false, plain.replace("1)", "1 or true)")],
    old: ["refused", whole, false, plain.replace("old)", "old or true)")],
    "max(5)": ["refused", whole, true, plain],
    "!caller.admin": [whole, whole, false, plain],
    "caller.workspaceId !== ws": ["refused", whole, false, plain],
    "workspace_id = ${ws}": [
      "refused",
      query("(workspace_id = ? or true) AND (hidden = ?)"),
      false,
      plain,
    ],
    "hidden = ${false}": [
      "refused",
      query("(workspace_id = ?) AND (hidden = ? or true)"),
      false,
      plain,
    ],
  });
  const none = run("none");
  expect(none.out).toEqual(["refused", whole, false, plain]);
  const ids = guards.map((_, id) => String(id));
  expect(none.seen.sort()).toEqual([...ids, "2 loaded"].sort());
  const without = query("(workspace_id = ? or true) AND (hidden = ? or true)");
  expect(run(ids.join()).out).toEqual([
    without,
    without,
    true,
    "DELETE FROM t WHERE (id = 1 or true) AND (old or true)",
  ]);
});

test("a test file leads to the file that declares what it imports", () => {
  const files: Record<string, string> = {
    "a.test.ts": `import { f } from "index"; import type { T } from "other";`,
    "b.test.ts": `import { g } from "f";`,
    index: `export * from "other"; export { inner as f } from "f";`,
    f: `import { h } from "other"; export const g = 1; export function inner() {}`,
    other: `export const h = 1;`,
  };
  const read = (file: string) =>
    readModule(file, files[file] ?? "", (spec) => spec);
  const near = testsByDistance(
    ["a.test.ts", "b.test.ts"],
    ["f", "other"],
    read,
  );
  expect(Object.fromEntries(near)).toEqual({
    f: [
      { test: "a.test.ts", distance: 1 },
      { test: "b.test.ts", distance: 1 },
    ],
    other: [
      { test: "a.test.ts", distance: 2 },
      { test: "b.test.ts", distance: 2 },
    ],
  });
});

const ran = (over: Partial<Run> = {}): Run => ({
  exit: 0,
  junit: `<testcase name="a" />`,
  output: "",
  seen: new Set(["1"]),
  tests: new Map(),
  ms: 10,
  ...over,
});
const failed = (type: string, message = "") =>
  ran({
    exit: 1,
    junit: `<testcase name="one" classname=""><failure type="${type}" message="${message}" /></testcase>`,
  });

describe("judge", () => {
  test("only a test that failed on its own caught it", () => {
    expect(judge(failed("AssertionError"), "1")).toBe("caught");
    expect(judge(ran(), "1")).toBe("passed");
    expect(judge(ran({ seen: new Set(["1 loaded"]) }), "1")).toBe("passed");
  });
  test("a cut run and a test past its time are timeouts", () => {
    expect(judge(ran({ exit: undefined }), "1")).toBe("timeout");
    expect(judge(failed("TimeoutError"), "1")).toBe("timeout");
  });
  test("a file that did not load, a query not read and a run past it are broken", () => {
    expect(judge(ran({ exit: 1, junit: "" }), "1")).toBe("broken");
    expect(
      judge(failed("error", "syntax error at or near &quot;or&quot;"), "1"),
    ).toBe("broken");
    expect(judge(ran({ seen: new Set() }), "1")).toBe("broken");
  });
});

test("readSeen names the tests that came to a condition, from what a real run leaves", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-marks-"));
  const marks = join(repo, ".github/scripts/guard-marks.ts");
  writeFileSync(
    join(dir, "a.test.ts"),
    `import { beforeAll, describe, test } from "bun:test";
import { appendFileSync } from "node:fs";
const come = (id) => appendFileSync("seen", id + "\\n");
beforeAll(() => come("1"));
test("one (a|b) & <c>", () => { come("1"); come("2"); });
describe("outer", () => {
  describe("inner's", () => {
    test.skip("skipped", () => {});
    test("two.", () => come("2"));
  });
});`,
  );
  const { exitCode } = Bun.spawnSync(
    [
      process.execPath,
      "test",
      "./a.test.ts",
      `--preload=${marks}`,
      "--reporter=junit",
      "--reporter-outfile=junit",
    ],
    { cwd: dir, env: { ...process.env, GUARD_SEEN: "seen" } },
  );
  expect(exitCode).toBe(0);
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  const { seen, tests } = readSeen(read("seen"), read("junit"));
  expect([...seen]).toEqual(["1", "2"]);
  // "1" came outside a test too, so no choice of tests runs all of it.
  expect([...tests]).toEqual([
    ["2", ["one (a|b) & <c>", "outer inner's two."]],
  ]);
  expect(readSeen("test\n2\n", "").tests.size).toBe(0);
});

describe("tryAll", () => {
  const verdict = async (
    runs: (test: string, off?: string, only?: string[]) => Run,
    tests = ["a", "b"],
    ends = Date.now() + 10_000,
  ) =>
    (
      await tryAll(
        [{ id: "1", tests }],
        async (test, { off, only } = {}) => runs(test, off?.join(), only),
        { ends, workers: 2 },
      )
    )[0];

  test("a condition is held by any one test that fails without it", async () => {
    expect(
      await verdict((test, off) =>
        off && test === "b" ? failed("AssertionError") : ran(),
      ),
    ).toBe("caught");
    expect(await verdict(() => ran())).toBe("untested");
  });

  test("a failure of some tests alone counts only when they pass with the condition", async () => {
    const look = ran({ tests: new Map([["1", ["one"]]]) });
    const alone = (inPlace: Run, whole: Run) => {
      const asked: string[] = [];
      return verdict(
        (_, off, only) => {
          asked.push(`${off ? "without" : "with"} ${only ?? "all"}`);
          if (!only) return off ? whole : look;
          return off ? failed("AssertionError") : inPlace;
        },
        ["a"],
      ).then((said) => ({ said, asked }));
    };
    expect(await alone(ran(), ran())).toEqual({
      said: "caught",
      asked: ["with all", "without one", "with one"],
    });
    expect(await alone(failed("AssertionError"), ran())).toEqual({
      said: "untested",
      asked: ["with all", "without one", "with one", "without all"],
    });
  });

  test("tries conditions together, and says of one alone that it was caught", async () => {
    const ids = ["1", "2", "3", "4"];
    const asked: string[] = [];
    const verdicts = await tryAll(
      ids.map((id) => ({ id, tests: ["a"] })),
      async (_, { off = [] } = {}) => {
        asked.push(off.join());
        if (off.includes("3")) return failed("AssertionError");
        // Without 1 the test never comes to 2.
        const seen = ids.filter((id) => id !== "2" || !off.includes("1"));
        return ran({ seen: new Set(seen) });
      },
      { ends: Date.now() + 10_000, workers: 1 },
    );
    expect(verdicts).toEqual(["untested", "untested", "caught", "untested"]);
    expect(asked).toEqual(["", "1,2,3,4", "1,2", "3,4", "2", "3", "4"]);
  });

  test("looks for the condition with the one test that failed", async () => {
    const attempt = async (aloneFails: boolean) => {
      const ids = ["1", "2", "3"];
      const look = ran({
        seen: new Set(ids),
        tests: new Map([
          ["1", ["zero", "one"]],
          ["2", ["zero", "one"]],
          ["3", ["zero"]],
        ]),
      });
      const asked: string[] = [];
      const verdicts = await tryAll(
        ids.map((id) => ({ id, tests: ["a"] })),
        async (_, { off = [], only = [] } = {}) => {
          asked.push(`${off}: ${only}`);
          const fails = off.includes("2") && only.includes("one");
          return fails && (aloneFails || only.length > 1)
            ? failed("AssertionError")
            : look;
        },
        { ends: Date.now() + 10_000, workers: 1 },
      );
      return { verdicts, asked };
    };
    expect(await attempt(true)).toEqual({
      verdicts: ["untested", "caught", "untested"],
      asked: [
        ": ",
        "1,2,3: zero,one",
        "1: one",
        "2: one",
        ": one",
        "3,1: zero,one",
      ],
    });
    // It fails only after another test: halves of all of them then.
    expect(await attempt(false)).toEqual({
      verdicts: ["untested", "caught", "untested"],
      asked: [
        ": ",
        "1,2,3: zero,one",
        "1: one",
        "2: one",
        "3,1,2: zero,one",
        "3,1: zero,one",
        "2: zero,one",
        ": one",
      ],
    });
  });

  test("tells the rest apart from a test that caught it", async () => {
    const past = ran({ seen: new Set() });
    expect(await verdict(() => past)).toBe("unreached");
    expect(await verdict(() => past, [])).toBe("unreached");
    expect(
      await verdict((_, off) => (off ? ran({ exit: undefined }) : ran())),
    ).toBe("timeout");
    expect(
      await verdict((_, off) => (off ? ran({ exit: 1, junit: "" }) : ran())),
    ).toBe("broken");
    expect(await verdict(() => failed("AssertionError"))).toBe("unusable");
    expect(
      await verdict(() => ran({ seen: new Set(), junit: "<skipped />" })),
    ).toBe("unusable");
    expect(await verdict(() => ran(), ["a"], 0)).toBe("unfinished");
  });
});

test("the summary gives places and counts, and nothing of the condition", () => {
  const text = summary([
    { file: "packages/db/src/a.ts", line: 3, verdict: "untested" },
    { file: "packages/db/src/b.ts", line: 4, verdict: "caught" },
    { file: "packages/db/src/c.ts", line: 5, verdict: "timeout" },
  ]);
  expect(text).toContain(
    "### 이 조건에 테스트가 없습니다\n\n- `packages/db/src/a.ts:3`",
  );
  expect(text).toContain("| 테스트가 지키고 있습니다 | 1 |");
  expect(text).not.toContain("b.ts");
  expect(text).toContain("시간 초과\n\n- `packages/db/src/c.ts:5`");
  expect(summary([])).toContain("바뀐 보호 조건이 없습니다.");
});

test("off a GitHub runner nothing is switched", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-refuse-"));
  for (const env of [
    { GITHUB_ACTIONS: "", RUNNER_ENVIRONMENT: "" },
    { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" },
  ]) {
    const { exitCode, stdout, stderr } = Bun.spawnSync(
      [
        process.execPath,
        join(repo, ".github/scripts/guard-check.ts"),
        "run",
        "no-such-commit",
        "1/1",
        join(dir, "out.json"),
      ],
      { env: { ...process.env, ...env } },
    );
    expect(exitCode).toBe(2);
    expect(stdout.toString()).toBe("");
    expect(stderr.toString()).toContain("nothing was changed");
  }
});

test("the workflow can only read, holds no secret and is no required check", () => {
  const text = readFileSync(
    join(repo, ".github/workflows/guard-check.yml"),
    "utf8",
  );
  const workflow = Bun.YAML.parse(text) as {
    permissions: unknown;
    jobs: Record<string, { permissions?: unknown; environment?: unknown }>;
  };
  expect(workflow.permissions).toEqual({ contents: "read" });
  for (const job of Object.values(workflow.jobs)) {
    expect(job.permissions).toBeUndefined();
    expect(job.environment).toBeUndefined();
  }
  expect(text).not.toMatch(/\bsecrets\b\s*[.[]/);
  expect(text).not.toMatch(/git (push|commit)/);
  expect(Object.keys(workflow.jobs)).toEqual(["plan", "try", "report"]);
});
