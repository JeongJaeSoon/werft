import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { judge, MIGRATIONS, report } from "../scripts/regen-only-check.ts";

type State = Record<string, string>;

const api = "src/api.txt";
const generated = "gen/out.txt";
const journalPath = `${MIGRATIONS}/meta/_journal.json`;
const sql = (tag: string) => `${MIGRATIONS}/${tag}.sql`;
const snapshot = (number: string) =>
  `${MIGRATIONS}/meta/${number}_snapshot.json`;
const journal = (...entries: [number, string, number][]) =>
  `${JSON.stringify(
    {
      version: "7",
      dialect: "postgresql",
      entries: entries.map(([idx, tag, when]) => ({
        idx,
        version: "7",
        when,
        tag,
        breakpoints: true,
      })),
    },
    null,
    2,
  )}\n`;

// The fake generator: the generated file is the API source in capitals.
const withApi = (state: State, source: string): State => ({
  ...state,
  [api]: source,
  [generated]: source.toUpperCase(),
});
const without = (state: State, ...paths: string[]): State =>
  Object.fromEntries(
    Object.entries(state).filter(([path]) => !paths.includes(path)),
  );

const base = withApi(
  {
    "src/other.txt": "x\n",
    [sql("0001_one")]: "CREATE TABLE one ();\n",
    [journalPath]: journal([1, "0001_one", 1000]),
    [snapshot("0001")]: '{"id":"base"}\n',
    "tests/architecture.baseline.ts": "export const lineCap = 1500;\n",
    "packages/core/src/bundle-budget.test.ts": "const BUDGET_BYTES = 107776;\n",
  },
  "a\nb\nc\nd\n",
);
const prSql = "ALTER TABLE one ADD x int;\n";
const old: State = {
  ...without(withApi(base, "a\nb\nc\nd\ne\n"), snapshot("0001")),
  [sql("0002_pr")]: prSql,
  [journalPath]: journal([1, "0001_one", 1000], [2, "0002_pr", 2000]),
  [snapshot("0002")]: '{"id":"old"}\n',
};
// main changes the API source too, so the generated file must follow.
const mainApi = withApi(base, "z\nb\nc\nd\n");
const mainMigration: State = {
  ...without(mainApi, snapshot("0001")),
  [sql("0002_main")]: "CREATE TABLE two ();\n",
  [journalPath]: journal([1, "0001_one", 1000], [2, "0002_main", 1500]),
  [snapshot("0002")]: '{"id":"main"}\n',
};
const regenerated: State = withApi(old, "z\nb\nc\nd\ne\n");
const restacked: State = {
  ...without(regenerated, sql("0002_pr"), snapshot("0002")),
  [sql("0002_main")]: "CREATE TABLE two ();\n",
  [sql("0003_pr")]: prSql,
  [journalPath]: journal(
    [1, "0001_one", 1000],
    [2, "0002_main", 1500],
    [3, "0003_pr", 3000],
  ),
  [snapshot("0003")]: '{"id":"new"}\n',
};

interface Case {
  main: State;
  next: State;
  dirty?: boolean;
  pass: boolean;
  reasons: RegExp[];
}

const cases: [string, Case][] = [
  [
    "생성 파일만 바뀜 PASS",
    { main: mainApi, next: regenerated, pass: true, reasons: [] },
  ],
  [
    "손으로 쓴 줄 하나 더 바뀜 FAIL",
    {
      main: mainApi,
      next: { ...regenerated, "src/other.txt": "x\ny\n" },
      pass: false,
      reasons: [/^src\/other\.txt: the branch's own change differs/],
    },
  ],
  [
    "생성 파일이 생성 결과와 다름 FAIL",
    {
      main: mainApi,
      next: { ...regenerated, [generated]: old[generated] ?? "" },
      pass: false,
      reasons: [/^gen\/out\.txt: differs from what the generator writes/],
    },
  ],
  [
    "migration 내용 바뀜 FAIL",
    {
      main: mainMigration,
      next: { ...restacked, [sql("0003_pr")]: "ALTER TABLE one ADD y int;\n" },
      pass: false,
      reasons: [/^migration pr: SQL differs between the heads$/],
    },
  ],
  [
    "migration 번호만 옮김과 main 몫 받음 PASS",
    { main: mainMigration, next: restacked, pass: true, reasons: [] },
  ],
  [
    "base에 이미 있는 migration을 바꿈 FAIL",
    {
      main: mainMigration,
      next: { ...restacked, [sql("0001_one")]: "CREATE TABLE one (id int);\n" },
      pass: false,
      reasons: [/0001_one\.sql: changes a migration already on the base$/],
    },
  ],
  [
    "작업 tree가 더러움 FAIL",
    {
      main: mainApi,
      next: regenerated,
      dirty: true,
      pass: false,
      reasons: [/^the working tree has uncommitted changes$/],
    },
  ],
  [
    "baseline·번들 예산 파일 값이 바뀜 FAIL",
    {
      main: mainApi,
      next: {
        ...regenerated,
        "tests/architecture.baseline.ts": "export const lineCap = 1480;\n",
        "packages/core/src/bundle-budget.test.ts":
          "const BUDGET_BYTES = 107904;\n",
      },
      pass: false,
      reasons: [
        /^packages\/core\/src\/bundle-budget\.test\.ts: the branch's own change differs/,
        /^tests\/architecture\.baseline\.ts: the branch's own change differs/,
      ],
    },
  ],
];

const repos: string[] = [];
afterAll(() => {
  for (const repo of repos) rmSync(repo, { recursive: true, force: true });
});

function fixture(main: State, next: State, dirty: boolean) {
  const repo = mkdtempSync(join(tmpdir(), "regen-only-"));
  repos.push(repo);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: repo },
    );
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const commit = (state: State, message: string) => {
    for (const path of git("ls-files", "-z").split("\0").filter(Boolean)) {
      rmSync(join(repo, path));
    }
    for (const [path, content] of Object.entries(state)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  commit(base, "base");
  git("switch", "-q", "-c", "pr");
  const oldHead = commit(old, "old head");
  git("switch", "-q", "main");
  commit(main, "main moved");
  git("switch", "-q", "pr");
  // A merge of main whose tree is whatever the case resolves it to.
  git("merge", "-q", "--no-ff", "--no-commit", "-s", "ours", "main");
  const newHead = commit(next, "new head");
  if (dirty) writeFileSync(join(repo, "stray.txt"), "left over\n");
  return { repo, oldHead, newHead };
}

describe("regen-only check", () => {
  test.each(cases)("%s", async (_, { main, next, dirty, pass, reasons }) => {
    const { repo, oldHead, newHead } = fixture(main, next, dirty ?? false);
    const verdict = await judge({
      cwd: repo,
      oldHead,
      newHead,
      base: "main",
      regenerate: async () => [
        {
          path: generated,
          content: readFileSync(join(repo, api), "utf8").toUpperCase(),
        },
      ],
      migrationProblems: async () => [],
    });
    expect(verdict.pass).toBe(pass);
    expect(verdict.reasons).toHaveLength(reasons.length);
    reasons.forEach((reason, index) => {
      expect(verdict.reasons[index]).toMatch(reason);
    });
  });

  test("fails a new head that is not checked out, and an unknown ref", async () => {
    const { repo, oldHead } = fixture(mainApi, regenerated, false);
    const options = {
      cwd: repo,
      base: "main",
      regenerate: async () => [],
      migrationProblems: async () => [],
    };
    const notCheckedOut = await judge({
      ...options,
      oldHead,
      newHead: oldHead,
    });
    expect(notCheckedOut).toEqual({
      pass: false,
      reasons: [`HEAD is not the new head ${oldHead}; check it out first`],
    });
    const unknown = await judge({
      ...options,
      oldHead: "nope",
      newHead: "HEAD",
    });
    expect(unknown.pass).toBe(false);
    expect(unknown.reasons[0]).toStartWith("git rev-parse");
  });

  test("passes on a folder problem only when there is none", async () => {
    const { repo, oldHead, newHead } = fixture(mainMigration, restacked, false);
    const verdict = await judge({
      cwd: repo,
      oldHead,
      newHead,
      base: "main",
      regenerate: async () => [],
      migrationProblems: async () => ["0003_pr: when is not after 0002_main"],
    });
    expect(verdict).toEqual({
      pass: false,
      reasons: ["0003_pr: when is not after 0002_main"],
    });
  });

  test("prints PASS or FAIL first, then one reason per line", () => {
    const head = randomBytes(20).toString("hex");
    const short = head.slice(0, 10);
    expect(report({ pass: true, reasons: [] }, head, head)).toEqual([
      `PASS ${short}..${short}: only regenerated files and migration numbers changed`,
    ]);
    expect(report({ pass: false, reasons: ["a", "b"] }, head, head)).toEqual([
      `FAIL ${short}..${short}`,
      "- a",
      "- b",
    ]);
  });
});
