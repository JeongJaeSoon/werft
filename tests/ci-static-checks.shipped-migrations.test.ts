import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedSinceTag,
  FOLDER,
  newest,
} from "../.github/scripts/shipped-migrations.ts";

const script = join(
  import.meta.dir,
  "../.github/scripts/shipped-migrations.ts",
);
const first = "0001_a.sql";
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

function run() {
  return Bun.spawnSync(["bun", script, dir], { stderr: "pipe" });
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "shipped-migrations-"));
  git("init", "-q");
  mkdirSync(join(dir, FOLDER), { recursive: true });
  put(first, body);
  git("add", ".");
  git("commit", "-q", "-m", "ship");
  git("tag", "v0.9.0");
  // An older tag with other bytes must not be the one compared with.
  put(first, "stale");
  git("commit", "-qam", "stale");
  git("tag", "v0.10.0");
  put(first, body);
  git("commit", "-qam", "same again");
  git("tag", "v0.10.0-rc.1");
  git("tag", "-d", "v0.10.0");
  git("tag", "v0.10.0", "HEAD");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("shipped-migrations.ts", () => {
  test("the newest release is the highest version, not a prerelease", () => {
    expect(newest(["v0.9.0", "v0.10.0", "v0.10.0-rc.1", "x"])).toBe("v0.10.0");
    expect(newest([])).toBeUndefined();
  });

  test("passes while the shipped bytes are the same, and for a new file", () => {
    put("0002_new.sql", "CREATE TABLE b (id int);");
    expect(run().exitCode).toBe(0);
    expect(changedSinceTag(dir, "v0.10.0")).toEqual([]);
  });

  test("one changed character in a comment fails, and restoring it passes", () => {
    put(first, body.replace("one", "two"));
    const red = run();
    expect(red.exitCode).toBe(1);
    expect(red.stderr.toString()).toContain(
      `${FOLDER}/${first}: differs from v0.10.0`,
    );
    put(first, body);
    expect(run().exitCode).toBe(0);
  });

  test("a trailing newline fails", () => {
    put(first, `${body}\n`);
    expect(changedSinceTag(dir, "v0.10.0")).toEqual([
      `${FOLDER}/${first}: differs from v0.10.0`,
    ]);
    put(first, body);
  });

  test("a deleted shipped file fails", () => {
    rmSync(join(dir, FOLDER, first));
    expect(changedSinceTag(dir, "v0.10.0")).toEqual([
      `${FOLDER}/${first}: deleted since v0.10.0`,
    ]);
    put(first, body);
  });
});
