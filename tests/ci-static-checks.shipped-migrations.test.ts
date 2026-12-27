import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedSinceTag,
  FOLDER,
  journalChangedSince,
  resolveBase,
} from "../.github/scripts/shipped-migrations.ts";

const script = join(
  import.meta.dir,
  "../.github/scripts/shipped-migrations.ts",
);
const first = "0001_a.sql";
const journalPath = join(FOLDER, "meta/_journal.json");
const entries = [
  { idx: 0, version: "7", when: 100, tag: "0001_a", breakpoints: true },
  { idx: 1, version: "7", when: 200, tag: "0002_b", breakpoints: true },
];

function journal(list: unknown[]) {
  writeFileSync(
    join(dir, journalPath),
    JSON.stringify({ version: "7", dialect: "postgresql", entries: list }),
  );
}
const body = "-- one comment\nCREATE TABLE a (id int);";

let dir: string;

function git(...args: string[]) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd: dir, stderr: "pipe" },
  );
  expect(run.exitCode).toBe(0);
}

function put(name: string, text: string) {
  writeFileSync(join(dir, FOLDER, name), text);
}

function run(...extra: string[]) {
  return Bun.spawnSync(["bun", script, dir, ...extra], { stderr: "pipe" });
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "shipped-migrations-"));
  git("init", "-q");
  git("remote", "add", "origin", ".");
  mkdirSync(join(dir, FOLDER, "meta"), { recursive: true });
  put(first, body);
  put("0002_b.sql", "CREATE TABLE b0 (id int);");
  journal(entries);
  const list = (text: string) => writeFileSync(join(dir, "CHANGELOG.md"), text);
  // Neither an older release with other bytes nor a tag of no release is the
  // one compared with.
  list("## v0.9.0\n");
  put(first, "stale");
  git("add", ".");
  git("commit", "-q", "-m", "stale");
  git("tag", "v0.9.0");
  git("tag", "v9.9.9");
  list("## v0.10.0\n\n## v0.9.0\n");
  put(first, body);
  git("commit", "-qam", "ship");
  git("tag", "v0.10.0");
  // main moved on past the tag: a file and a journal entry only main has.
  put("0003_c.sql", "CREATE TABLE c (id int);");
  journal([
    ...entries,
    { idx: 2, version: "7", when: 300, tag: "0003_c", breakpoints: true },
  ]);
  git("add", ".");
  git("commit", "-q", "-m", "main past the tag");
  git("branch", "main-base");
});

function reset() {
  git("checkout", "-q", "--", ".");
  git("clean", "-qfd");
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("shipped-migrations.ts", () => {
  afterEach(reset);

  test("passes while the shipped bytes are the same, and for a new file", () => {
    put("0004_new.sql", "CREATE TABLE d (id int);");
    expect(run().exitCode).toBe(0);
    expect(run("--base", "main-base").exitCode).toBe(0);
    expect(changedSinceTag(dir, "v0.10.0")).toEqual([]);
  });

  test("one changed character in a comment fails, and restoring it passes", () => {
    put(first, body.replace("one", "two"));
    const red = run();
    expect(red.exitCode).toBe(1);
    expect(red.stderr.toString()).toContain(
      `이미 실린 migration은 고치지 말고 새 migration을 더하라: ${FOLDER}/${first}`,
    );
    expect(red.stderr.toString()).toContain("(기준 v0.10.0)");
    put(first, body);
    expect(run().exitCode).toBe(0);
  });

  test("a trailing newline fails", () => {
    put(first, `${body}\n`);
    expect(changedSinceTag(dir, "v0.10.0")).toHaveLength(1);
  });

  test("a deleted shipped file fails", () => {
    rmSync(join(dir, FOLDER, first));
    expect(changedSinceTag(dir, "v0.10.0")).toHaveLength(1);
  });

  test("a file only the base has fails against the base, not the tag", () => {
    put("0003_c.sql", "CREATE TABLE c (id bigint);");
    expect(run().exitCode).toBe(0);
    const red = run("--base", "main-base");
    expect(red.exitCode).toBe(1);
    expect(red.stderr.toString()).toContain(`${FOLDER}/0003_c.sql`);
    expect(red.stderr.toString()).toContain("(기준 ");
    reset();
    expect(run("--base", "main-base").exitCode).toBe(0);
  });

  test("the base can come from the environment, and an empty one is none", () => {
    put("0003_c.sql", "CREATE TABLE c (id bigint);");
    const env = (value: string) =>
      Bun.spawnSync(["bun", script, dir], {
        stderr: "pipe",
        env: { ...process.env, SHIPPED_MIGRATIONS_BASE: value },
      });
    expect(env("main-base").exitCode).toBe(1);
    expect(env("").exitCode).toBe(0);
  });

  test("a base that cannot be resolved fails", () => {
    const red = run("--base", "no-such-ref");
    expect(red.exitCode).not.toBe(0);
    expect(() => resolveBase(dir, "no-such-ref")).toThrow();
  });

  test("no release tag and no origin fails instead of passing", () => {
    const bare = mkdtempSync(join(tmpdir(), "shipped-migrations-bare-"));
    try {
      const sh = (...a: string[]) =>
        Bun.spawnSync(
          ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a],
          {
            cwd: bare,
          },
        );
      sh("init", "-q");
      mkdirSync(join(bare, FOLDER), { recursive: true });
      writeFileSync(join(bare, FOLDER, first), body);
      writeFileSync(join(bare, "CHANGELOG.md"), "## v0.1.0\n");
      sh("add", ".");
      sh("commit", "-q", "-m", "x");
      const red = Bun.spawnSync(["bun", script, bare], { stderr: "pipe" });
      expect(red.exitCode).toBe(1);
      // An origin that answers with no v* tag fails the same way.
      const empty = join(bare, "empty.git");
      Bun.spawnSync(["git", "init", "-q", "--bare", empty]);
      sh("remote", "add", "origin", empty);
      const none = Bun.spawnSync(["bun", script, bare], { stderr: "pipe" });
      expect(none.exitCode).toBe(1);
      expect(none.stderr.toString()).toContain("has a release tag");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  describe("journal", () => {
    const moved = (i: number, field: string, value: unknown) =>
      journal(entries.map((e, n) => (n === i ? { ...e, [field]: value } : e)));

    test("a shipped entry's when changing fails, and restoring it passes", () => {
      moved(1, "when", 201);
      const red = run();
      expect(red.exitCode).toBe(1);
      expect(red.stderr.toString()).toContain("_journal.json");
      expect(red.stderr.toString()).toContain("when");
      reset();
      expect(run().exitCode).toBe(0);
    });

    test("a shipped entry's tag changing fails", () => {
      moved(0, "tag", "0001_z");
      expect(journalChangedSince(dir, "v0.10.0")).toHaveLength(1);
    });

    test("a deleted shipped entry fails", () => {
      journal(entries.slice(0, 1));
      expect(journalChangedSince(dir, "v0.10.0")).toHaveLength(1);
    });

    test("swapping shipped entries fails", () => {
      journal([entries[1], entries[0]]);
      expect(journalChangedSince(dir, "v0.10.0").length).toBeGreaterThan(0);
      expect(run().exitCode).toBe(1);
    });

    test("an entry added after the shipped ones passes", () => {
      journal([
        ...entries,
        { idx: 2, version: "7", when: 300, tag: "0003_c", breakpoints: true },
        { idx: 3, version: "7", when: 400, tag: "0004_d", breakpoints: true },
      ]);
      expect(run().exitCode).toBe(0);
      expect(run("--base", "main-base").exitCode).toBe(0);
    });

    test("an entry only the base has fails against the base, not the tag", () => {
      journal([
        ...entries,
        { idx: 2, version: "7", when: 301, tag: "0003_c", breakpoints: true },
      ]);
      expect(run().exitCode).toBe(0);
      expect(run("--base", "main-base").exitCode).toBe(1);
    });
  });
});
