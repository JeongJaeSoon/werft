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
import { judge, report } from "../scripts/regen-only-check.ts";

type State = Record<string, string>;

const api = "src/api.txt";
const generated = "gen/out.txt";
const released = "migrations/0001_one.sql";
const migration = "migrations/20270102000000_pr.sql";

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

// A state value that fixture() commits as a submodule (gitlink) at that path.
const link = (sha: string) => `gitlink:${sha}`;
const submodule = "sub";
const [subOld, subNew] = [randomBytes(20), randomBytes(20)].map((bytes) =>
  bytes.toString("hex"),
);

const auth = "function f() {\n  a();\n  b();\n  c();\n  d();\n}\n";
// Three functions with the same body, so a line moved between them keeps
// the same three lines of context above and below.
const routesPath = "src/routes.ts";
const added = "src/added.ts";
const guard = "  requireAdmin();";
const body = ["  p1();", "  p2();", "  p3();", "  p4();", "  p5();", "  p6();"];
type Edit = (lines: string[]) => string[];
const keep: Edit = (lines) => lines;
const insertGuard: Edit = (lines) => [
  ...lines.slice(0, 3),
  guard,
  ...lines.slice(3),
];
const dropP4: Edit = (lines) => lines.filter((line) => line !== "  p4();");
const routes = (deleteAll = keep, readOne = keep, other = keep) =>
  (
    [
      ["deleteAll", deleteAll],
      ["readOne", readOne],
      ["other", other],
    ] as const
  )
    .flatMap(([name, edit]) => [`function ${name}() {`, ...edit(body), "}", ""])
    .join("\n");
const base = withApi(
  {
    "src/other.txt": "x\n",
    [submodule]: link(subOld as string),
    "src/auth.ts": auth,
    [routesPath]: routes(),
    "src/blob.bin": "a\0b\n",
    "src/run.sh": "echo\n",
    "src/seed.sql": "x\n-- a\ny\n",
    "src/plus.txt": "x\n",
    [released]: "CREATE TABLE one ();\n",
    "tests/architecture.baseline.ts": "export const lineCap = 1500;\n",
    "packages/core/src/bundle-budget.test.ts": "const BUDGET_BYTES = 107776;\n",
  },
  "a\nb\nc\nd\n",
);
const old: State = {
  ...withApi(base, "a\nb\nc\nd\ne\n"),
  "src/auth.ts":
    "function f() {\n  a();\n  check();\n  b();\n  c();\n  d();\n}\n",
  "src/seed.sql": "x\ny\n",
  "src/plus.txt": "x\n++ y\n",
  [migration]: "ALTER TABLE one ADD x int;\n",
};
// main changes the API source too, so the generated file must follow.
const mainApi = withApi(base, "z\nb\nc\nd\n");
const mainOnly = {
  "migrations/20270103000000_main.sql": "CREATE TABLE two ();\n",
};
const regenerated: State = withApi(old, "z\nb\nc\nd\ne\n");

interface Case {
  old?: State;
  main: State;
  next: State;
  dirty?: boolean;
  /** Paths committed non-executable on the old head although they start with "#!". */
  plainOnOld?: string[];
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
      main: mainApi,
      next: { ...regenerated, [migration]: "ALTER TABLE one ADD y int;\n" },
      pass: false,
      reasons: [
        /_pr\.sql: the branch's own change differs between the heads \(the added file differs between the heads\)$/,
      ],
    },
  ],
  [
    "main의 migration을 받음 PASS",
    {
      main: { ...mainApi, ...mainOnly },
      next: { ...regenerated, ...mainOnly },
      pass: true,
      reasons: [],
    },
  ],
  [
    "base에 이미 있는 migration을 바꿈 FAIL",
    {
      main: mainApi,
      next: { ...regenerated, [released]: "CREATE TABLE one (id int);\n" },
      pass: false,
      reasons: [/0001_one\.sql: the branch's own change differs/],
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
  [
    "같은 손 줄이 같은 파일의 다른 자리로 옮겨짐 FAIL",
    {
      main: mainApi,
      next: {
        ...regenerated,
        "src/auth.ts":
          "function f() {\n  a();\n  b();\n  c();\n  d();\n  check();\n}\n",
      },
      pass: false,
      reasons: [/^src\/auth\.ts: the branch's own change differs/],
    },
  ],
  [
    "'-- '로 시작하는 지운 줄이 다름 FAIL",
    {
      main: { ...mainApi, "src/seed.sql": "x\n-- b\ny\n" },
      next: regenerated,
      pass: false,
      reasons: [/^src\/seed\.sql: the branch's own change differs/],
    },
  ],
  [
    "'++ '로 시작하는 더한 줄이 다름 FAIL",
    {
      main: mainApi,
      next: { ...regenerated, "src/plus.txt": "x\n++ z\n" },
      pass: false,
      reasons: [/^src\/plus\.txt: the branch's own change differs/],
    },
  ],
  [
    "새 head가 브랜치의 손 변경을 잃음 FAIL",
    {
      main: mainApi,
      next: { ...regenerated, "src/auth.ts": auth },
      pass: false,
      reasons: [/^src\/auth\.ts: the branch's own change differs/],
    },
  ],
  [
    "새 head에만 데이터 migration이 더해짐 FAIL",
    {
      main: mainApi,
      next: {
        ...regenerated,
        "migrations/20270104000000_more.sql": "UPDATE one SET x = 1;\n",
      },
      pass: false,
      reasons: [/_more\.sql: .* \(only on the new head\)$/],
    },
  ],
  [
    "같은 3+3 문맥의 다른 함수로 옮긴 손 줄 FAIL",
    {
      old: { ...old, [routesPath]: routes(insertGuard) },
      main: mainApi,
      next: { ...regenerated, [routesPath]: routes(keep, insertGuard) },
      pass: false,
      reasons: [
        /^src\/routes\.ts: the branch's own change differs between the heads \(replaying it onto the new base gives other bytes\)$/,
      ],
    },
  ],
  [
    "같은 꼴 블록의 다른 줄을 지움 FAIL",
    {
      old: { ...old, [routesPath]: routes(dropP4) },
      main: mainApi,
      next: { ...regenerated, [routesPath]: routes(keep, dropP4) },
      pass: false,
      reasons: [
        /^src\/routes\.ts: the branch's own change differs between the heads \(replaying it onto the new base gives other bytes\)$/,
      ],
    },
  ],
  [
    "셋째 함수의 손 줄을 첫째 함수로 옮김 FAIL",
    {
      old: { ...old, [routesPath]: routes(keep, keep, insertGuard) },
      main: mainApi,
      next: { ...regenerated, [routesPath]: routes(insertGuard) },
      pass: false,
      reasons: [
        /^src\/routes\.ts: the branch's own change differs between the heads \(replaying it onto the new base gives other bytes\)$/,
      ],
    },
  ],
  // One unchanged line apart: lines that touch conflict in git merge-file,
  // which fails on the safe side.
  [
    "main이 브랜치 줄 바로 옆 줄을 바꿈 PASS",
    {
      old: { ...old, [routesPath]: routes(insertGuard) },
      main: {
        ...mainApi,
        [routesPath]: routes((lines) =>
          lines.map((line) => (line === "  p2();" ? "  q();" : line)),
        ),
      },
      next: {
        ...regenerated,
        [routesPath]: routes((lines) =>
          insertGuard(
            lines.map((line) => (line === "  p2();" ? "  q();" : line)),
          ),
        ),
      },
      pass: true,
      reasons: [],
    },
  ],
  [
    "브랜치가 더한 파일의 두 head 내용이 같음 PASS",
    {
      old: { ...old, [added]: "new\n" },
      main: mainApi,
      next: { ...regenerated, [added]: "new\n" },
      pass: true,
      reasons: [],
    },
  ],
  [
    "브랜치가 더한 파일의 두 head 내용이 다름 FAIL",
    {
      old: { ...old, [added]: "new\n" },
      main: mainApi,
      next: { ...regenerated, [added]: "newer\n" },
      pass: false,
      reasons: [
        /^src\/added\.ts: the branch's own change differs between the heads \(the added file differs between the heads\)$/,
      ],
    },
  ],
  [
    "브랜치가 지운 파일을 main이 안 바꿈 PASS",
    {
      old: without(old, "src/other.txt"),
      main: mainApi,
      next: without(regenerated, "src/other.txt"),
      pass: true,
      reasons: [],
    },
  ],
  [
    "main이 바꾼 파일을 브랜치가 지움 FAIL",
    {
      old: without(old, "src/other.txt"),
      main: { ...mainApi, "src/other.txt": "x\nmain\n" },
      next: without(regenerated, "src/other.txt"),
      pass: false,
      reasons: [
        /^src\/other\.txt: the branch's own change differs between the heads \(main changes the file the branch deletes\)$/,
      ],
    },
  ],
  [
    "main이 지운 파일을 브랜치가 바꿈 FAIL",
    {
      old: { ...old, "src/other.txt": "x\nbranch\n" },
      main: without(mainApi, "src/other.txt"),
      next: { ...regenerated, "src/other.txt": "x\nbranch\n" },
      pass: false,
      reasons: [
        /^src\/other\.txt: the branch's own change differs between the heads \(main deletes the file the branch changes\)$/,
      ],
    },
  ],
  [
    "같은 이름의 파일을 main과 브랜치가 따로 더함 FAIL",
    {
      old: { ...old, [added]: "new\n" },
      main: { ...mainApi, [added]: "new\n" },
      next: { ...regenerated, [added]: "new\n" },
      pass: false,
      reasons: [
        /^src\/added\.ts: the branch's own change differs between the heads \(main and the branch each add it\)$/,
      ],
    },
  ],
  [
    "한 head에만 있는 파일 FAIL",
    {
      old: { ...old, [added]: "new\n" },
      main: mainApi,
      next: regenerated,
      pass: false,
      reasons: [
        /^src\/added\.ts: the branch's own change differs between the heads \(only on the old head\)$/,
      ],
    },
  ],
  [
    "브랜치가 바꾼 binary 파일 FAIL",
    {
      old: { ...old, "src/blob.bin": "a\0c\n" },
      main: mainApi,
      next: { ...regenerated, "src/blob.bin": "a\0c\n" },
      pass: false,
      reasons: [
        /^src\/blob\.bin: the branch's own change differs between the heads \(binary\)$/,
      ],
    },
  ],
  [
    "브랜치가 실행 권한을 바꾼 파일 FAIL",
    {
      old: { ...old, "src/run.sh": "#!/bin/sh\necho\n" },
      main: mainApi,
      next: { ...regenerated, "src/run.sh": "#!/bin/sh\necho\n" },
      pass: false,
      reasons: [
        /^src\/run\.sh: the branch's own change differs between the heads \(mode changes\)$/,
      ],
    },
  ],
  [
    "브랜치가 더한 파일의 mode가 두 head에서 다름 FAIL",
    {
      old: { ...old, "src/n.sh": "#!/bin/sh\necho\n" },
      main: mainApi,
      next: { ...regenerated, "src/n.sh": "#!/bin/sh\necho\n" },
      plainOnOld: ["src/n.sh"],
      pass: false,
      reasons: [
        /^src\/n\.sh: the branch's own change differs between the heads \(the added file differs between the heads\)$/,
      ],
    },
  ],
  [
    "main이 새로 더한 파일을 새 head가 지움 FAIL",
    {
      main: { ...mainApi, "src/main-only.ts": "main\n" },
      next: regenerated,
      pass: false,
      reasons: [
        /^src\/main-only\.ts: the branch's own change differs between the heads \(the new head deletes a file only main adds\)$/,
      ],
    },
  ],
  [
    "submodule 하나와 다른 사유 파일 하나가 각자 파일 단위로 나옴 FAIL",
    {
      old: { ...old, [submodule]: link(subNew as string) },
      main: mainApi,
      next: {
        ...regenerated,
        [submodule]: link(subNew as string),
        "src/other.txt": "x\ny\n",
      },
      pass: false,
      reasons: [
        /^src\/other\.txt: the branch's own change differs between the heads \(replaying it onto the new base gives other bytes\)$/,
        /^sub: the branch's own change differs between the heads \(a submodule is not judged\)$/,
      ],
    },
  ],
];

const repos: string[] = [];
afterAll(() => {
  for (const repo of repos) rmSync(repo, { recursive: true, force: true });
});

function fixture(
  main: State,
  next: State,
  dirty: boolean,
  before = old,
  plainOnOld: string[] = [],
) {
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
  const commit = (state: State, message: string, plain: string[] = []) => {
    for (const path of git("ls-files", "-z").split("\0").filter(Boolean)) {
      rmSync(join(repo, path), { recursive: true, force: true });
    }
    const submodules: [string, string][] = [];
    for (const [path, content] of Object.entries(state)) {
      const sha = content.match(/^gitlink:([0-9a-f]{40})$/)?.[1];
      if (sha) {
        submodules.push([path, sha]);
        continue;
      }
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      // A file that starts with "#!" is committed executable.
      writeFileSync(join(repo, path), content, {
        mode: content.startsWith("#!") && !plain.includes(path) ? 0o755 : 0o644,
      });
    }
    git("add", "-A");
    // An uninitialized submodule is an empty directory in the working tree.
    for (const [path, sha] of submodules) {
      git("update-index", "--add", "--cacheinfo", `160000,${sha},${path}`);
      mkdirSync(join(repo, path), { recursive: true });
    }
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  commit(base, "base");
  git("switch", "-q", "-c", "pr");
  const oldHead = commit(before, "old head", plainOnOld);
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
  test.each(cases)(
    "%s",
    async (_, { old, main, next, dirty, plainOnOld, pass, reasons }) => {
      const { repo, oldHead, newHead } = fixture(
        main,
        next,
        dirty ?? false,
        old,
        plainOnOld,
      );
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
    },
  );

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
    const { repo, oldHead, newHead } = fixture(base, old, false);
    const verdict = await judge({
      cwd: repo,
      oldHead,
      newHead,
      base: "main",
      regenerate: async () => [],
      migrationProblems: async () => ["pr: its time is not after main's"],
    });
    expect(verdict).toEqual({
      pass: false,
      reasons: ["pr: its time is not after main's"],
    });
  });

  test("prints PASS or FAIL first, then one reason per line", () => {
    const head = randomBytes(20).toString("hex");
    const short = head.slice(0, 10);
    expect(report({ pass: true, reasons: [] }, head, head)).toEqual([
      `PASS ${short}..${short}: only regenerated files changed`,
    ]);
    expect(report({ pass: false, reasons: ["a", "b"] }, head, head)).toEqual([
      `FAIL ${short}..${short}`,
      "- a",
      "- b",
    ]);
  });
});
