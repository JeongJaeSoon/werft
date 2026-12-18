import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { createGitWorkspaceBundleVerifier } from "./index.ts";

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
