import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedSince,
  FOLDER,
  newest,
  resolveBase,
} from "../.github/scripts/shipped-migrations.ts";

const script = join(
  import.meta.dir,
  "../.github/scripts/shipped-migrations.ts",
);
const first = "0001_a.sql";
const timed = "20270101000000_b.sql";
const body = "-- one comment\nCREATE TABLE a (id int);";
const second = "CREATE TABLE b (id int);";
const later = "20270103000000_c.sql";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
/** What baseline.json has to say of the two migrations v0.10.0 shipped. */
const replaced = [
  { tag: "0001_a", when: 100, hash: sha256(body) },
  {
    tag: "20270101000000_b",
    when: Date.UTC(2027, 0, 1),
    hash: sha256(second),
  },
];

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

function remove(name: string) {
  rmSync(join(dir, FOLDER, name), { recursive: true });
}

function run(...extra: string[]) {
  return Bun.spawnSync(["bun", script, dir, ...extra], { stderr: "pipe" });
}

/** Puts the baseline in place of the migrations v0.10.0 shipped. */
function putBaseline(migrations: unknown[] = replaced) {
  for (const old of [first, timed, "meta"]) remove(old);
  put("20270102000000_baseline.sql", `${body}\n${second}`);
  put(
    "baseline.json",
    JSON.stringify({ tag: "20270102000000_baseline", migrations }),
  );
}

const problem = (path: string, what: string, ref: string) =>
  `이미 실린 migration은 고치지 말고 새 migration을 더하라: ${FOLDER}/${path} (${what}) (기준 ${ref})`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "shipped-migrations-"));
  git("init", "-q");
  mkdirSync(join(dir, FOLDER, "meta"), { recursive: true });
  put(first, "stale");
  put(timed, second);
  put(
    "meta/_journal.json",
    JSON.stringify({ entries: [{ idx: 0, when: 100, tag: "0001_a" }] }),
  );
  git("add", ".");
  git("commit", "-q", "-m", "ship");
  // An older tag with other bytes must not be the one compared with.
  git("tag", "v0.9.0");
  put(first, body);
  git("commit", "-qam", "ship again");
  git("tag", "v0.10.0-rc.1");
  git("tag", "v0.10.0");
  git("checkout", "-q", "-b", "before");
  // main moved on past the tag: the baseline, and a file only main has.
  git("checkout", "-q", "-b", "after");
  putBaseline();
  put(later, "CREATE TABLE c (id int);");
  git("add", ".");
  git("commit", "-q", "-m", "main past the tag");
  git("checkout", "-q", "before");
});

function reset() {
  git("reset", "-q", "--hard");
  git("clean", "-qfd");
  git("checkout", "-q", "before");
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("shipped-migrations.ts", () => {
  afterEach(reset);

  test("the newest release is the highest version, not a prerelease", () => {
    expect(newest(["v0.9.0", "v0.10.0", "v0.10.0-rc.1", "x"])).toBe("v0.10.0");
    expect(newest(["v0.6.9", "v0.6.10"])).toBe("v0.6.10");
    expect(newest(["v0.6.10", "v0.6.9"])).toBe("v0.6.10");
    expect(newest([])).toBeUndefined();
  });

  test("one changed character in a comment fails, and restoring it passes", () => {
    put(first, body.replace("one", "two"));
    const red = run();
    expect(red.exitCode).toBe(1);
    expect(red.stderr.toString().trim()).toBe(
      problem(first, "바이트가 다름", "v0.10.0"),
    );
    put(first, body);
    expect(run().exitCode).toBe(0);
  });

  test("a trailing newline and a deleted file fail", () => {
    put(first, `${body}\n`);
    remove(timed);
    expect(changedSince(dir, "v0.10.0")).toEqual([
      problem(first, "바이트가 다름", "v0.10.0"),
      problem(timed, "삭제됨", "v0.10.0"),
    ]);
  });

  describe("the baseline", () => {
    test("may take the place of the files it lists", () => {
      putBaseline();
      expect(run("--base", "before").exitCode).toBe(0);
    });

    test("a file it does not list, or lists with another hash or time, fails", () => {
      const [a, b] = replaced;
      putBaseline([a]);
      expect(changedSince(dir, "v0.10.0")).toEqual([
        problem(timed, "삭제됨", "v0.10.0"),
      ]);
      reset();
      putBaseline([
        { ...a, when: 101 },
        { ...b, when: 200 },
      ]);
      expect(changedSince(dir, "v0.10.0")).toEqual([
        problem(first, "baseline.json의 when이 다름", "v0.10.0"),
        problem(timed, "baseline.json의 when이 다름", "v0.10.0"),
      ]);
      reset();
      putBaseline([{ ...a, hash: sha256("other") }, b]);
      expect(changedSince(dir, "v0.10.0")).toEqual([
        problem(first, "baseline.json의 hash가 다름", "v0.10.0"),
      ]);
    });

    test("a listed file that is still there must keep its bytes", () => {
      putBaseline();
      put(first, "other");
      expect(changedSince(dir, "v0.10.0")).toEqual([
        problem(first, "바이트가 다름", "v0.10.0"),
      ]);
    });

    test("once a base has it, neither it nor its list changes", () => {
      git("checkout", "-q", "after");
      put("20270104000000_d.sql", "CREATE TABLE d (id int);");
      expect(run("--base", "after").exitCode).toBe(0);

      put("20270102000000_baseline.sql", body);
      put("baseline.json", "{}");
      expect(changedSince(dir, "after")).toEqual([
        problem("20270102000000_baseline.sql", "바이트가 다름", "after"),
        problem("baseline.json", "바이트가 다름", "after"),
      ]);
    });

    test("once a base has it, no later file can be put into it", () => {
      git("checkout", "-q", "after");
      remove(later);
      const c = {
        tag: later.replace(".sql", ""),
        when: Date.UTC(2027, 0, 3),
        hash: sha256("CREATE TABLE c (id int);"),
      };
      put(
        "baseline.json",
        JSON.stringify({
          tag: "20270102000000_baseline",
          migrations: [...replaced, c],
        }),
      );
      // The tag has neither, so only the base can tell.
      expect(run().exitCode).toBe(0);
      expect(run("--base", "after").exitCode).toBe(1);
      expect(changedSince(dir, "after")).toEqual([
        problem(later, "삭제됨", "after"),
        problem("baseline.json", "바이트가 다름", "after"),
      ]);
    });
  });

  test("the base can come from the environment, and an empty one is none", () => {
    git("checkout", "-q", "after");
    put(later, "CREATE TABLE c (id bigint);");
    const env = (value: string) =>
      Bun.spawnSync(["bun", script, dir], {
        stderr: "pipe",
        env: { ...process.env, SHIPPED_MIGRATIONS_BASE: value },
      });
    expect(env("after").exitCode).toBe(1);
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
      expect(none.stderr.toString()).toContain("no v* release tag");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
