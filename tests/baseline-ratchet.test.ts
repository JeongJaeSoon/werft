import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  baseOf,
  growLabel,
  grown,
  lineCount,
  linesGrown,
  renamedFrom,
  verdict,
} from "../.github/scripts/baseline-ratchet.ts";

const script = join(import.meta.dir, "../.github/scripts/baseline-ratchet.ts");

type Tree = Record<string, string | null>;

const lines = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i}\n`).join("");

const caps = (lineCap: Record<string, number>): Tree => ({
  "tests/architecture.baseline.ts": `export const baseline = { lineCap: ${JSON.stringify(lineCap)} };`,
});

/**
 * Runs the ratchet on GitHub's merge of a PR head: `opened` is the main the
 * PR branched from, `main` what main changed after it, and `pr` what the PR
 * changed. A null file is deleted.
 */
function ratchetMerged(opened: Tree, main: Tree, pr: Tree) {
  const repo = mkdtempSync(join(tmpdir(), "ratchet-merged-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: repo },
    );
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const commit = (tree: Tree, message: string) => {
    for (const [file, content] of Object.entries(tree)) {
      if (content === null) git("rm", "-q", file);
      else {
        mkdirSync(dirname(join(repo, file)), { recursive: true });
        writeFileSync(join(repo, file), content);
      }
    }
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q", "-b", "main");
    const start = commit(opened, "opened");
    commit({ ...main, "main.txt": "main moved" }, "main moved");
    git("switch", "-q", "-c", "pr", start);
    const head = commit(pr, "pr");
    git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "pr");
    const result = Bun.spawnSync(["bun", script], {
      cwd: repo,
      env: { ...Bun.env, HEAD_SHA: head, PR_NUMBER: "", GH_REPO: "" },
    });
    return {
      code: result.exitCode,
      out: result.stdout.toString(),
      renames: renamedFrom(repo, "HEAD^1"),
    };
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

describe("baseline ratchet", () => {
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

  test.each([
    ["inside the room", 2000, 1900, 1900, []],
    ["under the room", 2000, 1900, 1899, []],
    ["one line past the room", 2000, 1900, 1901, ["1900 -> 1901"]],
    ["to its cap past the room", 2000, 1900, 2000, ["1900 -> 2000"]],
    ["past a cap under the room", 1600, 1900, 1601, ["1600 -> 1601"]],
    ["with no room", 2000, 0, 1, ["0 -> 1"]],
  ] as const)(
    "holds a capped file new to the base, %s, to min(cap, the lines the capped files freed)",
    (_, cap, room, now, grew) => {
      const file = "apps/x/src/fresh.ts";
      expect(linesGrown({ [file]: cap }, {}, { [file]: now }, room)).toEqual(
        grew.map(
          (line) =>
            `baseline.lineCap.${file}: ${line} (new to the base: the capped files freed ${room} lines)`,
        ),
      );
    },
  );

  test("shares the room between files new to the base by the lines each takes", () => {
    expect(
      linesGrown(
        { "a.ts": 1000, "b.ts": 1000 },
        {},
        { "a.ts": 600, "b.ts": 500 },
        1000,
      ),
    ).toEqual([
      "baseline.lineCap.b.ts: 400 -> 500 (new to the base: the capped files freed 1000 lines)",
    ]);
  });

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
        `export const baseline = { kielToWacheImports: ${JSON.stringify(pairs)}, directFetch: ${JSON.stringify(fetches)}, lineCap: {} };\nexport const dbRootFiles = ["x", "y"];`,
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
      expect(grew.out).not.toContain("dbRootFiles");

      change(["k -> w", "k -> v"], {});
      const moved = ratchet(base);
      expect(moved.code).toBe(1);
      expect(moved.out).toContain(
        "::error::baseline.kielToWacheImports: 1 -> 2.",
      );
      expect(moved.out).toContain("baseline.directFetch: 1 -> 0");

      change([], {});
      expect(ratchet(base)).toMatchObject({ code: 0 });

      // A new API whose handler checks its own request: its id joins the list.
      const old = "apps/control-host/src/api/old-routes.ts";
      mkdirSync(join(repo, old, ".."), { recursive: true });
      const oldRoutes = (...ids: string[]) =>
        writeFileSync(
          join(repo, old),
          `export const OLD_ROUTES = ${JSON.stringify(ids)} as const;`,
        );
      oldRoutes("listA");
      change([], {});
      const before = git("rev-parse", "HEAD");
      oldRoutes("listA", "listB");
      change([], {});
      const added = ratchet(before);
      expect(added.code).toBe(1);
      expect(added.out).toContain("::error::OLD_ROUTES: 1 -> 2.");

      const absent = ratchet("0".repeat(40));
      expect(absent.code).toBe(1);
      expect(absent.out).toContain(
        `::error::${"0".repeat(40)} is not in this clone`,
      );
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

  // The PR deletes long.ts (1900 lines on main, capped at 2000) and caps `file`
  // at 2000, which holds `kept` of long.ts's lines and `added` new ones.
  test.each([
    ["is created with 2000 lines", "fresh.ts", 0, 2000, 2000],
    [
      "is renamed with under half kept, to 2000 lines",
      "moved.ts",
      900,
      1100,
      2000,
    ],
    ["is created with 1900 lines", "fresh.ts", 0, 1900, undefined],
    [
      "is renamed with under half kept, to 1900 lines",
      "moved.ts",
      900,
      1000,
      undefined,
    ],
    ["is created with 1800 lines", "fresh.ts", 0, 1800, undefined],
  ] as const)(
    "holds a new capped file that %s to the 1900 lines the removed entry held, in GitHub's merge of the head",
    (_, file, kept, added, grew) => {
      const result = ratchetMerged(
        { ...caps({ "long.ts": 2000 }), "long.ts": lines("a", 1900) },
        {},
        {
          ...caps({ [file]: 2000 }),
          "long.ts": null,
          [file]: lines("a", kept) + lines("b", added),
        },
      );
      // Under half of the lines are kept, so git does not pair the rename.
      expect(result.renames).toEqual({});
      expect(result.out).toContain("baseline.lineCap: 2000 -> 2000");
      if (grew === undefined) expect(result.code).toBe(0);
      else {
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `::error::baseline.lineCap.${file}: 1900 -> ${grew} (new to the base: the capped files freed 1900 lines). A baseline never grows`,
        );
      }
    },
    30_000,
  );

  // The PR splits long.ts (2000 lines on main, capped at 2000): long.ts keeps
  // 1000 lines under a cap of 1000, and a new b.ts takes `count` under 1000.
  test.each([
    ["900 lines", 900, undefined],
    ["1100 lines", 1100, "1000 -> 1100"],
  ] as const)(
    "holds b.ts split from long.ts with %s to the 1000 lines long.ts freed, in GitHub's merge of the head",
    (_, count, grew) => {
      const result = ratchetMerged(
        { ...caps({ "long.ts": 2000 }), "long.ts": lines("a", 2000) },
        {},
        {
          ...caps({ "b.ts": 1000, "long.ts": 1000 }),
          "long.ts": lines("a", 1000),
          "b.ts": lines("b", count),
        },
      );
      expect(result.out).toContain("baseline.lineCap: 2000 -> 2000");
      if (grew === undefined) expect(result.code).toBe(0);
      else {
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `::error::baseline.lineCap.b.ts: ${grew} (new to the base: the capped files freed 1000 lines). A baseline never grows`,
        );
      }
    },
    30_000,
  );

  // The PR drops long.ts's entry (cap 2000, 1900 lines on main) but keeps
  // 1500 of its lines, and caps a new b.ts at 2000 with `count` lines.
  test.each([
    ["400 lines", 400, undefined],
    ["401 lines", 401, "400 -> 401"],
  ] as const)(
    "lends b.ts with %s only the 400 lines long.ts freed when its entry goes but 1500 lines stay, in GitHub's merge of the head",
    (_, count, grew) => {
      const result = ratchetMerged(
        { ...caps({ "long.ts": 2000 }), "long.ts": lines("a", 1900) },
        {},
        {
          ...caps({ "b.ts": 2000 }),
          "long.ts": lines("a", 1500),
          "b.ts": lines("b", count),
        },
      );
      expect(result.out).toContain("baseline.lineCap: 2000 -> 2000");
      if (grew === undefined) expect(result.code).toBe(0);
      else {
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `::error::baseline.lineCap.b.ts: ${grew} (new to the base: the capped files freed 400 lines). A baseline never grows`,
        );
      }
    },
    30_000,
  );

  test("lends nothing from an entry whose file was renamed to a capped path, in GitHub's merge of the head", () => {
    const result = ratchetMerged(
      { ...caps({ "long.ts": 2000 }), "long.ts": lines("a", 1900) },
      {},
      {
        ...caps({ "fresh.ts": 100, "moved.ts": 1900 }),
        "long.ts": null,
        "moved.ts": lines("a", 1900),
        "fresh.ts": lines("b", 100),
      },
    );
    expect(result.renames).toEqual({ "moved.ts": "long.ts" });
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "::error::baseline.lineCap.fresh.ts: 0 -> 100 (new to the base: the capped files freed 0 lines). A baseline never grows",
    );
  }, 30_000);

  // main cuts long.ts from 2000 lines to 1500 after the PR branched; the PR
  // lowers long.ts's cap to 1500 and caps a new fresh.ts at 500.
  test("counts what a file freed from its lines on main, not on the PR's merge base, in GitHub's merge of the head", () => {
    const result = ratchetMerged(
      { ...caps({ "long.ts": 2000 }), "long.ts": lines("a", 2000) },
      { "long.ts": lines("a", 1500) },
      {
        ...caps({ "fresh.ts": 500, "long.ts": 1500 }),
        "fresh.ts": lines("b", 500),
      },
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "::error::baseline.lineCap.fresh.ts: 0 -> 500 (new to the base: the capped files freed 0 lines). A baseline never grows",
    );
  }, 30_000);

  test("adds up what every entry freed when two capped files are joined into one, in GitHub's merge of the head", () => {
    const result = ratchetMerged(
      {
        ...caps({ "a.ts": 1000, "c.ts": 900 }),
        "a.ts": lines("a", 1000),
        "c.ts": lines("c", 900),
      },
      {},
      {
        ...caps({ "joined.ts": 1900 }),
        "a.ts": null,
        "c.ts": null,
        "joined.ts": lines("j", 1900),
      },
    );
    expect(result.renames).toEqual({});
    expect(result.code).toBe(0);
    expect(result.out).toContain("No baseline grew.");
  }, 30_000);

  // The PR writes a value in a screen and raises the allowlist entry that
  // lets the architecture test pass it; the allowlist's total per file must
  // not rise over main's.
  test.each([
    [
      "rawUiValuesAllowlist",
      "tests/raw-ui-values-allowlist.ts",
      { "raw-length": 2 },
      "raw-length",
    ],
    [
      "webUiAllowlist",
      "tests/web-ui-allowlist.ts",
      { "legacy-class": 2 },
      "legacy-class",
    ],
  ] as const)(
    "holds each file of %s to the total it had on main, in GitHub's merge of the head",
    (name, path, entry, rule) => {
      const list = (entries: Record<string, Record<string, number>>) => ({
        [path]: `export const ${name} = ${JSON.stringify(entries)};\n`,
      });
      const run = (entries: Record<string, Record<string, number>>) =>
        ratchetMerged(
          {
            ...caps({}),
            ...list({ "a.tsx": entry, "c.tsx": entry }),
          },
          {},
          // Something differs from main even when the list does not.
          { ...list(entries), "pr.txt": "pr" },
        );
      const raised = run({ "a.tsx": { [rule]: 3 }, "c.tsx": entry });
      expect(raised.code).toBe(1);
      expect(raised.out).toContain(
        `::error::${name}.a.tsx: 2 -> 3. A baseline never grows`,
      );
      const added = run({
        "a.tsx": entry,
        "b.tsx": { [rule]: 1 },
        "c.tsx": entry,
      });
      expect(added.code).toBe(1);
      expect(added.out).toContain(
        `::error::${name}.b.tsx: 0 -> 1. A baseline never grows`,
      );
      // A fix lowers one entry and drops another; neither is growth.
      const lowered = run({ "a.tsx": { [rule]: 1 } });
      expect(lowered).toMatchObject({ code: 0 });
      expect(lowered.out).toContain("No baseline grew.");
      expect(run({ "a.tsx": entry, "c.tsx": entry }).code).toBe(0);
    },
    30_000,
  );

  // A PR that moves a list file or renames its export while it raises an entry
  // would otherwise leave the ratchet nothing to compare.
  const lists = [
    ["rawUiValuesAllowlist", "tests/raw-ui-values-allowlist.ts"],
    ["webUiAllowlist", "tests/web-ui-allowlist.ts"],
    ["baseline", "tests/architecture.baseline.ts"],
  ] as const;
  const listText = (name: string, exportName: string, count: number) =>
    `export const ${exportName} = ${
      name === "baseline"
        ? "{ lineCap: {} }"
        : JSON.stringify({ "a.tsx": { rule: count } })
    };\n`;

  test.each(lists)(
    "fails when the %s list file is moved, its export renamed, or its file deleted, in GitHub's merge of the head",
    (name, path) => {
      const message = `::error::${path} no longer exports ${name}, a list on the base`;
      const run = (pr: Tree) =>
        ratchetMerged({ ...caps({}), [path]: listText(name, name, 2) }, {}, pr);

      const moved = run({
        [path]: null,
        [path.replace(".ts", "-moved.ts")]: listText(name, name, 3),
      });
      expect(moved.code).toBe(1);
      expect(moved.out).toContain(message);

      const renamed = run({ [path]: listText(name, `${name}Renamed`, 3) });
      expect(renamed.code).toBe(1);
      expect(renamed.out).toContain(message);

      const deleted = run({ [path]: null });
      expect(deleted.code).toBe(1);
      expect(deleted.out).toContain(message);

      // The same list, kept where it was, is judged by its size alone.
      const kept = `${listText(name, name, 2)}// edited\n`;
      expect(run({ [path]: kept }).code).toBe(0);
    },
    60_000,
  );

  test.each(lists.slice(0, 2))(
    "skips the %s list when the base had no file or no export for it, in GitHub's merge of the head",
    (name, path) => {
      const none = ratchetMerged(caps({}), {}, { "pr.txt": "pr" });
      expect(none).toMatchObject({ code: 0 });
      expect(none.out).toContain("No baseline grew.");

      const other = (count: number) => `export const other = ${count};\n`;
      const unexported = ratchetMerged(
        { ...caps({}), [path]: other(1) },
        {},
        { [path]: other(2) },
      );
      expect(unexported).toMatchObject({ code: 0 });
      expect(unexported.out).toContain("No baseline grew.");
      expect(unexported.out).not.toContain(name);
    },
    30_000,
  );
});
