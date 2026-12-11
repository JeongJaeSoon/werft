import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  baseOf,
  growLabel,
  grown,
  lineCount,
  linesGrown,
  sizesOf,
  verdict,
} from "../.github/scripts/baseline-ratchet.ts";

const script = join(import.meta.dir, "../.github/scripts/baseline-ratchet.ts");

describe("baseline ratchet", () => {
  test("sizes a list by its entries and a record of counts by their sum, under dotted names", () => {
    expect(
      sizesOf("baseline", {
        pairs: ["a -> b", "c -> d"],
        counts: { "a.ts": 2, "b.ts": 3 },
        none: {},
      }),
    ).toEqual({
      "baseline.pairs": 2,
      "baseline.counts": 5,
      "baseline.none": 0,
    });
    expect(
      sizesOf("tableTouchBaseline", { writes: ["x"], reads: ["x", "y"] }),
    ).toEqual({
      "tableTouchBaseline.writes": 1,
      "tableTouchBaseline.reads": 2,
    });
  });

  test("names each list that grew, a new list from 0, and not one that shrank or stayed", () => {
    expect(grown({ a: 2, b: 2, c: 1 }, { a: 3, b: 2, c: 0, d: 1 })).toEqual([
      "a: 2 -> 3",
      "d: 0 -> 1",
    ]);
  });

  test.each([
    ["grows past cap and main", 2000, 2000, 2001, ["2000 -> 2001"]],
    ["shrinks under cap and main", 2000, 2000, 1999, []],
    ["grows past main inside its cap", 2000, 1900, 1950, ["1900 -> 1950"]],
    ["grows one line past main", 2000, 1900, 1901, ["1900 -> 1901"]],
    ["grows from main to its cap", 2000, 1900, 2000, ["1900 -> 2000"]],
    ["stays at main under its cap", 2000, 1900, 1900, []],
    ["shrinks under main", 2000, 1900, 1899, []],
    ["is new to main, at its cap", 1600, undefined, 1600, []],
    ["is new to main, past its cap", 1600, undefined, 1601, ["1600 -> 1601"]],
  ] as const)(
    "holds a capped file that %s to min(cap, main lines)",
    (_, cap, main, now, grew) => {
      const file = "apps/x/src/long.ts";
      expect(
        linesGrown(
          { [file]: cap },
          main === undefined ? {} : { [file]: main },
          { [file]: now },
        ),
      ).toEqual(grew.map((line) => `baseline.lineCap.${file}: ${line}`));
    },
  );

  test("leaves a capped file that is gone to the architecture test, and counts lines as wc -l does", () => {
    expect(linesGrown({ "gone.ts": 1600 }, { "gone.ts": 1600 }, {})).toEqual(
      [],
    );
    expect(lineCount("")).toBe(0);
    expect(lineCount("a\nb\n")).toBe(2);
    expect(lineCount("a\nb")).toBe(1);
  });

  test("fails a growth, lets the label pass it with a warning, and passes no growth", () => {
    expect(verdict([], [])).toEqual({ code: 0, lines: ["No baseline grew."] });
    const failed = verdict(["a: 1 -> 2"], ["bug"]);
    expect(failed.code).toBe(1);
    expect(failed.lines).toEqual([
      expect.stringMatching(/^::error::a: 1 -> 2\. A baseline never grows/),
    ]);
    const allowed = verdict(["a: 1 -> 2"], ["bug", growLabel]);
    expect(allowed.code).toBe(0);
    expect(allowed.lines).toEqual([
      `::warning::a: 1 -> 2. Allowed by the ${growLabel} label on this pull request.`,
    ]);
  });

  test("takes a pull request's base from GitHub's merge of its head, and refuses any other checkout", () => {
    const repo = mkdtempSync(join(tmpdir(), "ratchet-merge-"));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: repo },
      );
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    try {
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "opened on");
      const opened = git("rev-parse", "HEAD");
      git("switch", "-q", "-c", "pr");
      writeFileSync(join(repo, "pr.txt"), "pr");
      git("add", ".");
      git("commit", "-q", "-m", "head");
      const head = git("rev-parse", "HEAD");
      git("switch", "-q", "main");
      writeFileSync(join(repo, "main.txt"), "main");
      git("add", ".");
      git("commit", "-q", "-m", "main moved");
      const moved = git("rev-parse", "HEAD");
      git("merge", "-q", "--no-ff", "-m", "merge", "pr");
      // The event's base.sha would still be `opened`.
      expect(baseOf(repo, { HEAD_SHA: head, BASE_SHA: opened })).toBe(moved);
      expect(() => baseOf(repo, { HEAD_SHA: opened })).toThrow(
        `the checkout is not GitHub's merge of ${opened}: HEAD^2 is ${head}`,
      );
      // An octopus with the head second is not GitHub's merge either.
      git("switch", "-q", "-c", "other", opened);
      writeFileSync(join(repo, "other.txt"), "other");
      git("add", ".");
      git("commit", "-q", "-m", "other");
      git("switch", "-q", "-c", "octopus", moved);
      git("merge", "-q", "--no-ff", "-m", "octopus", "pr", "other");
      expect(git("rev-parse", "HEAD^2")).toBe(head);
      expect(() => baseOf(repo, { HEAD_SHA: head })).toThrow(
        `the checkout is not GitHub's merge of ${head}`,
      );
      git("switch", "-q", "pr");
      expect(() => baseOf(repo, { HEAD_SHA: head })).toThrow(
        "HEAD^2 is missing",
      );
      expect(baseOf(repo, { BASE_SHA: opened })).toBe(opened);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("compares the checkout's baseline files with the base commit's", () => {
    const repo = mkdtempSync(join(tmpdir(), "ratchet-repo-"));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: repo },
      );
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const files = (pairs: string[], fetches: Record<string, number>) => {
      writeFileSync(
        join(repo, "tests/architecture.baseline.ts"),
        `export const baseline = { kielToWacheImports: ${JSON.stringify(pairs)}, directFetch: ${JSON.stringify(fetches)}, lineCap: {} };\nexport const pathFixed = ["x", "y"];`,
      );
    };
    const ratchet = (base: string) => {
      const result = Bun.spawnSync(["bun", script], {
        cwd: repo,
        env: { ...Bun.env, BASE_SHA: base, PR_NUMBER: "", GH_REPO: "" },
      });
      return { code: result.exitCode, out: result.stdout.toString() };
    };
    try {
      mkdirSync(join(repo, "tests"));
      git("init", "-q");
      files(["k -> w"], { "a.ts": 1 });
      git("add", ".");
      git("commit", "-q", "-m", "base");
      const base = git("rev-parse", "HEAD");
      // Each change is committed, so HEAD's files differ from the base's.
      const change = (pairs: string[], fetches: Record<string, number>) => {
        files(pairs, fetches);
        git("add", ".");
        git("commit", "-q", "--allow-empty", "-m", "change");
      };

      change(["k -> w"], { "a.ts": 1 });
      expect(ratchet(base)).toMatchObject({ code: 0 });

      change(["k -> w"], { "a.ts": 2 });
      const grew = ratchet(base);
      expect(grew.code).toBe(1);
      expect(grew.out).toContain(
        "::error::baseline.directFetch: 1 -> 2. A baseline never grows",
      );
      expect(grew.out).not.toContain("pathFixed");

      change(["k -> w", "k -> v"], {});
      const moved = ratchet(base);
      expect(moved.code).toBe(1);
      expect(moved.out).toContain(
        "::error::baseline.kielToWacheImports: 1 -> 2.",
      );
      expect(moved.out).toContain("baseline.directFetch: 1 -> 0");

      change([], {});
      expect(ratchet(base)).toMatchObject({ code: 0 });

      const absent = ratchet("0".repeat(40));
      expect(absent.code).toBe(1);
      expect(absent.out).toContain(
        `::error::${"0".repeat(40)} is not in this clone`,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);

  test("holds a capped file to the base's line count when its cap sits above it", () => {
    const repo = mkdtempSync(join(tmpdir(), "ratchet-lines-"));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: repo },
      );
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const long = (lines: number) => {
      writeFileSync(join(repo, "long.ts"), "x\n".repeat(lines));
      git("add", ".");
      git("commit", "-q", "--allow-empty", "-m", `${lines} lines`);
    };
    const ratchet = (base: string) => {
      const result = Bun.spawnSync(["bun", script], {
        cwd: repo,
        env: { ...Bun.env, BASE_SHA: base, PR_NUMBER: "", GH_REPO: "" },
      });
      return { code: result.exitCode, out: result.stdout.toString() };
    };
    try {
      mkdirSync(join(repo, "tests"));
      git("init", "-q");
      writeFileSync(
        join(repo, "tests/architecture.baseline.ts"),
        `export const baseline = { lineCap: { "long.ts": 2000 } };`,
      );
      long(1900);
      const base = git("rev-parse", "HEAD");

      long(1899);
      expect(ratchet(base)).toMatchObject({ code: 0 });
      long(1900);
      expect(ratchet(base)).toMatchObject({ code: 0 });
      long(1950);
      const grew = ratchet(base);
      expect(grew.code).toBe(1);
      expect(grew.out).toContain(
        "::error::baseline.lineCap.long.ts: 1900 -> 1950. A baseline never grows",
      );
      expect(grew.out).toContain("baseline.lineCap: 2000 -> 2000");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);

  test("holds a renamed capped file to its old path's lines on the base, in GitHub's merge of the head", () => {
    const repo = mkdtempSync(join(tmpdir(), "ratchet-rename-"));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: repo },
      );
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const capped = (file: string) =>
      writeFileSync(
        join(repo, "tests/architecture.baseline.ts"),
        `export const baseline = { lineCap: { "${file}": 2000 } };`,
      );
    let opened = "";
    // The PR renames long.ts to moved.ts with `lines` lines, then GitHub
    // merges its head onto a main that moved on.
    const merged = (name: string, lines: number) => {
      git("switch", "-q", "-c", name, opened);
      git("mv", "long.ts", "moved.ts");
      writeFileSync(join(repo, "moved.ts"), "x\n".repeat(lines));
      capped("moved.ts");
      git("add", ".");
      git("commit", "-q", "-m", name);
      const head = git("rev-parse", "HEAD");
      git("switch", "-q", "-c", `${name}-merge`, "main");
      git("merge", "-q", "--no-ff", "-m", "merge", name);
      return head;
    };
    const ratchet = (head: string) => {
      const result = Bun.spawnSync(["bun", script], {
        cwd: repo,
        env: { ...Bun.env, HEAD_SHA: head, PR_NUMBER: "", GH_REPO: "" },
      });
      return { code: result.exitCode, out: result.stdout.toString() };
    };
    try {
      mkdirSync(join(repo, "tests"));
      git("init", "-q", "-b", "main");
      capped("long.ts");
      writeFileSync(join(repo, "long.ts"), "x\n".repeat(1900));
      git("add", ".");
      git("commit", "-q", "-m", "long");
      opened = git("rev-parse", "HEAD");
      writeFileSync(join(repo, "main.txt"), "main moved");
      git("add", ".");
      git("commit", "-q", "-m", "main moved");

      const grew = ratchet(merged("grow", 1990));
      expect(grew.code).toBe(1);
      expect(grew.out).toContain(
        "::error::baseline.lineCap.moved.ts: 1900 -> 1990. A baseline never grows",
      );

      expect(ratchet(merged("same", 1900))).toMatchObject({ code: 0 });
      expect(ratchet(merged("shrink", 1800))).toMatchObject({ code: 0 });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);
});
