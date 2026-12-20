import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDiffFile } from "@werft-ai/platform";
import {
  CHECKPOINT_HEAD_REF,
  CHECKPOINT_UPSTREAM_PREFIX,
  CHECKPOINT_WORKTREE_REF,
} from "@werft-ai/runtime-core";
import {
  defaultGitRunner,
  type GitCommandResult,
  type GitCommandRunner,
} from "@werft-ai/system";
import { verifyBundleBytes } from "@werft-ai/testkit/git-bundle";
import { numstatFiles } from "./git-workspace-bundle-verifier.ts";
import {
  createGitWorkspaceBundleVerifier,
  DEFAULT_MAX_GIT_MEMORY_BYTES,
} from "./index.ts";

let tempRoot: string;
// The commit the session cloned, and the one a turn left on top of it.
let parent: string;
let child: string;
let withUpstream: Uint8Array;
let withoutUpstream: Uint8Array;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const handle = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stderr, stdout] = await Promise.all([
    handle.exited,
    new Response(handle.stderr).text(),
    new Response(handle.stdout).text(),
  ]);
  if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
  return stdout;
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "verifier-diff-test-"));
  const repo = await mkdtemp(join(tempRoot, "repo-"));
  await git(repo, "init", "--initial-branch=main", ".");
  await writeFile(join(repo, "keep.txt"), "a\nb\nc\n");
  await writeFile(
    join(repo, "old-name.txt"),
    Array.from({ length: 20 }, (_, at) => `line ${at}\n`).join(""),
  );
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "clone");
  parent = (await git(repo, "rev-parse", "HEAD")).trim();
  await writeFile(join(repo, "keep.txt"), "a\nB\nc\nd\n");
  await git(repo, "mv", "old-name.txt", "new-name.txt");
  await writeFile(join(repo, "logo.bin"), new Uint8Array([0, 1, 2, 0, 255]));
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "turn");
  child = (await git(repo, "rev-parse", "HEAD")).trim();
  const upstream = `${CHECKPOINT_UPSTREAM_PREFIX}heads/main`;
  await git(repo, "update-ref", upstream, parent);
  for (const ref of [CHECKPOINT_HEAD_REF, CHECKPOINT_WORKTREE_REF]) {
    await git(repo, "update-ref", ref, child);
  }
  const bundled = async (name: string, ...refs: string[]) => {
    const path = join(repo, name);
    await git(repo, "bundle", "create", path, ...refs);
    return new Uint8Array(await readFile(path));
  };
  const captured = [
    CHECKPOINT_HEAD_REF,
    CHECKPOINT_WORKTREE_REF,
    "refs/heads/main",
  ];
  withUpstream = await bundled("with.bundle", ...captured, upstream);
  withoutUpstream = await bundled("without.bundle", ...captured);
});

afterAll(async () => {
  await rm(tempRoot, { force: true, recursive: true });
});

const byPath = (files: readonly WorkspaceDiffFile[]) =>
  [...files].sort((a, b) => (a.path < b.path ? -1 : 1));

const CHANGED = {
  additions: 2,
  deletions: 1,
  filesChanged: 3,
  files: [
    {
      additions: null,
      binary: true,
      deletions: null,
      path: "logo.bin",
      previousPath: null,
    },
    {
      additions: 0,
      binary: false,
      deletions: 0,
      path: "new-name.txt",
      previousPath: "old-name.txt",
    },
    {
      additions: 2,
      binary: false,
      deletions: 1,
      path: "keep.txt",
      previousPath: null,
    },
  ],
};

async function verify(
  bytes: Uint8Array,
  diffFrom: { commit: string } | { upstream: true },
  gitRunner?: GitCommandRunner,
) {
  const verifier = createGitWorkspaceBundleVerifier({
    tempRoot,
    ...(gitRunner === undefined ? {} : { gitRunner }),
  });
  return verifier.verify({
    ...(await spooled(bytes)),
    commit: child,
    diffFrom,
    key: "k",
  });
}

async function spooled(bytes: Uint8Array) {
  const directory = await mkdtemp(join(tempRoot, "spool-"));
  const path = join(directory, "workspace.bundle");
  await writeFile(path, bytes);
  return { bytes: bytes.byteLength, path };
}

describe("git workspace bundle verifier: what a commit changed", () => {
  test("against the parent's commit: lines, a binary file marked, a rename as one file", async () => {
    const verdict = await verify(withUpstream, { commit: parent });
    expect(verdict.status).toBe("restorable");
    if (verdict.status !== "restorable") return;
    expect({
      ...verdict.diff,
      files: byPath(verdict.diff?.files ?? []),
    }).toEqual({ ...CHANGED, files: byPath(CHANGED.files) });
  });

  test("the first of a history counts against the commit the branch shares with its upstream", async () => {
    const verdict = await verify(withUpstream, { upstream: true });
    expect(verdict.status).toBe("restorable");
    if (verdict.status !== "restorable") return;
    expect(verdict.diff?.filesChanged).toBe(3);
    expect(byPath(verdict.diff?.files ?? [])).toEqual(byPath(CHANGED.files));
  });

  test("no upstream ref leaves the first of a history uncounted, and restorable", async () => {
    expect(await verify(withoutUpstream, { upstream: true })).toEqual({
      status: "restorable",
      diff: null,
    });
  });

  test("a base the bundles do not hold is not counted, and the bundle stays restorable", async () => {
    const elsewhere = "f".repeat(40);
    expect(await verify(withUpstream, { commit: elsewhere })).toEqual({
      status: "restorable",
      diff: null,
    });
  });

  test.each<[string, Omit<GitCommandResult, "stderr" | "stdout">]>([
    ["times out", { exitCode: -1, timedOut: true }],
    ["fails", { exitCode: 128 }],
  ])(
    "a count that %s is not counted, and the bundle stays restorable",
    async (_, fault) => {
      const gitRunner: GitCommandRunner = (args, options) =>
        args.includes("diff")
          ? Promise.resolve({ stderr: "", stdout: "", ...fault })
          : defaultGitRunner(args, options);
      expect(await verify(withUpstream, { commit: parent }, gitRunner)).toEqual(
        {
          status: "restorable",
          diff: null,
        },
      );
    },
  );

  test("a git that cannot be started for the count is not counted, and the bundle stays restorable", async () => {
    const gitRunner: GitCommandRunner = (args, options) =>
      args.includes("diff")
        ? Promise.reject(new Error("spawn git ENOENT"))
        : defaultGitRunner(args, options);
    expect(await verify(withUpstream, { commit: parent }, gitRunner)).toEqual({
      status: "restorable",
      diff: null,
    });
  });

  test("the merge-base, the totals and the listing share one clock: past it the rest is not run, and the bundle stays restorable", async () => {
    const counted: string[] = [];
    const gitRunner: GitCommandRunner = async (args, options) => {
      const step = ["merge-base", "--shortstat", "--numstat"].find(
        (word) => args.includes(word) || args[0] === word,
      );
      if (step === undefined) return defaultGitRunner(args, options);
      counted.push(step);
      await Bun.sleep(40);
      return defaultGitRunner(args, options);
    };
    const verifier = createGitWorkspaceBundleVerifier({
      diffTimeoutMs: 50,
      gitRunner,
      tempRoot,
    });
    expect(
      await verifier.verify({
        ...(await spooled(withUpstream)),
        commit: child,
        diffFrom: { upstream: true },
        key: "k",
      }),
    ).toEqual({ status: "restorable", diff: null });
    expect(counted).not.toContain("--numstat");
  });

  test("the counting git runs on its own clock, with no diff driver or text conversion", async () => {
    const seen: Array<{ args: string[]; timeoutMs: number | undefined }> = [];
    const gitRunner: GitCommandRunner = (args, options) => {
      seen.push({ args: [...args], timeoutMs: options.timeoutMs });
      return defaultGitRunner(args, options);
    };
    const verifier = createGitWorkspaceBundleVerifier({
      diffTimeoutMs: 1234,
      gitRunner,
      tempRoot,
    });
    await verifier.verify({
      ...(await spooled(withUpstream)),
      commit: child,
      diffFrom: { commit: parent },
      key: "k",
    });
    const counting = seen.filter((call) => call.args[0] === "diff");
    expect(counting).toHaveLength(2);
    for (const call of counting) {
      // What is left of the one clock, which starts at 1234.
      expect(call.timeoutMs).toBeGreaterThan(0);
      expect(call.timeoutMs).toBeLessThanOrEqual(1234);
      expect(call.args).toEqual(
        expect.arrayContaining(["--no-ext-diff", "--no-textconv"]),
      );
    }
  });

  test("without diffFrom nothing is counted", async () => {
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    expect(
      await verifyBundleBytes(verifier, {
        bytes: withUpstream,
        commit: child,
        key: "k",
      }),
    ).toEqual({ status: "restorable" });
  });
});

describe("git workspace bundle verifier: what a turn changed, light chains", () => {
  let repo: string;
  /** The remote's two commits the session branches from, and one newer. */
  let older: string;
  let base: string;
  let newer: string;
  /** The first two captures, one chain: HEAD and the snapshot of each. */
  let first: { head: string; snapshot: string };
  let second: { head: string; snapshot: string };
  let firstLink: Uint8Array;
  let secondLink: Uint8Array;

  const lines = async (...args: string[]) =>
    (await git(repo, ...args)).split("\n").filter(Boolean);
  const one = async (...args: string[]) => (await lines(...args))[0] as string;
  const write = (path: string, text: string) =>
    writeFile(join(repo, path), text);
  const commitAll = async (message: string) => {
    await git(repo, "add", "-A");
    await git(repo, "commit", "--quiet", "-m", message);
    return one("rev-parse", "HEAD");
  };
  /** The commit a capture makes of the workspace as it stands. */
  const snapshotOn = async (on: string) => {
    await git(repo, "add", "-A");
    const tree = await one("write-tree");
    const made = await one("commit-tree", "-p", on, "-m", "snapshot", tree);
    await git(repo, "update-ref", `refs/snapshots/${made}`, made);
    return made;
  };
  const reached = async (...revisions: string[]) =>
    (await lines("rev-list", "--objects", ...revisions)).map((line) =>
      line.slice(0, 40),
    );
  /** What `git diff --shortstat -M` of the original repository says. */
  async function shortstat(from: string, to: string) {
    const totals = await one("diff", "--shortstat", "-M", from, to);
    const count = (word: RegExp) => Number(word.exec(totals)?.[1] ?? "0");
    return {
      additions: count(/(\d+) insertions?\(\+\)/),
      deletions: count(/(\d+) deletions?\(-\)/),
      filesChanged: count(/(\d+) files? changed/),
    };
  }

  /**
   * A light bundle as a capture writes it: the objects the remote base lacks,
   * the base's commit with its folders and attributes, and the old and new
   * side of every file that differs between the base, or the base of the
   * checkpoint before it, and a tip.
   */
  async function lightBundle(input: {
    carried?: readonly string[];
    needs: readonly string[];
    parentNeeds?: readonly string[];
    refs: ReadonlyArray<readonly [string, string]>;
    tips: readonly string[];
  }): Promise<Uint8Array> {
    const carried = input.carried ?? [];
    const objects = new Set(
      await reached(...input.tips, "--not", ...input.needs, ...carried),
    );
    for (const need of input.needs) {
      objects.add(need);
      objects.add(await one("rev-parse", `${need}^{tree}`));
      for (const line of await lines("ls-tree", "-r", "-t", need)) {
        const [entry = "", path = ""] = line.split("\t");
        const [, type = "", oid = ""] = entry.split(" ");
        if (type === "tree" || /(^|\/)\.git(attributes|modules)$/.test(path)) {
          objects.add(oid);
        }
      }
    }
    for (const from of [...input.needs, ...(input.parentNeeds ?? [])]) {
      for (const tip of input.tips) {
        for (const line of await lines(
          "diff-tree",
          "-r",
          "--raw",
          "--no-abbrev",
          from,
          tip,
        )) {
          for (const oid of line.split(" ").slice(2, 4)) {
            if (!/^0+$/.test(oid)) objects.add(oid);
          }
        }
      }
    }
    const handle = Bun.spawn(["git", "pack-objects", "--stdout"], {
      cwd: repo,
      stderr: "pipe",
      stdin: new Blob([`${[...objects].join("\n")}\n`]),
      stdout: "pipe",
    });
    const packed = await new Response(handle.stdout).arrayBuffer();
    if ((await handle.exited) !== 0) throw new Error("git pack-objects failed");
    const header = [
      "# v2 git bundle",
      ...[...input.needs, ...carried].map((oid) => `-${oid}`),
      ...input.refs.map(([name, oid]) => `${oid} ${name}`),
      "",
      "",
    ].join("\n");
    return new Uint8Array(
      Buffer.concat([Buffer.from(header), Buffer.from(packed)]),
    );
  }

  const refsOf = (head: string, snapshot: string) =>
    [
      [CHECKPOINT_HEAD_REF, head],
      [CHECKPOINT_WORKTREE_REF, snapshot],
      ["refs/heads/session", head],
    ] as const;

  async function spool(name: string, bytes: Uint8Array, key = name) {
    const directory = await mkdtemp(join(tempRoot, "light-spool-"));
    const path = join(directory, `${name}.bundle`);
    await writeFile(path, bytes);
    return { bytes: bytes.byteLength, key, path };
  }

  /** The candidate chain, oldest first, counted against `from`. */
  async function count(input: {
    chain: readonly Uint8Array[];
    commit: string;
    from:
      | { commit: string; parent?: readonly Uint8Array[]; needs?: string[] }
      | { upstream: true };
    gitRunner?: GitCommandRunner;
    needs: readonly string[];
  }) {
    const files = await Promise.all(
      input.chain.map((bytes, at) => spool(`link-${at}`, bytes)),
    );
    const tip = files[files.length - 1] as (typeof files)[number];
    const diffFrom =
      "upstream" in input.from
        ? input.from
        : {
            commit: input.from.commit,
            ...(input.from.parent === undefined
              ? {}
              : {
                  bundles: await Promise.all(
                    input.from.parent.map((bytes, at) =>
                      spool(`parent-${at}`, bytes),
                    ),
                  ),
                }),
            ...(input.from.needs === undefined
              ? {}
              : { needs: input.from.needs }),
          };
    const verdict = await createGitWorkspaceBundleVerifier({
      tempRoot,
      ...(input.gitRunner === undefined ? {} : { gitRunner: input.gitRunner }),
    }).verify({
      ...tip,
      ...(files.length > 1 ? { bases: files.slice(0, -1) } : {}),
      commit: input.commit,
      diffFrom,
      needs: input.needs,
    });
    expect(verdict.status).toBe("restorable");
    return verdict.status === "restorable" ? verdict.diff : undefined;
  }

  /**
   * A whole checkpoint of the first two captures, two bundles long: all the
   * history is in them, and the second is thin on the first.
   */
  async function wholeParent(): Promise<[Uint8Array, Uint8Array]> {
    for (const [name, oid] of [
      ["a-head", first.head],
      ["a", first.snapshot],
      ["b-head", second.head],
      ["b", second.snapshot],
    ] as const) {
      await git(repo, "update-ref", `refs/whole/${name}`, oid);
    }
    const bundled = async (name: string, ...revisions: string[]) => {
      const path = join(repo, `${name}.bundle`);
      await git(repo, "bundle", "create", path, ...revisions);
      return new Uint8Array(await readFile(path));
    };
    return [
      await bundled("whole-a", "refs/whole/a-head", "refs/whole/a"),
      await bundled(
        "whole-b",
        "refs/whole/b-head",
        "refs/whole/b",
        "^refs/whole/a",
        "^refs/whole/a-head",
      ),
    ];
  }

  /** A turn on the second capture, as a bundle of a chain of its own. */
  async function turnOnSecond(
    needs: readonly string[] = [base],
  ): Promise<{ bytes: Uint8Array; snapshot: string }> {
    await git(repo, "checkout", "--quiet", "-f", "-B", "session", second.head);
    await write("dir/b.txt", "kept\nanother turn\n");
    const turn = await commitAll("a turn");
    const snapshot = await snapshotOn(turn);
    return {
      bytes: await lightBundle({
        needs,
        refs: refsOf(turn, snapshot),
        tips: [turn, snapshot],
      }),
      snapshot,
    };
  }

  beforeAll(async () => {
    repo = await mkdtemp(join(tempRoot, "light-repo-"));
    await git(repo, "init", "--quiet", "--initial-branch=main", ".");
    await mkdir(join(repo, "dir"));
    await write(".gitattributes", "* text=auto\n");
    await write("a.txt", "one\n");
    await write("dir/b.txt", "kept\n");
    await write("untouched.txt", "only the remote has this\n");
    older = await commitAll("the remote's history");
    await write("dir/c.txt", "three\n");
    base = await commitAll("where the session started");
    // The remote moves on, and the session never saw it.
    await git(repo, "checkout", "--quiet", "-b", "remote");
    await write("dir/c.txt", "three\nremote\n");
    await write("r.txt", "from the remote\n");
    newer = await commitAll("a newer remote commit");
    await git(repo, "checkout", "--quiet", "-b", "session", base);

    await write("a.txt", "one\nlocal\n");
    await write("n.txt", "new\n");
    // More than the room git is given beyond the bytes it is handed.
    await writeFile(join(repo, "big.bin"), randomBytes(1536 * 1024));
    const head = await commitAll("local");
    await write("dir/b.txt", "kept\ndirty\n");
    first = { head, snapshot: await snapshotOn(head) };
    firstLink = await lightBundle({
      needs: [base],
      refs: refsOf(first.head, first.snapshot),
      tips: [first.head, first.snapshot],
    });

    await write("dir/b.txt", "kept\n");
    await write("n.txt", "new\nmore\n");
    const again = await commitAll("local again");
    await write("a.txt", "one\nlocal\ndirty\n");
    second = { head: again, snapshot: await snapshotOn(again) };
    secondLink = await lightBundle({
      carried: [first.head, first.snapshot],
      needs: [base],
      refs: refsOf(second.head, second.snapshot),
      tips: [second.head, second.snapshot],
    });
    await git(repo, "reset", "--quiet", "--hard", second.head);
  });

  test("counts a turn after a whole checkpoint", async () => {
    const whole = await wholeParent();
    await write("dir/b.txt", "kept\nturn\n");
    const turn = await commitAll("a turn");
    await write("n.txt", "new\nmore\nand more\n");
    const snapshot = await snapshotOn(turn);
    const bytes = await lightBundle({
      needs: [base],
      refs: refsOf(turn, snapshot),
      tips: [turn, snapshot],
    });
    expect(
      await count({
        chain: [bytes],
        commit: snapshot,
        from: { commit: second.snapshot, parent: whole },
        needs: [base],
      }),
    ).toMatchObject(await shortstat(second.snapshot, snapshot));
  });

  test("counts a turn whose chain started over", async () => {
    await git(repo, "reset", "--quiet", "--hard", second.head);
    await write("dir/b.txt", "kept\nover\n");
    const turn = await commitAll("a turn");
    await write("a.txt", "one\nlocal\nmore dirt\n");
    const snapshot = await snapshotOn(turn);
    const bytes = await lightBundle({
      needs: [base],
      refs: refsOf(turn, snapshot),
      tips: [turn, snapshot],
    });
    const from = {
      commit: second.snapshot,
      needs: [base],
      parent: [firstLink, secondLink],
    };
    const counted = await count({
      chain: [bytes],
      commit: snapshot,
      from,
      needs: [base],
    });
    expect(counted).toMatchObject(await shortstat(second.snapshot, snapshot));
    expect(counted?.filesChanged).toBeGreaterThan(0);
    // Without the parent's bundles the chain holds nothing of its commit.
    expect(
      await count({
        chain: [bytes],
        commit: snapshot,
        from: { commit: second.snapshot, needs: [base] },
        needs: [base],
      }),
    ).toBeNull();
  });

  test("counts a turn that merged a newer remote commit", async () => {
    await git(repo, "reset", "--quiet", "--hard", second.head);
    await git(repo, "merge", "--quiet", "--no-edit", "remote");
    const merged = await one("rev-parse", "HEAD");
    await write("dir/b.txt", "kept\nafter the merge\n");
    const snapshot = await snapshotOn(merged);
    const link = await lightBundle({
      carried: [first.head, first.snapshot, second.head, second.snapshot],
      needs: [base],
      refs: refsOf(merged, snapshot),
      tips: [merged, snapshot],
    });
    const counted = await count({
      chain: [firstLink, secondLink, link],
      commit: snapshot,
      from: { commit: second.snapshot },
      needs: [base],
    });
    expect(counted).toMatchObject(await shortstat(second.snapshot, snapshot));
    // What the remote changed is among what the turn changed.
    expect(counted?.files.map((file) => file.path)).toContain("r.txt");
  });

  test("counts a turn reset onto a newer remote commit", async () => {
    // The worker found the commit at the remote, so it is what the new chain
    // is based on, and the parent's base is the one it carries both sides of.
    await git(repo, "reset", "--quiet", "--hard", newer);
    await write("a.txt", "one\nafter the reset\n");
    const head = await commitAll("after the reset");
    await write("dir/b.txt", "kept\nand dirty\n");
    const snapshot = await snapshotOn(head);
    const bytes = await lightBundle({
      needs: [newer],
      parentNeeds: [base],
      refs: refsOf(head, snapshot),
      tips: [head, snapshot],
    });
    const counted = await count({
      chain: [bytes],
      commit: snapshot,
      from: {
        commit: second.snapshot,
        needs: [base],
        parent: [firstLink, secondLink],
      },
      needs: [newer],
    });
    expect(counted).toMatchObject(await shortstat(second.snapshot, snapshot));
    // The local commits' files are gone, and the parent's side of them is
    // only in the parent's bundles.
    expect(counted?.files.map((file) => file.path)).toContain("n.txt");
  });

  test.each([
    ["is not a bundle", "bytes"],
    ["cannot be opened by git", "git"],
  ] as const)(
    "a parent chain that %s leaves the turn uncounted, and the bundle restorable",
    async (_, fault) => {
      const { bytes, snapshot } = await turnOnSecond();
      const gitRunner: GitCommandRunner = (args, options) =>
        fault === "git" && args.some((arg) => arg.includes("parent"))
          ? Promise.resolve({ exitCode: 128, stderr: "", stdout: "" })
          : defaultGitRunner(args, options);
      expect(
        await count({
          chain: [bytes],
          commit: snapshot,
          from: {
            commit: second.snapshot,
            needs: [base],
            parent:
              fault === "bytes" ? [new Uint8Array(8)] : [firstLink, secondLink],
          },
          gitRunner,
          needs: [base],
        }),
      ).toBeNull();
    },
  );

  test("the git that opens a parent may write as much as the parent and the chain hold, and room for thin links only when the parent has several", async () => {
    const { bytes, snapshot } = await turnOnSecond();
    const [wholeA, wholeB] = await wholeParent();
    const room = async (
      parent: Uint8Array[],
      commit: string,
      needs?: string[],
    ) => {
      let written = 0;
      await count({
        chain: [bytes],
        commit: snapshot,
        from: { commit, ...(needs === undefined ? {} : { needs }), parent },
        gitRunner: (args, options) => {
          if (args.some((arg) => /verify\/parent|pack-parent/.test(arg))) {
            written = options.limits?.fileSizeBytes ?? 0;
          }
          return defaultGitRunner(args, options);
        },
        needs: [base],
      });
      return written;
    };
    const held = (...chain: Uint8Array[]) =>
      chain.reduce((sum, link) => sum + link.byteLength, bytes.byteLength);
    const light = await room([firstLink, secondLink], second.snapshot, [base]);
    expect(light).toBeGreaterThanOrEqual(held(firstLink, secondLink));
    expect(light).toBeLessThan(DEFAULT_MAX_GIT_MEMORY_BYTES);
    const one = await room([wholeA], first.snapshot);
    expect(one).toBeGreaterThanOrEqual(held(wholeA));
    expect(one).toBeLessThan(DEFAULT_MAX_GIT_MEMORY_BYTES);
    expect(
      await room([wholeA, wholeB], second.snapshot),
    ).toBeGreaterThanOrEqual(DEFAULT_MAX_GIT_MEMORY_BYTES);
  });

  test("counts the first of a history from the one of its needs the commit builds on", async () => {
    // `newer` is a remote commit the branch has nothing of below it.
    const { bytes, snapshot } = await turnOnSecond([base, newer]);
    expect(
      await count({
        chain: [bytes],
        commit: snapshot,
        from: { upstream: true },
        needs: [base, newer],
      }),
    ).toMatchObject(await shortstat(base, snapshot));
  });

  test("does not count the first of a history built on two of its needs, or when git cannot place them", async () => {
    // Two lines meet in one commit, each starting at a need.
    await git(repo, "checkout", "--quiet", "-f", "-B", "other", older);
    await write("untouched.txt", "edited on another line\n");
    await commitAll("the other line");
    await git(repo, "checkout", "--quiet", "-f", "-B", "session", second.head);
    await git(repo, "merge", "--quiet", "--no-edit", "other");
    const merged = await one("rev-parse", "HEAD");
    const snapshot = await snapshotOn(merged);
    const bytes = await lightBundle({
      needs: [base, older],
      refs: refsOf(merged, snapshot),
      tips: [merged, snapshot],
    });
    const first = {
      chain: [bytes],
      commit: snapshot,
      from: { upstream: true } as const,
      needs: [base, older],
    };
    expect(await count(first)).toBeNull();
    // One line alone is counted; git failing to place one of its needs is
    // not, though the other is placed.
    const { bytes: alone, snapshot: lone } = await turnOnSecond([base, newer]);
    const alike = {
      ...first,
      chain: [alone],
      commit: lone,
      needs: [base, newer],
    };
    expect(await count(alike)).not.toBeNull();
    expect(
      await count({
        ...alike,
        gitRunner: (args, options) =>
          args.includes("--is-ancestor") && args.includes(newer)
            ? Promise.resolve({ exitCode: 128, stderr: "", stdout: "" })
            : defaultGitRunner(args, options),
      }),
    ).toBeNull();
  });

  test("counts the first of a history on a branch made from an older commit", async () => {
    await git(repo, "checkout", "--quiet", "-f", "-b", "from-older", older);
    await git(repo, "update-ref", "refs/remotes/origin/main", newer);
    await write("a.txt", "one\nfrom the older commit\n");
    const head = await commitAll("local");
    await write("dir/b.txt", "kept\nand dirty\n");
    const snapshot = await snapshotOn(head);
    const bytes = await lightBundle({
      needs: [older],
      refs: refsOf(head, snapshot),
      tips: [head, snapshot],
    });
    // The remote's tip is not in the bundle, so git cannot find where the
    // branch left it; the commit of `needs` it grew from is where it left.
    const shared = await one(
      "merge-base",
      "refs/remotes/origin/main",
      snapshot,
    );
    expect(shared).toBe(older);
    expect(
      await count({
        chain: [bytes],
        commit: snapshot,
        from: { upstream: true },
        needs: [older],
      }),
    ).toMatchObject(await shortstat(shared, snapshot));
  });
});

describe("numstatFiles", () => {
  const record = "3\t1\tsrc/a.ts\0-\t-\tlogo.png\0";
  const renamed = "0\t0\t\0old.txt\0new.txt\0";

  test("reads plain, binary and renamed records", () => {
    expect(numstatFiles(record + renamed)).toEqual([
      {
        additions: 3,
        binary: false,
        deletions: 1,
        path: "src/a.ts",
        previousPath: null,
      },
      {
        additions: null,
        binary: true,
        deletions: null,
        path: "logo.png",
        previousPath: null,
      },
      {
        additions: 0,
        binary: false,
        deletions: 0,
        path: "new.txt",
        previousPath: "old.txt",
      },
    ]);
  });

  test.each([
    ["inside a path", `${record}1\t2\tsrc/cu`],
    ["between a rename's names", `${record}0\t0\t\0old.txt\0`],
    ["inside a rename's new name", `${record}0\t0\t\0old.txt\0ne`],
    ["right after a rename's counts", `${record}0\t0\t\0`],
  ])("a listing cut %s keeps only the whole records before it", (_, cut) => {
    expect(numstatFiles(cut).map((file) => file.path)).toEqual([
      "src/a.ts",
      "logo.png",
    ]);
  });
});
