import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FETCH_CHECK_GIT_CONFIG,
  gitConfigArgs,
  gitConfigEnv,
  UNTRUSTED_GIT_CONFIG,
  UNTRUSTED_GIT_ENV,
} from "./git-process.ts";

let scratch: string;
let repo: string;
// What a planted user and system config would make git use, were it read.
let host: Record<string, string>;

function git(args: string[], extra: Record<string, string> = {}) {
  const run = Bun.spawnSync(["git", ...args], {
    cwd: repo,
    env: { ...host, ...extra },
    stderr: "pipe",
    stdout: "pipe",
  });
  return { code: run.exitCode, out: run.stdout.toString().trim() };
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "git-untrusted-"));
  repo = join(scratch, "repo");
  const system = join(scratch, "system-gitconfig");
  await writeFile(join(scratch, ".gitconfig"), "[user]\n\tname = planted\n");
  await writeFile(system, "[user]\n\temail = planted@example.test\n");
  host = {
    GIT_CONFIG_SYSTEM: system,
    HOME: scratch,
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    XDG_CONFIG_HOME: join(scratch, "xdg"),
  };
  expect(Bun.spawnSync(["git", "init", "--quiet", repo]).exitCode).toBe(0);
  // What an engine could write into the repository's own config.
  for (const [key, value] of [
    ["core.hooksPath", join(scratch, "hooks")],
    ["core.fsmonitor", "true"],
    ["submodule.recurse", "true"],
    ["gc.auto", "1"],
    ["maintenance.auto", "true"],
    ["fetch.fsckObjects", "false"],
    ["transfer.fsckObjects", "false"],
  ]) {
    expect(git(["config", key as string, value as string]).code).toBe(0);
  }
});

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true });
});

describe("the untrusted git settings", () => {
  test("outrank every value the repository's own config sets, through GIT_CONFIG_COUNT", () => {
    const extra = {
      ...UNTRUSTED_GIT_ENV,
      ...gitConfigEnv(UNTRUSTED_GIT_CONFIG),
    };
    expect(
      UNTRUSTED_GIT_CONFIG.map(
        ([key]) => git(["config", "--get", key], extra).out,
      ),
    ).toEqual(["/dev/null", "false", "false", "0", "false"]);
  });

  test("outrank them as -c arguments too, the fetch checks included", () => {
    const config = [...UNTRUSTED_GIT_CONFIG, ...FETCH_CHECK_GIT_CONFIG];
    expect(
      config.map(
        ([key]) =>
          git([...gitConfigArgs(config), "config", "--get", key], {
            ...UNTRUSTED_GIT_ENV,
          }).out,
      ),
    ).toEqual(["/dev/null", "false", "false", "0", "false", "true", "true"]);
  });

  test("leave the planted user and system config unread", () => {
    expect(git(["config", "--get", "user.name"]).out).toBe("planted");
    expect(git(["config", "--get", "user.email"]).out).toBe(
      "planted@example.test",
    );
    expect(
      git(["config", "--get", "user.name"], { ...UNTRUSTED_GIT_ENV }).code,
    ).toBe(1);
    expect(
      git(["config", "--get", "user.email"], { ...UNTRUSTED_GIT_ENV }).code,
    ).toBe(1);
  });
});
