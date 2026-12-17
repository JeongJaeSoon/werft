import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assign,
  assignSuite,
  DEFAULT_TEST_SECONDS,
  forShard,
  type IntegrationJob,
  matrix,
  pickedOf,
  pickedShardFiles,
  pickedShards,
  readJobs,
  readJunit,
  shardFiles,
  slowCases,
  slowNotice,
  treeReaders,
  verifyRun,
} from "../.github/scripts/integration-jobs.ts";
import { suiteFiles } from "../.github/scripts/test-files.ts";

const repo = join(import.meta.dir, "..");
const script = join(repo, ".github", "scripts", "integration-jobs.ts");

function job(
  domain: string,
  paths: string[],
  skips: IntegrationJob["skips"] = [],
  shards = 1,
): IntegrationJob {
  return { domain, paths, skips, shards, weights: {} };
}

/** An unsharded domain's one matrix entry. */
function entry(
  domain: string,
  postgres: boolean,
  localstack: boolean,
  docker: boolean,
) {
  return {
    domain,
    name: domain,
    shard: 1,
    shards: 1,
    postgres,
    localstack,
    docker,
  };
}

function workflow(entries: string): string {
  return `domains:
${entries}`;
}

async function run(args: string[]) {
  const child = Bun.spawn(["bun", script, ...args], {
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, lines: stdout.split("\n").filter(Boolean), stderr };
}

describe("integration-jobs.ts", () => {
  test("reads each matrix entry's domain, paths and declared skips", () => {
    expect(
      readJobs(
        workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            paths: [packages/db/]
          - domain: storage
            postgres: false
            localstack: true
            docker: false
            paths: [packages/storage/, tests/object-store.]
            skips:
              - file: packages/storage/src/a.test.ts
                test: only on macOS
`),
      ),
    ).toEqual([
      job("db", ["packages/db/"]),
      job(
        "storage",
        ["packages/storage/", "tests/object-store."],
        [{ file: "packages/storage/src/a.test.ts", test: "only on macOS" }],
      ),
    ]);
  });

  test("refuses a matrix entry that leaves a service flag or its paths out", () => {
    expect(() =>
      readJobs(
        workflow(`          - domain: db
            postgres: true
            docker: false
            paths: [packages/db/]
`),
      ),
    ).toThrow("db: localstack must be true or false");
    expect(() =>
      readJobs(
        workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            paths: []
`),
      ),
    ).toThrow("db: paths must be a non-empty list");
    expect(() => readJobs("domains: []\n")).toThrow("has no domains list");
    expect(() => readJobs("")).toThrow("has no domains list");
  });

  test("reads every domain's reads_tree prefixes, none when a domain declares none, and refuses one that is no list", () => {
    expect(
      treeReaders(
        workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            paths: [packages/db/]
          - domain: worker
            postgres: false
            localstack: false
            docker: false
            paths: [tests/]
            reads_tree: [tests/a., tests/b.]
`),
      ),
    ).toEqual(["tests/a.", "tests/b."]);
    for (const value of ["tests/a.", "[tests/a., '']"]) {
      expect(() =>
        treeReaders(
          workflow(`          - domain: worker
            postgres: false
            localstack: false
            docker: false
            paths: [tests/]
            reads_tree: ${value}
`),
        ),
      ).toThrow("worker: reads_tree must be a list of prefixes");
    }
  });

  const declared = workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            paths: [packages/db/]
          - domain: storage
            postgres: false
            localstack: true
            docker: false
            paths: [packages/storage/]
          - domain: egress
            postgres: false
            localstack: false
            docker: true
            paths: [apps/egress-proxy/]
`);

  test("the matrix holds only the planned domains, in declaration order, with their services", () => {
    expect(matrix(declared, '["egress","db"]')).toEqual([
      entry("db", true, false, false),
      entry("egress", false, false, true),
    ]);
    expect(matrix(declared, '["storage"]')).toEqual([
      entry("storage", false, true, false),
    ]);
  });

  test("a sharded domain gives the matrix one entry per shard, each with the domain's services", () => {
    const sharded = workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            shards: 3
            paths: [packages/db/]
          - domain: egress
            postgres: false
            localstack: false
            docker: true
            paths: [apps/egress-proxy/]
`);
    expect(readJobs(sharded)[0]).toEqual(job("db", ["packages/db/"], [], 3));
    expect(matrix(sharded, '["db","egress"]')).toEqual([
      ...[1, 2, 3].map((shard) => ({
        domain: "db",
        name: `db ${shard}/3`,
        shard,
        shards: 3,
        postgres: true,
        localstack: false,
        docker: false,
      })),
      entry("egress", false, false, true),
    ]);
    for (const shards of ["0", "-1", "1.5", '"2"', "null"]) {
      expect(() =>
        readJobs(
          workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            shards: ${shards}
            paths: [packages/db/]
`),
        ),
      ).toThrow("db: shards must be a whole number of 1 or more");
    }
  });

  test("shards split a domain's files so that each runs in exactly one shard", () => {
    const owned = ["a", "b", "c", "d", "e"].map((n) => `${n}.test.ts`);
    expect([1, 2].map((shard) => shardFiles(owned, 2, shard))).toEqual([
      ["a.test.ts", "c.test.ts", "e.test.ts"],
      ["b.test.ts", "d.test.ts"],
    ]);
    expect(shardFiles(owned, 1, 1)).toEqual(owned);
    for (const shard of [0, 3, 1.5, Number.NaN]) {
      expect(() => shardFiles(owned, 2, shard)).toThrow(
        `no shard ${shard} of 2`,
      );
    }
    // Fewer files than shards would leave a shard empty, and `bun test`
    // with no path runs the whole suite.
    expect(() =>
      assign(["packages/db/a.test.ts"], [job("db", ["packages/db/"], [], 2)]),
    ).toThrow("db has 1 files for 2 shards");
  });

  test("weights deal each file, heaviest first, to the lightest shard", () => {
    const owned = ["a", "b", "c", "d"].map((n) => `${n}.test.ts`);
    const weights = { "a.test.ts": 5, "b.test.ts": 4, "c.test.ts": 3 };
    // By position c would join a, 8s against 5s; by weight it joins b, and
    // d, which has no weight, counts as 1s.
    expect([1, 2].map((shard) => shardFiles(owned, 2, shard, weights))).toEqual(
      [
        ["a.test.ts", "d.test.ts"],
        ["b.test.ts", "c.test.ts"],
      ],
    );
    for (const weights of [
      "[1]",
      "x",
      "{a.test.ts: 0}",
      "{a.test.ts: -1}",
      "{a.test.ts: x}",
    ]) {
      expect(() =>
        readJobs(
          workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            weights: ${weights}
            paths: [packages/db/]
`),
        ),
      ).toThrow("db: weights must map test files to seconds above 0");
    }
    expect(() =>
      assign(
        ["a.test.ts"],
        [{ ...job("a", ["a"]), weights: { "b.test.ts": 3 } }],
      ),
    ).toThrow("a: weight for b.test.ts, which it does not run");
  });

  test("each shard is held to the declared skips of its own files only", () => {
    const skip = { file: "packages/storage/b.test.ts", test: "on macOS only" };
    const storage = job("storage", ["packages/storage/"], [skip], 2);
    const owned = ["packages/storage/a.test.ts", "packages/storage/b.test.ts"];
    const [first, second] = [1, 2].map((shard) => shardFiles(owned, 2, shard));
    // The shard without b.test.ts does not wait for its skip…
    expect(
      verifyRun(forShard(storage, first!), first!, [
        { file: "packages/storage/a.test.ts", skipped: false, test: "x" },
      ]),
    ).toEqual([]);
    // …and the shard with it still must skip it.
    expect(
      verifyRun(forShard(storage, second!), second!, [
        { file: "packages/storage/b.test.ts", skipped: false, test: skip.test },
      ]),
    ).toEqual([
      "declared skip did not skip: packages/storage/b.test.ts > on macOS only",
    ]);
  });

  test("the matrix refuses an empty, malformed, repeated or unknown plan", () => {
    for (const planned of ["[]", "", "null", "{}", '"db"', "[true]", "db"]) {
      expect(() => matrix(declared, planned)).toThrow(
        "planned domains must be a non-empty JSON array of names",
      );
    }
    expect(() => matrix(declared, '["db","db"]')).toThrow("name one twice");
    expect(() => matrix(declared, '["db","surface"]')).toThrow(
      "no integration domain named surface",
    );
  });

  test("gives every file to the one job whose prefix it starts with", () => {
    const assigned = assign(
      [
        "apps/control-host/a.test.ts",
        "packages/db/b.test.ts",
        "tests/c.test.ts",
      ],
      [
        job("api", ["apps/control-host/", "tests/c."]),
        job("db", ["packages/db/"]),
      ],
    );

    expect(Object.fromEntries(assigned)).toEqual({
      api: ["apps/control-host/a.test.ts", "tests/c.test.ts"],
      db: ["packages/db/b.test.ts"],
    });
  });

  test("gives a file under nested prefixes to the job with the longest one", () => {
    const assigned = assign(
      [
        "packages/db/src/a.test.ts",
        "packages/db/src/session-b.test.ts",
        "packages/db/src/sessions/c.test.ts",
      ],
      [
        job("db", ["packages/db/"]),
        job("sessions", ["packages/db/src/session"]),
      ],
    );

    expect(Object.fromEntries(assigned)).toEqual({
      db: ["packages/db/src/a.test.ts"],
      sessions: [
        "packages/db/src/session-b.test.ts",
        "packages/db/src/sessions/c.test.ts",
      ],
    });
    // A prefix every file of which a longer one took owns nothing.
    expect(() =>
      assign(
        ["packages/db/src/session-b.test.ts"],
        [
          job("db", ["packages/db/"]),
          job("sessions", ["packages/db/src/session"]),
        ],
      ),
    ).toThrow("db: packages/db/ matches no test file");
  });

  test("names every file that belongs to no job or to two, and every stale prefix or empty job", () => {
    expect(() =>
      assign(
        [
          "apps/control-host/a.test.ts",
          "apps/web/b.test.ts",
          "packages/db/c.test.ts",
        ],
        [
          job("api", ["apps/control-host/", "packages/db/"]),
          job("db", ["packages/db/", "packages/gone/"]),
          job("ui", ["packages/ui/"]),
        ],
      ),
    ).toThrow(
      [
        "apps/web/b.test.ts belongs to no integration job",
        "packages/db/c.test.ts belongs to api and db",
        "db: packages/gone/ matches no test file",
        "db has no files",
        "ui: packages/ui/ matches no test file",
        "ui has no files",
      ].join("\n"),
    );
    expect(() =>
      assign(["a.test.ts"], [job("a", ["a"]), job("a", ["b"])]),
    ).toThrow("domain a is declared twice");
    expect(() =>
      assign(
        ["a.test.ts"],
        [job("a", ["a"], [{ file: "b.test.ts", test: "x" }])],
      ),
    ).toThrow("a: declared skip in b.test.ts, which it does not run");
  });

  test("the declared domains give every file of the suite to exactly one job", async () => {
    const jobs = readJobs(
      await readFile(join(repo, ".github", "integration-domains.yml"), "utf8"),
    );
    const files = suiteFiles(repo);
    const assigned = assign(files, jobs);

    expect([...assigned.values()].flat().sort()).toEqual(files);

    // And each file of a sharded domain to exactly one of its shards.
    for (const { domain, shards, weights } of jobs) {
      const owned = assigned.get(domain)!;
      const split = Array.from({ length: shards }, (_, i) =>
        shardFiles(owned, shards, i + 1, weights),
      );
      expect(split.every((part) => part.length > 0)).toBe(true);
      expect(split.flat().sort()).toEqual([...owned].sort());
      expect(new Set(split.flat()).size).toBe(owned.length);
    }
  });

  test("prints the planned domains' matrix as one line of JSON, and fails on an unknown one", async () => {
    const planned = await run(["matrix", '["storage","docker"]']);
    expect(planned.exitCode).toBe(0);
    expect(planned.lines).toHaveLength(1);
    expect(JSON.parse(planned.lines[0]!)).toEqual([
      entry("storage", true, true, false),
      entry("docker", true, false, true),
    ]);
    const db = await run(["matrix", '["db"]']);
    expect(
      (JSON.parse(db.lines[0]!) as { name: string }[]).map((e) => e.name),
    ).toEqual(["db 1/3", "db 2/3", "db 3/3"]);
    const sessions = await run(["matrix", '["sessions"]']);
    expect(
      (JSON.parse(sessions.lines[0]!) as { name: string }[]).map((e) => e.name),
    ).toEqual(["sessions 1/2", "sessions 2/2"]);
    const unknown = await run(["matrix", '["nope"]']);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.lines).toEqual([]);
    expect(unknown.stderr).toContain("no integration domain named nope");
  });

  test("prints a job's files as paths bun test takes literally, and refuses an unknown job", async () => {
    const shards = await Promise.all(
      ["1", "2", "3"].map((shard) => run(["files", "db", shard])),
    );
    for (const shard of shards) {
      expect(shard.exitCode).toBe(0);
      expect(shard.lines.length).toBeGreaterThan(0);
      expect(shard.lines.every((line) => line.startsWith("./"))).toBe(true);
    }
    expect(shards.flatMap((shard) => shard.lines)).toContain(
      "./packages/db/src/migrate.integration.test.ts",
    );

    const unknown = await run(["files", "nope", "1"]);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("no integration job named nope");
    for (const shard of ["0", "4", "x", "1.0"]) {
      const out = await run(["files", "db", shard]);
      expect(out.exitCode).toBe(2);
      expect(out.lines).toEqual([]);
    }
    const noShard = await run(["files", "db"]);
    expect(noShard.exitCode).toBe(2);
    expect(noShard.stderr).toContain("usage:");
  });

  test("check fails the plan for a test file no job owns and passes once one does", async () => {
    const dir = await mkdtemp(join(tmpdir(), "integration-jobs-suite-"));
    try {
      await mkdir(join(dir, ".github"), { recursive: true });
      await mkdir(join(dir, "apps", "api"), { recursive: true });
      await mkdir(join(dir, "apps", "web"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ scripts: { test: "bun test apps" } }),
      );
      await writeFile(join(dir, "apps", "api", "a.test.ts"), "");
      await writeFile(join(dir, "apps", "web", "b.test.ts"), "");
      const api = `          - domain: api
            postgres: true
            localstack: false
            docker: false
            paths: [apps/api/]
`;
      const declare = (entries: string) =>
        writeFile(
          join(dir, ".github", "integration-domains.yml"),
          workflow(entries),
        );

      await declare(api);
      expect(() => assignSuite(dir)).toThrow(
        "apps/web/b.test.ts belongs to no integration job",
      );
      const missing = await run(["check", "--root", dir]);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain(
        "apps/web/b.test.ts belongs to no integration job",
      );

      await declare(
        `${api}          - domain: web
            postgres: false
            localstack: false
            docker: false
            paths: [apps/web/]
`,
      );
      const { assigned } = assignSuite(dir);
      expect([...assigned.entries()]).toEqual([
        ["api", ["apps/api/a.test.ts"]],
        ["web", ["apps/web/b.test.ts"]],
      ]);
      const fixed = await run(["check", "--root", dir]);
      expect(fixed.exitCode).toBe(0);
      expect(fixed.stderr).toContain("2 test files belong to 2 jobs");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    const repoCheck = await run(["check"]);
    expect(repoCheck.exitCode).toBe(0);
    expect(repoCheck.lines).toEqual([]);
    expect((await run(["check", "db"])).exitCode).toBe(2);
    expect((await run(["check", "--root"])).exitCode).toBe(2);
  });

  test("reads bun's own junit report, skipped cases and escaped names included", async () => {
    const dir = await mkdtemp(join(tmpdir(), "integration-jobs-"));
    try {
      await writeFile(
        join(dir, "a.test.ts"),
        `import { describe, test } from "bun:test";
describe("outer", () => {
  test("runs", () => {});
  test.skip('skips "quoted" <tags> & more', () => {});
});
describe.skip("off", () => {
  test("inside", () => {});
});
`,
      );
      const child = Bun.spawn(
        ["bun", "test", "--reporter=junit", "--reporter-outfile=out.xml"],
        { cwd: dir, stderr: "pipe", stdout: "pipe" },
      );
      expect(await child.exited).toBe(0);

      const cases = readJunit(await readFile(join(dir, "out.xml"), "utf8"));
      expect(cases).toEqual([
        {
          file: "a.test.ts",
          seconds: expect.any(Number),
          skipped: false,
          test: "runs",
        },
        {
          file: "a.test.ts",
          seconds: 0,
          skipped: true,
          test: 'skips "quoted" <tags> & more',
        },
        { file: "a.test.ts", seconds: 0, skipped: true, test: "inside" },
      ]);
      expect(
        readJunit('<testcase name="t" file="f" time="6.25" />')[0]?.seconds,
      ).toBe(6.25);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test("names the tests that ran past bun's own limit, slowest first", () => {
    const timed = (test: string, seconds: number) => ({
      file: "a.test.ts",
      seconds,
      skipped: false,
      test,
    });
    const cases = [
      timed("under", 4.9),
      timed("at the limit", DEFAULT_TEST_SECONDS),
      timed("over", 5.1),
      timed("far over", 12),
    ];
    expect(slowCases(cases, DEFAULT_TEST_SECONDS).map((c) => c.test)).toEqual([
      "far over",
      "over",
    ]);
  });

  test("the notice keeps a name with %, a colon, a comma or a line break inside one workflow command", () => {
    const notice = slowNotice("a, b 1/3", [
      {
        file: "a.test.ts",
        seconds: 12.34,
        skipped: false,
        test: "100%: a, b\r\nsecond line",
      },
      { file: "b.test.ts", seconds: 5.5, skipped: false, test: "plain" },
    ]);
    expect(notice).toBe(
      "::notice title=a%2C b 1/3%3A 2 tests over 5s::" +
        "12.3s a.test.ts > 100%25: a, b%0D%0Asecond line%0A5.5s b.test.ts > plain",
    );
    expect(notice).not.toMatch(/[\r\n]/);
  });

  test("fails a run that skipped what the job did not declare, or ran other files than it owns", () => {
    const storage = job(
      "storage",
      ["packages/storage/"],
      [{ file: "packages/storage/b.test.ts", test: "on macOS only" }],
    );
    const owned = ["packages/storage/a.test.ts", "packages/storage/b.test.ts"];

    expect(
      verifyRun(storage, owned, [
        { file: "packages/storage/a.test.ts", skipped: false, test: "x" },
        {
          file: "packages/storage/b.test.ts",
          skipped: true,
          test: "on macOS only",
        },
      ]),
    ).toEqual([]);
    expect(
      verifyRun(storage, owned, [
        { file: "packages/storage/a.test.ts", skipped: true, test: "x" },
        {
          file: "packages/storage/b.test.ts",
          skipped: false,
          test: "on macOS only",
        },
        { file: "packages/db/c.test.ts", skipped: false, test: "y" },
      ]),
    ).toEqual([
      "packages/db/c.test.ts ran but is not owned",
      "undeclared skip: packages/storage/a.test.ts > x",
      "declared skip did not skip: packages/storage/b.test.ts > on macOS only",
    ]);
    expect(
      verifyRun(storage, owned, [
        {
          file: "packages/storage/b.test.ts",
          skipped: true,
          test: "on macOS only",
        },
      ]),
    ).toEqual(["packages/storage/a.test.ts did not run"]);
  });
});

describe("a pull request that runs only the picked files of a domain", () => {
  const owned = ["a", "b", "c", "d", "e", "f"].map((n) => `${n}.test.ts`);
  const db = { ...job("db", [""], [], 3), weights: { "a.test.ts": 10 } };

  test("the picked list only leaves files out: in the domain's order, and none it does not own", () => {
    expect(pickedOf("db", owned, ["c.test.ts", "a.test.ts"])).toEqual([
      "a.test.ts",
      "c.test.ts",
    ]);
    expect(() => pickedOf("db", owned, ["a.test.ts", "x.test.ts"])).toThrow(
      "db: picked files it does not own: x.test.ts",
    );
    for (const picked of [[], null, "a.test.ts", [1]]) {
      expect(() => pickedOf("db", owned, picked)).toThrow(
        "db: the picked files must be a non-empty list",
      );
    }
  });

  test("runs them in fewer shards, by their share of the domain's weight, at least one and never more than the files", () => {
    // a weighs 10 s and the other five 1 s each: 15 s over three shards.
    expect(pickedShards(db, owned, ["b.test.ts", "c.test.ts"])).toBe(1);
    expect(pickedShards(db, owned, ["a.test.ts", "b.test.ts"])).toBe(2);
    expect(pickedShards(db, owned, ["a.test.ts"])).toBe(1);
    expect(pickedShards(db, owned, owned)).toBe(3);
  });

  test("every picked file runs in exactly one shard, and none other", () => {
    for (const picked of [
      ["a.test.ts", "b.test.ts", "f.test.ts"],
      ["b.test.ts", "d.test.ts"],
      owned,
    ]) {
      for (const shards of [1, 2, 3].filter((n) => n <= picked.length)) {
        const split = Array.from({ length: shards }, (_, index) =>
          pickedShardFiles(db, owned, picked, shards, index + 1),
        );
        expect(split.every((files) => files.length > 0)).toBe(true);
        expect(split.flat().sort()).toEqual([...picked].sort());
      }
    }
    // An empty shard would hand `bun test` no path: the whole suite.
    expect(() =>
      pickedShardFiles(db, owned, ["a.test.ts", "b.test.ts"], 3, 1),
    ).toThrow("2 picked files for 3 shards");
  });

  test("at the declared count each shard keeps its picked files of the full run, so none runs longer", () => {
    const sessions = job("sessions", [""], [], 2);
    // By position: shard 1 runs a, c, e and shard 2 b, d, f in the full run.
    // Dealt anew, a and d would share shard 1.
    const picked = ["a.test.ts", "b.test.ts", "d.test.ts", "e.test.ts"];
    expect(
      [1, 2].map((shard) =>
        pickedShardFiles(sessions, owned, picked, 2, shard),
      ),
    ).toEqual([
      ["a.test.ts", "e.test.ts"],
      ["b.test.ts", "d.test.ts"],
    ]);
    // Keeping them would leave shard 2 none: the picked files are dealt anew.
    expect(
      [1, 2].map((shard) =>
        pickedShardFiles(
          sessions,
          owned,
          ["a.test.ts", "c.test.ts", "e.test.ts"],
          2,
          shard,
        ),
      ),
    ).toEqual([["a.test.ts", "e.test.ts"], ["c.test.ts"]]);
  });

  test("verify holds a shard to its picked files: one that did not run, or an unpicked one that did, fails it", () => {
    const picked = ["b.test.ts", "d.test.ts"];
    const mine = pickedShardFiles(db, owned, picked, 1, 1);
    const ran = (files: string[]) =>
      files.map((file) => ({ file, skipped: false, test: "x" }));
    expect(verifyRun(forShard(db, mine), mine, ran(picked))).toEqual([]);
    expect(verifyRun(forShard(db, mine), mine, ran(["b.test.ts"]))).toEqual([
      "d.test.ts did not run",
    ]);
    expect(
      verifyRun(forShard(db, mine), mine, ran([...picked, "a.test.ts"])),
    ).toEqual(["a.test.ts ran but is not owned"]);
  });

  test("the matrix cuts the shards of the domains with picked files and keeps the others", () => {
    const declared = workflow(`          - domain: db
            postgres: true
            localstack: false
            docker: false
            shards: 3
            weights: {a.test.ts: 10}
            paths: [packages/db/]
          - domain: worker
            postgres: false
            localstack: false
            docker: false
            shards: 2
            paths: [tests/]
`);
    const owners = new Map([
      ["db", owned],
      ["worker", ["tests/x.test.ts", "tests/y.test.ts"]],
    ]);
    const names = (files: Record<string, unknown>) =>
      matrix(declared, '["db","worker"]', { files, owned: owners }).map(
        (e) => `${e.name} (${e.shards})`,
      );
    expect(names({ db: ["a.test.ts", "b.test.ts"] })).toEqual([
      "db 1/2 (2)",
      "db 2/2 (2)",
      "worker 1/2 (2)",
      "worker 2/2 (2)",
    ]);
    expect(names({ db: ["c.test.ts"] })).toEqual([
      "db (1)",
      "worker 1/2 (2)",
      "worker 2/2 (2)",
    ]);
    expect(() => names({ storage: ["c.test.ts"] })).toThrow(
      "picked files of unplanned domains: storage",
    );
    expect(() => names({ db: ["tests/x.test.ts"] })).toThrow(
      "db: picked files it does not own: tests/x.test.ts",
    );
  });

  test("ci.yml hands each job its domain's picked files for both files and verify, and records for main whether any domain ran only some", async () => {
    const workflow = Bun.YAML.parse(
      await readFile(join(repo, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          outputs?: Record<string, string>;
          steps: {
            id?: string;
            name?: string;
            run?: string;
            env?: Record<string, string>;
          }[];
        }
      >;
    };
    const { changes, "integration-domain": domainJob } = workflow.jobs;
    expect(changes!.outputs?.test_files).toBe(
      "${{ steps.plan.outputs.test_files }}",
    );
    // ci-reuse.sh reuses only a run whose record reads "all": main runs every
    // file, the net for what a pull request's selection missed.
    expect(changes!.steps.map((step) => step.name)).toContain(
      "Test files of the planned domains ${{ steps.plan.outputs.test_files == '' && 'all' || 'only some' }}",
    );
    const matrixStep = changes!.steps.find((step) => step.id === "domains")!;
    expect(matrixStep.run).toContain(
      'only=(--only "$RUNNER_TEMP/ci-test-files")',
    );
    const suite = domainJob!.steps.find(
      (step) => step.name === "Tests of this domain",
    )!;
    expect(suite.env?.PICKED).toBe(
      "${{ toJSON(fromJSON(needs.changes.outputs.test_files || '{}')[matrix.domain]) }}",
    );
    expect(suite.run).toContain('files "$DOMAIN" "$SHARD" "${only[@]}"');
    expect(suite.run).toContain(
      'verify "$DOMAIN" "$SHARD" "$RUNNER_TEMP/junit.xml" "${only[@]}"',
    );
  });

  describe("from the command line, on this repository", () => {
    const { assigned, jobs } = assignSuite(repo);
    const dbOwned = assigned.get("db")!;
    const picked = [dbOwned[0]!, dbOwned[1]!, dbOwned.at(-1)!];
    const db = jobs.find((j) => j.domain === "db")!;
    const shards = pickedShards(db, dbOwned, picked);
    let dir = "";
    let only = "";
    let plan = "";
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "integration-jobs-picked-"));
      only = join(dir, "picked.json");
      await writeFile(only, JSON.stringify(picked));
      plan = join(dir, "plan.json");
      await writeFile(plan, JSON.stringify({ db: picked }));
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    test("matrix, files and verify agree on the picked files and the cut shards", async () => {
      const planned = await run(["matrix", '["db","storage"]', "--only", plan]);
      expect(planned.exitCode).toBe(0);
      const entries = JSON.parse(planned.lines[0]!) as {
        domain: string;
        shards: number;
      }[];
      expect(entries.filter((e) => e.domain === "db")).toHaveLength(shards);
      expect(entries.filter((e) => e.domain === "storage")).toHaveLength(1);

      const listed: string[] = [];
      for (let shard = 1; shard <= shards; shard++) {
        const out = await run([
          "files",
          "db",
          String(shard),
          "--shards",
          String(shards),
          "--only",
          only,
        ]);
        expect(out.exitCode).toBe(0);
        listed.push(...out.lines.map((line) => line.replace(/^\.\//, "")));
        const report = join(dir, `junit-${shard}.xml`);
        const cases = (files: string[]) =>
          `<testsuites>${files.map((file) => `<testcase file="${file}" name="x" time="0.1"/>`).join("")}</testsuites>`;
        const mine = out.lines.map((line) => line.replace(/^\.\//, ""));
        await writeFile(report, cases(mine));
        const args = [
          "verify",
          "db",
          String(shard),
          report,
          "--shards",
          String(shards),
          "--only",
          only,
        ];
        expect((await run(args)).exitCode).toBe(0);
        // An unpicked file of the domain that ran is no part of this plan.
        await writeFile(report, cases([...mine, dbOwned[2]!]));
        const extra = await run(args);
        expect(extra.exitCode).toBe(1);
        expect(extra.stderr).toContain(`${dbOwned[2]} ran but is not owned`);
      }
      expect(listed.sort()).toEqual([...picked].sort());
    });

    test("a shard count other than the plan's, a file db does not own, or half the options are refused", async () => {
      const wrong = await run([
        "files",
        "db",
        "1",
        "--shards",
        String(shards + 1),
        "--only",
        only,
      ]);
      expect(wrong.exitCode).toBe(2);
      expect(wrong.stderr).toContain("the matrix gives");
      const stray = join(dir, "stray.json");
      await writeFile(
        stray,
        JSON.stringify([...picked, assigned.get("storage")![0]]),
      );
      const notMine = await run([
        "files",
        "db",
        "1",
        "--shards",
        String(shards),
        "--only",
        stray,
      ]);
      expect(notMine.exitCode).toBe(2);
      expect(notMine.stderr).toContain("db: picked files it does not own");
      const half = await run(["files", "db", "1", "--only", only]);
      expect(half.exitCode).toBe(2);
      expect(half.stderr).toContain("usage:");
    });
  });
});
