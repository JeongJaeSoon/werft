import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Protocol } from "../scripts/lib/worker-protocol-compat.ts";
import {
  BASELINE_FILE,
  checkBaseline,
} from "../scripts/worker-protocol-baseline.ts";

describe("worker-protocol-baseline.ts --check", () => {
  const released: Protocol = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
  const stale: Protocol = { ...released, release: "v0.0.0" };
  const repos: string[] = [];
  afterAll(() => {
    for (const repo of repos) rmSync(repo, { force: true, recursive: true });
  });

  /** A repository whose last commit changes `path`. */
  function changing(path: string): string {
    const repo = mkdtempSync(join(tmpdir(), "baseline-check-"));
    repos.push(repo);
    const git = (...args: string[]) =>
      expect(
        spawnSync(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
          { cwd: repo },
        ).status,
      ).toBe(0);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "base");
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), "changed\n");
    git("add", "-A");
    git("commit", "-q", "-m", "change");
    return repo;
  }

  const check = (committed: Protocol, since?: string, path = "README.md") =>
    checkBaseline(committed, released, "v1.2.3", since, changing(path));

  test("a stale baseline fails on main, where there is no base", () => {
    expect(check(stale)).toBe(1);
  });

  test.each([
    "packages/contracts/src/worker-protocol/index.ts",
    "packages/contracts/package.json",
    "tests/fixtures/worker-protocol-baseline.json",
  ])("a stale baseline fails a pull request that changes %s", (path) => {
    expect(check(stale, "HEAD^1", path)).toBe(1);
  });

  test.each(["README.md", "packages/contracts/src/index.test.ts"])(
    "a stale baseline only notes itself on a pull request that changes %s",
    (path) => {
      expect(check(stale, "HEAD^1", path)).toBe(0);
    },
  );

  test("a stale baseline fails when the changes cannot be listed", () => {
    expect(check(stale, "no-such-revision")).toBe(1);
  });

  test("a current baseline passes on main and on any pull request", () => {
    expect(check(released)).toBe(0);
    expect(check(released, "HEAD^1", "packages/contracts/package.json")).toBe(
      0,
    );
  });

  test("the workflow names a base on a pull request and none on main", () => {
    const workflow = readFileSync(
      join(import.meta.dir, "../.github/workflows/worker-baseline.yml"),
      "utf8",
    );
    expect(workflow).toContain("fetch-depth: 2");
    expect(workflow).toContain(
      "SINCE: ${{ github.event_name == 'pull_request' && 'HEAD^1' || '' }}",
    );
    expect(workflow).toContain('--check ${SINCE:+--changed-since "$SINCE"}');
  });
});
