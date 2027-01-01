import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGitBundleHeader } from "@werft-ai/runtime-core";
import { createGitWorkspaceBundleVerifier } from "@werft-ai/storage";
import { isolatedGit } from "@werft-ai/testkit/git";
import { createGitBundle } from "@werft-ai/testkit/git-bundle";

import {
  CheckpointBundleRefused,
  restoreCheckpointTree,
  stageCheckpointBundle,
  stagedInstructions,
} from "./checkpoint-restore.ts";
import { onGitShortage } from "./git-shortage.ts";
import { placeInstructionFiles } from "./instruction-files.ts";
import { GitResourceLimitError, GitWorkspace } from "./workspace.ts";
import {
  type BundleBase,
  CHECKPOINT_WORKTREE_REF,
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type InstructionsPin,
  type WorkspaceCapture,
} from "./workspace-capture.ts";

let scratch: string;
let root: string;
const git = isolatedGit(() => scratch);

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "94s-246-restore-"));
  root = join(scratch, "workspace");
  await mkdir(root);
  await git(root, "init", "--quiet", "--initial-branch=main");
});

afterEach(async () => {
  await rm(scratch, { force: true, recursive: true });
});

async function commitFiles(files: Record<string, string>): Promise<string> {
  for (const [path, body] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), body);
  }
  await git(root, "add", "--all");
  await git(root, "commit", "--quiet", "-m", "commit");
  return (await git(root, "rev-parse", "HEAD")).trim();
}

async function captured(
  from = root,
  instructions?: InstructionsPin,
  base?: BundleBase,
): Promise<WorkspaceCapture> {
  const result = await captureWorkspace({
    root: from,
    bundlePath: join(scratch, `capture-${crypto.randomUUID()}.bundle`),
    signal: new AbortController().signal,
    keepBranches: true,
    ...(instructions === undefined ? {} : { instructions }),
    ...(base === undefined ? {} : { base }),
  });
  if (result.status !== "captured") throw new Error(result.reason);
  return result.capture;
}

async function stage(capture: WorkspaceCapture, name = "staged.git") {
  return stageCheckpointBundle({
    bundle: capture.bundle.path,
    gitCommit: capture.gitCommit,
    repository: join(scratch, name),
    signal: new AbortController().signal,
  });
}

/** A second root, holding what a previous execution left behind. */
async function staleRoot(): Promise<string> {
  const target = join(scratch, "restored");
  await mkdir(join(target, ".git", "hooks"), { recursive: true });
  await writeFile(join(target, ".git", "hooks", "post-checkout"), "exit 1\n");
  await writeFile(join(target, "written-after-the-checkpoint.txt"), "stale\n");
  return target;
}

async function restore(
  capture: WorkspaceCapture,
  signal = new AbortController().signal,
): Promise<string> {
  const target = await staleRoot();
  await restoreCheckpointTree({
    origin: "https://git.example.test/acme/app.git",
    root: target,
    signal,
    staged: await stage(capture),
  });
  return target;
}

describe("restoring a captured checkout", () => {
  test("puts back the branch, HEAD, and the uncommitted edits as uncommitted", async () => {
    const head = await commitFiles({
      ".gitignore": "build/\n",
      "a.txt": "a\n",
      "gone.txt": "gone\n",
      "run.sh": "#!/bin/sh\n",
    });
    await writeFile(join(root, "a.txt"), "edited\n");
    await rm(join(root, "gone.txt"));
    await chmod(join(root, "run.sh"), 0o755);
    await mkdir(join(root, "build"));
    // Ignored, but staged anyway: only the index says it belongs.
    await writeFile(join(root, "build", "forced.txt"), "forced\n");
    await git(root, "add", "--force", "build/forced.txt");
    const first = await captured();

    const restored = await restore(first);

    expect((await git(restored, "symbolic-ref", "HEAD")).trim()).toBe(
      "refs/heads/main",
    );
    expect((await git(restored, "rev-parse", "HEAD")).trim()).toBe(head);
    expect(await readFile(join(restored, "a.txt"), "utf8")).toBe("edited\n");
    expect(existsSync(join(restored, "gone.txt"))).toBe(false);
    expect((await stat(join(restored, "run.sh"))).mode & 0o111).not.toBe(0);
    expect(await readFile(join(restored, "build", "forced.txt"), "utf8")).toBe(
      "forced\n",
    );
    // Nothing the previous execution left survives, its hooks included.
    expect(existsSync(join(restored, "written-after-the-checkpoint.txt"))).toBe(
      false,
    );
    expect(existsSync(join(restored, ".git", "hooks", "post-checkout"))).toBe(
      false,
    );
    expect((await git(restored, "diff", "HEAD", "--name-status")).trim()).toBe(
      (await git(root, "diff", "HEAD", "--name-status")).trim(),
    );
    expect(await git(restored, "diff", "--cached", "--name-only")).toBe("");
    expect((await git(restored, "remote", "get-url", "origin")).trim()).toBe(
      "https://git.example.test/acme/app.git",
    );
    expect(await git(restored, "for-each-ref", "refs/restore/")).toBe("");
    // The next capture pins the same tree, the ignored staged file with it.
    const second = await stage(await captured(restored), "second.git");
    expect(
      (
        await git(
          join(scratch, "second.git"),
          "rev-parse",
          `${second.worktree}^{tree}`,
        )
      ).trim(),
    ).toBe(
      (
        await git(
          join(scratch, "staged.git"),
          "rev-parse",
          `${first.gitCommit}^{tree}`,
        )
      ).trim(),
    );
  });

  test("puts back the branch's upstream on origin, at the commit it tracked", async () => {
    const tracked = await commitFiles({ "a.txt": "a\n" });
    await git(root, "remote", "add", "origin", "https://git.example.test/a");
    await git(root, "update-ref", "refs/remotes/origin/main", tracked);
    await git(
      root,
      "switch",
      "--quiet",
      "-c",
      "work",
      "--track",
      "origin/main",
    );
    await commitFiles({ "a.txt": "a, then b\n" });
    const capture = await captured();

    const restored = await restore(capture);

    expect((await git(restored, "status", "-sb")).split("\n")[0]).toBe(
      "## work...origin/main [ahead 1]",
    );
    expect((await git(restored, "rev-parse", "@{u}")).trim()).toBe(tracked);
    expect(
      await createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
        bytes: capture.bundle.bytes,
        commit: capture.gitCommit,
        key: "k",
        path: capture.bundle.path,
      }),
    ).toEqual({ status: "restorable" });
  });

  test("puts back the other local branches at their own commits, and the verifier checks the manifest's names", async () => {
    const base = await commitFiles({ "a.txt": "a\n" });
    await git(root, "checkout", "--quiet", "-b", "guard-docs");
    const guard = await commitFiles({ "guard.md": "guard\n" });
    await git(root, "checkout", "--quiet", "-b", "skills-sample", base);
    const skills = await commitFiles({ "skills.md": "skills\n" });
    const capture = await captured();

    const restored = await restore(capture);

    expect((await git(restored, "rev-parse", "guard-docs")).trim()).toBe(guard);
    expect((await git(restored, "rev-parse", "main")).trim()).toBe(base);
    expect((await git(restored, "rev-parse", "skills-sample")).trim()).toBe(
      skills,
    );
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot: scratch });
    const input = {
      bytes: capture.bundle.bytes,
      commit: capture.gitCommit,
      key: "k",
      path: capture.bundle.path,
    };
    expect(
      await verifier.verify({ ...input, sources: capture.sources }),
    ).toEqual({ status: "restorable" });
    const wrong = await verifier.verify({
      ...input,
      sources: [{ name: "guard-docs", commit: skills }],
    });
    expect(wrong).toMatchObject({ status: "unusable" });
    expect(
      await verifier.verify({
        ...input,
        sources: [{ name: "not-a-branch", commit: guard }],
      }),
    ).toMatchObject({ status: "unusable" });
  });

  test.each(["refs/remotes/origin/cache", "refs/cache/origin"])(
    "reads the upstream where origin's fetch refspec puts it (%s), not a stale default ref",
    async (destination) => {
      const stale = await commitFiles({ "a.txt": "a\n" });
      const tracked = await commitFiles({ "a.txt": "a, then b\n" });
      await git(root, "remote", "add", "origin", "https://git.example.test/a");
      await git(
        root,
        "config",
        "remote.origin.fetch",
        `+refs/heads/*:${destination}/*`,
      );
      await git(root, "update-ref", "refs/remotes/origin/main", stale);
      await git(root, "update-ref", `${destination}/main`, tracked);
      await git(root, "config", "branch.main.remote", "origin");
      await git(root, "config", "branch.main.merge", "refs/heads/main");

      const restored = await restore(await captured());

      expect((await git(restored, "rev-parse", "@{u}")).trim()).toBe(tracked);
    },
  );

  test("takes the upstream's name and commit from the same merge entry when the branch lists two", async () => {
    const main = await commitFiles({ "a.txt": "a\n" });
    const release = await commitFiles({ "a.txt": "a, then b\n" });
    await git(root, "remote", "add", "origin", "https://git.example.test/a");
    await git(root, "update-ref", "refs/remotes/origin/main", main);
    await git(root, "update-ref", "refs/remotes/origin/release", release);
    await git(root, "config", "branch.main.remote", "origin");
    await git(root, "config", "--add", "branch.main.merge", "refs/heads/main");
    await git(
      root,
      "config",
      "--add",
      "branch.main.merge",
      "refs/heads/release",
    );

    const restored = await restore(await captured());

    expect(
      (await git(restored, "rev-parse", "--symbolic-full-name", "@{u}")).trim(),
    ).toBe("refs/remotes/origin/main");
    expect((await git(restored, "rev-parse", "@{u}")).trim()).toBe(main);
  });

  test("leaves an upstream that is not on origin behind, and still restores", async () => {
    const head = await commitFiles({ "a.txt": "a\n" });
    await git(root, "remote", "add", "fork", "https://git.example.test/b");
    await git(root, "update-ref", "refs/remotes/fork/main", head);
    await git(root, "branch", "--quiet", "--set-upstream-to=fork/main");

    const restored = await restore(await captured());

    expect((await git(restored, "rev-parse", "HEAD")).trim()).toBe(head);
    await expect(git(restored, "rev-parse", "@{u}")).rejects.toThrow();
    expect(await git(restored, "for-each-ref", "refs/remotes/")).toBe("");
  });

  test("leaves a HEAD that was detached detached", async () => {
    const head = await commitFiles({ "a.txt": "a\n" });
    await git(root, "checkout", "--quiet", "--detach");

    const restored = await restore(await captured());

    expect((await git(restored, "rev-parse", "HEAD")).trim()).toBe(head);
    await expect(
      git(restored, "symbolic-ref", "--quiet", "HEAD"),
    ).rejects.toThrow();
  });

  test("keeps only what the instructions commit reaches, which a capture still bundles once the engine pruned its own copy", async () => {
    const pinned = await commitFiles({ "CLAUDE.md": "rules\n" });
    const noise = () =>
      crypto.getRandomValues(new Uint8Array(256 * 1024)).join();
    await commitFiles({ "later.txt": noise() });
    await writeFile(join(root, "uncommitted.txt"), noise());
    await git(root, "add", "--intent-to-add", "uncommitted.txt");
    const capture = await captured(root, { commit: pinned });
    const later = (await git(root, "rev-parse", "HEAD:later.txt")).trim();
    const target = await staleRoot();
    const keep = join(target, ".werft-restore-test");
    await mkdir(keep);
    const signal = new AbortController().signal;

    const { staged } = await restoreCheckpointTree({
      keep,
      origin: "https://git.example.test/acme/app.git",
      root: target,
      signal,
      staged: await stageCheckpointBundle({
        bundle: capture.bundle.path,
        gitCommit: capture.gitCommit,
        repository: join(keep, "checkpoint.git"),
        signal,
      }),
    });

    const repository = join(
      target,
      ".git",
      "werft-checkpoint",
      "checkpoint.git",
    );
    expect(staged.repository).toBe(repository);
    await expect(
      git(repository, "cat-file", "-e", `${pinned}:CLAUDE.md`),
    ).resolves.toBe("");
    await expect(git(repository, "cat-file", "-e", later)).rejects.toThrow();
    const counted = await git(repository, "count-objects", "-v");
    const kib = (field: string) =>
      Number(new RegExp(`^${field}: (\\d+)$`, "m").exec(counted)?.[1]);
    expect((kib("size") + kib("size-pack")) * 1024).toBeLessThan(
      capture.bundle.bytes / 4,
    );
    expect(await git(target, "for-each-ref")).not.toContain("refs/restore/");

    // The engine rewrites history and prunes the commit it started from.
    await git(target, "checkout", "--quiet", "--orphan", "rewritten");
    await git(target, "commit", "--quiet", "-m", "rewritten");
    await git(target, "branch", "--quiet", "-D", "main");
    await git(target, "reflog", "expire", "--expire=now", "--all");
    await git(target, "gc", "--quiet", "--prune=now");
    await expect(git(target, "cat-file", "-e", pinned)).rejects.toThrow();
    const next = await captured(target, {
      commit: pinned,
      objects: join(staged.repository, "objects"),
    });
    const again = await stageCheckpointBundle({
      bundle: next.bundle.path,
      gitCommit: next.gitCommit,
      repository: join(scratch, "again.git"),
      signal,
    });
    expect(
      await stagedInstructions(again, ["AGENTS.md", "CLAUDE.md"], signal),
    ).toEqual({
      kind: "text",
      text: "rules\n",
    });
  }, 30_000);

  test("clears a root holding more names than one pass reads", async () => {
    await commitFiles({ "a.txt": "a\n" });
    const capture = await captured();
    const target = await staleRoot();
    for (let index = 0; index < 1_100; index += 1) {
      await writeFile(join(target, `stale-${index}`), "");
    }

    await restoreCheckpointTree({
      origin: "https://git.example.test/acme/app.git",
      root: target,
      signal: new AbortController().signal,
      staged: await stage(capture),
    });

    expect((await readdir(target)).sort()).toEqual([".git", "a.txt"]);
  });

  test("refuses a root that is a link, before removing anything behind it", async () => {
    await commitFiles({ "a.txt": "a\n" });
    const capture = await captured();
    const outside = await staleRoot();
    const link = join(scratch, "linked-root");
    await symlink(outside, link);

    await expect(
      restoreCheckpointTree({
        origin: "https://git.example.test/acme/app.git",
        root: link,
        signal: new AbortController().signal,
        staged: await stage(capture),
      }),
    ).rejects.toThrow("is not a directory");
    expect(
      await readFile(join(outside, "written-after-the-checkpoint.txt"), "utf8"),
    ).toBe("stale\n");
  });

  test("touches nothing once stopped before the first removal", async () => {
    await commitFiles({ "a.txt": "a\n" });
    const capture = await captured();
    const target = await staleRoot();
    const stopped = new AbortController();
    stopped.abort(new Error("stopped"));

    await expect(
      restoreCheckpointTree({
        origin: "https://git.example.test/acme/app.git",
        root: target,
        signal: stopped.signal,
        staged: await stage(capture),
      }),
    ).rejects.toThrow("stopped");
    expect(
      await readFile(join(target, "written-after-the-checkpoint.txt"), "utf8"),
    ).toBe("stale\n");
  });

  test("fails, rather than taking the worker down, when git runs out of its limits", async () => {
    await commitFiles({ "a.txt": "a\n" });
    const staged = await stage(await captured());
    const target = await staleRoot();
    // The real git, except that `read-tree` dies the way RLIMIT_FSIZE kills
    // it when a file it writes grows past the limit.
    const real = Bun.which("git");
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh\nfor arg; do [ "$arg" = read-tree ] && kill -s XFSZ $$; done\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ""}`;
    try {
      await expect(
        restoreCheckpointTree({
          origin: "https://git.example.test/acme/app.git",
          root: target,
          signal: new AbortController().signal,
          staged,
        }),
      ).rejects.toThrow(new GitResourceLimitError("SIGXFSZ"));
    } finally {
      process.env.PATH = path;
    }
  }, 30_000);

  test.each([
    { times: 2, ends: "is restored", again: [true, true] },
    { times: 9, ends: "fails after three runs", again: [true, true, false] },
  ])(
    "a reset that gets no thread $times times $ends",
    async (scene) => {
      await commitFiles({ "a.txt": "a\n" });
      await writeFile(join(root, "a.txt"), "edited\n");
      const capture = await captured();
      const said =
        "fatal: unable to create threaded lstat: Resource temporarily unavailable";
      const runs = join(scratch, "runs");
      const bin = join(scratch, "bin");
      await mkdir(bin);
      await writeFile(
        join(bin, "git"),
        `#!/bin/sh
if [ "$1" = reset ]; then
  echo run >> ${runs}
  [ $(wc -l < ${runs}) -le ${scene.times} ] && { echo "${said}" >&2; exit 128; }
fi
exec ${Bun.which("git")} "$@"
`,
        { mode: 0o755 },
      );
      const told: Record<string, unknown>[] = [];
      onGitShortage((fields) => told.push(fields));
      const path = process.env.PATH;
      process.env.PATH = `${bin}:${path ?? ""}`;
      try {
        const restored = restore(capture);
        if (scene.again.includes(false)) {
          await expect(restored).rejects.toThrow(
            `git reset failed (exit 128): ${said}`,
          );
        } else {
          const target = await restored;
          expect(await git(target, "status", "--porcelain")).toBe(" M a.txt\n");
        }
      } finally {
        process.env.PATH = path;
        onGitShortage(() => undefined);
      }
      expect(told).toMatchObject(
        scene.again.map((again) => ({ command: "reset", said, again })),
      );
      // The container's count, where there is one to read.
      if (existsSync("/sys/fs/cgroup/pids.max")) {
        expect(told[0]?.processes_limit).toMatch(/^(\d+|max)$/);
        expect(told[0]?.processes_refused).toMatch(/^\d+$/);
      }
    },
    30_000,
  );
});

describe("a capture that carries the index", () => {
  const capturedWithIndex = async (base?: BundleBase) => {
    const result = await captureWorkspace({
      root,
      bundlePath: join(scratch, `capture-${crypto.randomUUID()}.bundle`),
      signal: new AbortController().signal,
      writeIndex: true,
      ...(base === undefined ? {} : { base }),
    });
    if (result.status !== "captured") throw new Error(result.reason);
    return result.capture;
  };
  const verdict = (tip: WorkspaceCapture, ...bases: WorkspaceCapture[]) =>
    createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
      bases: bases.map((base, index) => ({
        bytes: base.bundle.bytes,
        key: `base-${index}`,
        path: base.bundle.path,
      })),
      bytes: tip.bundle.bytes,
      commit: tip.gitCommit,
      key: "tip",
      path: tip.bundle.path,
    });
  const restoredFrom = async (
    tip: WorkspaceCapture,
    ...bases: WorkspaceCapture[]
  ) => {
    const target = await staleRoot();
    await restoreCheckpointTree({
      origin: "https://git.example.test/acme/app.git",
      root: target,
      signal: new AbortController().signal,
      staged: await stageCheckpointBundle({
        bases: bases.map((base) => base.bundle.path),
        bundle: tip.bundle.path,
        gitCommit: tip.gitCommit,
        repository: join(scratch, `staged-${crypto.randomUUID()}.git`),
        signal: new AbortController().signal,
      }),
    });
    return target;
  };
  const gitState = async (at: string) => ({
    head: (await git(at, "rev-parse", "HEAD")).trim(),
    status: await git(at, "status", "--porcelain=v1", "--untracked-files=all"),
    index: await git(at, "ls-files", "-s"),
    staged: await git(at, "diff", "--cached", "--binary"),
    unstaged: await git(at, "diff", "--binary"),
  });

  test("puts back what was staged and what was not, each as it was", async () => {
    const head = await commitFiles({
      "both.txt": "both\n",
      "deleted.txt": "deleted\n",
      "removed.txt": "removed\n",
      "staged.txt": "staged\n",
      "unstaged.txt": "unstaged\n",
    });
    await writeFile(join(root, "staged.txt"), "staged, then added\n");
    await writeFile(join(root, "both.txt"), "both, added\n");
    await writeFile(join(root, "added.txt"), "new and added\n");
    await git(root, "add", "staged.txt", "both.txt", "added.txt");
    await writeFile(join(root, "both.txt"), "both, added, then edited\n");
    await writeFile(join(root, "unstaged.txt"), "unstaged, edited\n");
    await writeFile(join(root, "marked.txt"), "marked\n");
    await git(root, "add", "--intent-to-add", "marked.txt");
    await git(root, "rm", "--quiet", "removed.txt");
    await rm(join(root, "deleted.txt"));
    const before = await gitState(root);

    const capture = await capturedWithIndex();
    const target = await restoredFrom(capture);

    expect(await verdict(capture)).toEqual({ status: "restorable" });
    expect(before.status).toBe(
      [
        "A  added.txt",
        "MM both.txt",
        " D deleted.txt",
        " A marked.txt",
        "D  removed.txt",
        "M  staged.txt",
        " M unstaged.txt",
        "",
      ].join("\n"),
    );
    expect(await gitState(target)).toEqual({ ...before, head });
    expect(await git(target, "symbolic-ref", "HEAD")).toBe("refs/heads/main\n");
    expect(await git(target, "show", ":both.txt")).toBe("both, added\n");
    expect(await readFile(join(target, "both.txt"), "utf8")).toBe(
      "both, added, then edited\n",
    );
    expect(await git(target, "for-each-ref", "refs/restore/")).toBe("");
  });

  // Untracked files are read by descriptor, through procfs, and travel
  // outside the bundle: the session's restore writes them back after the
  // tree.
  test.skipIf(!existsSync("/proc/self/fd"))(
    "leaves an untracked file out of the index it puts back",
    async () => {
      await commitFiles({ "a.txt": "a\n" });
      await writeFile(join(root, "a.txt"), "a, added\n");
      await git(root, "add", "a.txt");
      await writeFile(join(root, "notes.txt"), "untracked\n");
      const before = await gitState(root);

      const capture = await capturedWithIndex();
      const target = await restoredFrom(capture);
      await writeFile(join(target, "notes.txt"), "untracked\n");

      expect(capture.untracked.map(({ path }) => path)).toEqual(["notes.txt"]);
      expect(before.status).toBe("M  a.txt\n?? notes.txt\n");
      expect(await gitState(target)).toEqual(before);
    },
  );

  test("leaves a detached HEAD detached on its own commit", async () => {
    const head = await commitFiles({ "a.txt": "a\n" });
    await git(root, "checkout", "--quiet", "--detach");
    await writeFile(join(root, "a.txt"), "a, added\n");
    await git(root, "add", "a.txt");

    const target = await restoredFrom(await capturedWithIndex());

    expect((await git(target, "rev-parse", "HEAD")).trim()).toBe(head);
    await expect(
      git(target, "symbolic-ref", "--quiet", "HEAD"),
    ).rejects.toThrow();
    expect(await git(target, "status", "--porcelain=v1")).toBe("M  a.txt\n");
  });

  test("carries the index in a bundle built on the checkpoint before", async () => {
    await commitFiles({ "a.txt": "a\n", "b.txt": "b\n" });
    await writeFile(join(root, "a.txt"), "a, added\n");
    await git(root, "add", "a.txt");
    const first = await capturedWithIndex();
    await writeFile(join(root, "b.txt"), "b, added\n");
    await git(root, "add", "b.txt");
    await writeFile(join(root, "b.txt"), "b, added, then edited\n");

    const second = await capturedWithIndex({
      maxBytes: DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
      tips: first.bundle.tips,
    });

    expect(second.bundle.incremental).toBe(true);
    expect(await verdict(second, first)).toEqual({ status: "restorable" });
    const target = await restoredFrom(second, first);
    expect(await git(target, "status", "--porcelain=v1")).toBe(
      "M  a.txt\nMM b.txt\n",
    );
    expect(await gitState(target)).toEqual(await gitState(root));
  });

  test("carries no index while writing it is off, and restores as before", async () => {
    await commitFiles({ "a.txt": "a\n" });
    await writeFile(join(root, "a.txt"), "a, added\n");
    await git(root, "add", "a.txt");

    const result = await captureWorkspace({
      root,
      bundlePath: join(scratch, "default.bundle"),
      signal: new AbortController().signal,
    });
    if (result.status !== "captured") throw new Error(result.reason);

    expect(
      (await git(scratch, "bundle", "list-heads", result.capture.bundle.path))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.split(" ")[1])
        .sort(),
    ).toEqual([
      "refs/checkpoint/head",
      "refs/checkpoint/worktree",
      "refs/heads/main",
    ]);
    const target = await restoredFrom(result.capture);
    expect(await git(target, "status", "--porcelain=v1")).toBe(" M a.txt\n");
  });

  test("carries no index that matches HEAD", async () => {
    await commitFiles({ "a.txt": "a\n" });
    await writeFile(join(root, "a.txt"), "a, edited\n");

    const capture = await capturedWithIndex();

    expect(
      await git(scratch, "bundle", "list-heads", capture.bundle.path),
    ).not.toContain("refs/checkpoint/index");
  });
});

describe("staging a checkpoint bundle", () => {
  test("reads AGENTS.md from the pinned commit before CLAUDE.md", async () => {
    const pinned = await commitFiles({
      "AGENTS.md": "agents rules\n",
      "CLAUDE.md": "claude rules\n",
    });

    const staged = await stage(await captured(root, { commit: pinned }));

    expect(
      await stagedInstructions(
        staged,
        ["AGENTS.md", "CLAUDE.md"],
        new AbortController().signal,
      ),
    ).toEqual({ kind: "text", text: "agents rules\n" });
  });

  test("reads CLAUDE.md from the pinned instructions commit, not from HEAD", async () => {
    const pinned = await commitFiles({ "CLAUDE.md": "rules as fetched\n" });
    await commitFiles({ "CLAUDE.md": "rules the engine rewrote\n" });

    const staged = await stage(await captured(root, { commit: pinned }));

    expect(staged.instructions).toBe(pinned);
    expect(
      await stagedInstructions(
        staged,
        ["AGENTS.md", "CLAUDE.md"],
        new AbortController().signal,
      ),
    ).toEqual({
      kind: "text",
      text: "rules as fetched\n",
    });
  });

  test("a checkpoint without an instructions commit is refused for CLAUDE.md, not read as having none", async () => {
    await commitFiles({ "CLAUDE.md": "rules\n" });

    const staged = await stage(await captured());

    expect(staged.instructions).toBeNull();
    expect(
      await stagedInstructions(
        staged,
        ["AGENTS.md", "CLAUDE.md"],
        new AbortController().signal,
      ),
    ).toMatchObject({ kind: "refused" });
  });

  test("refuses a bundle whose worktree commit is not the manifest's", async () => {
    await commitFiles({ "a.txt": "a\n" });
    const capture = await captured();

    await expect(
      stage({ ...capture, gitCommit: "f".repeat(40) }),
    ).rejects.toThrow("not the manifest's");
  });

  test("refuses a bundle carrying a ref no capture writes", async () => {
    await commitFiles({ "a.txt": "a\n" });
    await git(root, "tag", "v1");
    const capture = await captured();
    // The same objects, bundled with one more ref.
    const repository = join(scratch, "extra.git");
    await git(scratch, "init", "--quiet", "--bare", repository);
    await git(
      repository,
      "fetch",
      "--quiet",
      capture.bundle.path,
      "refs/*:refs/*",
    );
    await git(repository, "update-ref", "refs/tags/extra", capture.gitCommit);
    await git(
      repository,
      "bundle",
      "create",
      "--quiet",
      join(scratch, "extra.bundle"),
      "--all",
    );

    await expect(
      stageCheckpointBundle({
        bundle: join(scratch, "extra.bundle"),
        gitCommit: capture.gitCommit,
        repository: join(scratch, "staged-extra.git"),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(
      new CheckpointBundleRefused(
        "Checkpoint bundle carries refs a capture does not write: refs/tags/extra",
      ),
    );
    expect(capture.gitCommit).toBe(
      (await git(repository, "rev-parse", CHECKPOINT_WORKTREE_REF)).trim(),
    );
  });
});

// Finalize and restore read a bundle's refs by one rule: what one refuses
// the other does, so no checkpoint commits that a resume cannot check out.
describe("a bundle finalize and restore both refuse", () => {
  test.each([
    ["without refs/checkpoint/worktree", ["refs/checkpoint/head"]],
    [
      "with two branches",
      [
        "refs/checkpoint/head",
        "refs/checkpoint/worktree",
        "refs/heads/a",
        "refs/heads/b",
      ],
    ],
    ["recorded against HEAD", ["HEAD"]],
    [
      "with an upstream and no branch",
      [
        "refs/checkpoint/head",
        "refs/checkpoint/worktree",
        "refs/checkpoint/upstream/heads/main",
      ],
    ],
    [
      "with two upstreams",
      [
        "refs/checkpoint/head",
        "refs/checkpoint/worktree",
        "refs/heads/main",
        "refs/checkpoint/upstream/heads/a",
        "refs/checkpoint/upstream/heads/b",
      ],
    ],
    [
      "with an upstream that is no branch",
      [
        "refs/checkpoint/head",
        "refs/checkpoint/worktree",
        "refs/heads/main",
        "refs/checkpoint/upstream/tags/v1",
      ],
    ],
    [
      "with an index that does not build on HEAD",
      [
        "refs/checkpoint/head",
        "refs/checkpoint/worktree",
        "refs/checkpoint/index",
      ],
    ],
  ])(
    "%s",
    async (_, refs) => {
      const odd = await createGitBundle({ refs });
      const path = join(scratch, "odd.bundle");
      await writeFile(path, odd.bytes);

      const verdict = await createGitWorkspaceBundleVerifier({
        tempRoot: scratch,
      }).verify({
        bytes: odd.bytes.byteLength,
        commit: odd.commit,
        key: "k",
        path,
      });
      const staged = stageCheckpointBundle({
        bundle: path,
        gitCommit: odd.commit,
        repository: join(scratch, "staged-odd.git"),
        signal: new AbortController().signal,
      });

      expect(verdict).toMatchObject({ status: "unusable" });
      if (verdict.status !== "unusable") throw new Error("unreachable");
      await expect(staged).rejects.toThrow(verdict.reason);
    },
    30_000,
  );
});

describe("a bundle built on the checkpoint before", () => {
  const onto = (...earlier: WorkspaceCapture[]): BundleBase => ({
    maxBytes: DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
    tips: earlier.flatMap((capture) => capture.bundle.tips),
  });
  /** Stages `tip` after `bases`, oldest first, the way a restore does. */
  const staged = (tip: WorkspaceCapture, ...bases: WorkspaceCapture[]) =>
    stageCheckpointBundle({
      bases: bases.map((base) => base.bundle.path),
      bundle: tip.bundle.path,
      gitCommit: tip.gitCommit,
      repository: join(scratch, `staged-${crypto.randomUUID()}.git`),
      signal: new AbortController().signal,
    });
  /** The control plane's verdict, git-backed, on the chain as finalize sees it. */
  const verdict = (tip: WorkspaceCapture, ...bases: WorkspaceCapture[]) => {
    const file = (capture: WorkspaceCapture, key: string) => ({
      bytes: capture.bundle.bytes,
      key,
      path: capture.bundle.path,
    });
    return createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
      ...file(tip, "tip"),
      bases: bases.map((base, index) => file(base, `base-${index}`)),
      commit: tip.gitCommit,
    });
  };
  const restoredFrom = async (
    tip: WorkspaceCapture,
    ...bases: WorkspaceCapture[]
  ) => {
    const target = await staleRoot();
    await restoreCheckpointTree({
      origin: "https://git.example.test/acme/app.git",
      root: target,
      signal: new AbortController().signal,
      staged: await staged(tip, ...bases),
    });
    return target;
  };

  test("carries only what is new, and restores after its base", async () => {
    await commitFiles({
      "a.txt": "a\n",
      "random.txt": crypto.getRandomValues(new Uint8Array(64 * 1024)).join(),
    });
    const first = await captured();
    const head = await commitFiles({ "a.txt": "a, then b\n" });
    await writeFile(join(root, "a.txt"), "uncommitted\n");

    const second = await captured(root, undefined, onto(first));

    expect(first.bundle.incremental).toBe(false);
    expect(second.bundle.incremental).toBe(true);
    expect(await verdict(first)).toEqual({ status: "restorable" });
    expect(second.bundle.bytes).toBeLessThan(first.bundle.bytes / 10);
    await expect(staged(second)).rejects.toThrow();
    const target = await restoredFrom(second, first);
    expect(await readFile(join(target, "a.txt"), "utf8")).toBe("uncommitted\n");
    expect((await git(target, "rev-parse", "HEAD")).trim()).toBe(head);
    expect(await git(target, "symbolic-ref", "HEAD")).toBe("refs/heads/main\n");
  });

  test("carries a capture that changed nothing as tags over the commits its base has", async () => {
    const head = await commitFiles({ "a.txt": "a\n" });
    const first = await captured();

    const second = await captured(root, undefined, onto(first));

    expect(second.bundle.incremental).toBe(true);
    expect(second.gitCommit).toBe(head);
    expect(await verdict(second, first)).toEqual({ status: "restorable" });
    const checkout = await staged(second, first);
    expect(checkout).toMatchObject({
      branch: "refs/heads/main",
      head,
      worktree: head,
    });
    const target = await restoredFrom(second, first);
    expect((await git(target, "rev-parse", "HEAD")).trim()).toBe(head);
    expect(await git(target, "status", "--porcelain")).toBe("");
  });

  test("carries one that changed nothing, restored and taken again within the same second", async () => {
    await commitFiles({ "a.txt": "a\n" });
    // The real git, at one time of day.
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh\nexport GIT_COMMITTER_DATE="1700000000 +0000"\nexec ${Bun.which("git")} "$@"\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ""}`;
    try {
      const first = await captured();
      const second = await captured(root, undefined, onto(first));
      const third = await captured(
        await restoredFrom(second, first),
        undefined,
        onto(first, second),
      );
      expect(await verdict(third, first, second)).toEqual({
        status: "restorable",
      });
    } finally {
      process.env.PATH = path;
    }
  });

  test("carries an upstream its base already has, and restores it after the base", async () => {
    const tracked = await commitFiles({ "a.txt": "a\n" });
    await git(root, "remote", "add", "origin", "https://git.example.test/a");
    await git(root, "update-ref", "refs/remotes/origin/main", tracked);
    await git(root, "branch", "--quiet", "--set-upstream-to=origin/main");
    await commitFiles({ "a.txt": "a, then b\n" });
    const first = await captured();

    const second = await captured(root, undefined, onto(first));

    expect(second.bundle.incremental).toBe(true);
    expect(await verdict(second, first)).toEqual({ status: "restorable" });
    const target = await restoredFrom(second, first);
    expect((await git(target, "status", "-sb")).split("\n")[0]).toBe(
      "## main...origin/main [ahead 1]",
    );
  });

  test("chains three deep, each link needing only tips of the ones before", async () => {
    await commitFiles({ "a.txt": "1\n" });
    const first = await captured();
    await commitFiles({ "a.txt": "2\n" });
    const second = await captured(root, undefined, onto(first));
    await writeFile(join(root, "a.txt"), "3, uncommitted\n");
    const third = await captured(root, undefined, onto(first, second));

    expect([second, third].map(({ bundle }) => bundle.incremental)).toEqual([
      true,
      true,
    ]);
    expect(await verdict(third, first, second)).toEqual({
      status: "restorable",
    });
    expect(await verdict(third, second)).toMatchObject({
      status: "unusable",
    });
    const target = await restoredFrom(third, first, second);
    expect(await readFile(join(target, "a.txt"), "utf8")).toBe(
      "3, uncommitted\n",
    );
  });

  test("chains three deep to a capture that changed nothing, which both finalize and restore take", async () => {
    await commitFiles({ "a.txt": "1\n" });
    const first = await captured();
    const head = await commitFiles({ "a.txt": "2\n" });
    const second = await captured(root, undefined, onto(first));
    const third = await captured(root, undefined, onto(first, second));

    expect(third.gitCommit).toBe(head);
    expect(await verdict(third, first, second)).toEqual({
      status: "restorable",
    });
    const target = await restoredFrom(third, first, second);
    expect((await git(target, "rev-parse", "HEAD")).trim()).toBe(head);
    expect(await git(target, "symbolic-ref", "HEAD")).toBe("refs/heads/main\n");
  }, 30_000);

  test("stands alone when history was rewritten under its base", async () => {
    await commitFiles({ "a.txt": "1\n" });
    await commitFiles({ "a.txt": "2\n" });
    const first = await captured();
    // Back past the base's tip, then on: the new commit's parent is in the
    // base's history, but no ref of the base offers it.
    await git(root, "reset", "--quiet", "--hard", "HEAD~1");
    await commitFiles({ "b.txt": "b\n" });

    const second = await captured(root, undefined, onto(first));

    expect(second.bundle.incremental).toBe(false);
    expect(
      readGitBundleHeader(await readFile(second.bundle.path)),
    ).toMatchObject({ prerequisites: [] });
    await staged(second);
  });

  test("stands alone when what it adds would take the chain over its byte limit", async () => {
    await commitFiles({ "a.txt": "a\n" });
    const first = await captured();
    await commitFiles({
      "random.txt": crypto.getRandomValues(new Uint8Array(32 * 1024)).join(),
    });

    const second = await captured(root, undefined, {
      ...onto(first),
      maxBytes: 1024,
    });

    expect(second.bundle.incremental).toBe(false);
    await staged(second);
    // A chain already past a limit lowered since it was written.
    const third = await captured(root, undefined, {
      ...onto(first),
      maxBytes: -first.bundle.bytes,
    });
    expect(third.bundle.incremental).toBe(false);
  });
});

describe("a session without a repository, from init through a lost volume", () => {
  const signal = new AbortController().signal;
  const init = async (target: string) => {
    await rm(target, { force: true, recursive: true });
    expect(
      await new GitWorkspace(target, ["AGENTS.md", "CLAUDE.md"]).prepare({
        descriptor: { repository: null },
        restore: null,
        signal,
      }),
    ).toBe("init");
  };
  const capturedLocal = async (from: string, base?: BundleBase) => {
    const result = await captureWorkspace({
      root: from,
      bundlePath: join(scratch, `capture-${crypto.randomUUID()}.bundle`),
      signal,
      markNewFiles: true,
      ...(base === undefined ? {} : { base }),
    });
    if (result.status !== "captured") throw new Error(result.reason);
    return result.capture;
  };
  const verdict = (tip: WorkspaceCapture, ...bases: WorkspaceCapture[]) => {
    const file = (capture: WorkspaceCapture, key: string) => ({
      bytes: capture.bundle.bytes,
      key,
      path: capture.bundle.path,
    });
    return createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
      ...file(tip, "tip"),
      bases: bases.map((base, index) => file(base, `base-${index}`)),
      commit: tip.gitCommit,
    });
  };
  /** A volume that is gone: whatever was there, the restore starts over. */
  const restoredOnANewVolume = async (
    tip: WorkspaceCapture,
    ...bases: WorkspaceCapture[]
  ) => {
    const target = await staleRoot();
    await restoreCheckpointTree({
      origin: null,
      root: target,
      signal,
      staged: await stageCheckpointBundle({
        bases: bases.map((base) => base.bundle.path),
        bundle: tip.bundle.path,
        gitCommit: tip.gitCommit,
        repository: join(scratch, `staged-${crypto.randomUUID()}.git`),
        signal,
      }),
    });
    return target;
  };
  const excludes =
    "node_modules/\n.venv/\n__pycache__/\n.cache/\n/dist/\n/build/\n/target/\n/.next/\n/.nuxt/\n/.svelte-kit/\n/.turbo/\n/.gradle/\n";

  test("captures what the engine wrote, out/ and a symlink included, and brings it back with no origin", async () => {
    await init(root);
    await mkdir(join(root, "out"));
    await mkdir(join(root, "notes"));
    await writeFile(join(root, "out", "report.md"), "# 보고서\n결과\n");
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    await writeFile(join(root, "out", "chart.png"), png);
    await symlink("report.md", join(root, "out", "latest.md"));
    await writeFile(join(root, "notes", "draft.txt"), "draft\n");
    await mkdir(join(root, "node_modules", "x"), { recursive: true });
    await writeFile(join(root, "node_modules", "x", "index.js"), "x\n");
    // Build output an engine makes again, at the top.
    for (const built of ["dist", "build", "target", ".next"]) {
      await mkdir(join(root, built), { recursive: true });
      await writeFile(join(root, built, "chunk.js"), "built\n");
    }
    // Deeper down, a folder of the same name holds the engine's own source.
    await mkdir(join(root, "src", "build"), { recursive: true });
    await writeFile(join(root, "src", "build", "handwritten.py"), "print(1)\n");

    const first = await capturedLocal(root);

    // In the bundle, not uploaded beside it.
    expect(first.untracked).toEqual([]);
    expect(await verdict(first)).toEqual({ status: "restorable" });

    const target = await restoredOnANewVolume(first);

    // The dependency and the build output stayed out.
    expect(await git(target, "ls-files")).toBe(
      "notes/draft.txt\nout/chart.png\nout/latest.md\nout/report.md\nsrc/build/handwritten.py\n",
    );
    expect(
      await readFile(join(target, "src", "build", "handwritten.py"), "utf8"),
    ).toBe("print(1)\n");
    expect(await readFile(join(target, "out", "report.md"), "utf8")).toBe(
      "# 보고서\n결과\n",
    );
    expect(
      new Uint8Array(await readFile(join(target, "out", "chart.png"))),
    ).toEqual(png);
    expect(await readlink(join(target, "out", "latest.md"))).toBe("report.md");
    expect(await readFile(join(target, "notes", "draft.txt"), "utf8")).toBe(
      "draft\n",
    );
    expect(existsSync(join(target, "node_modules"))).toBe(false);
    for (const built of ["dist", "build", "target", ".next"]) {
      expect(existsSync(join(target, built))).toBe(false);
    }
    expect(existsSync(join(target, "written-after-the-checkpoint.txt"))).toBe(
      false,
    );
    expect(await git(target, "remote")).toBe("");
    expect(
      await readFile(join(target, ".git", "info", "exclude"), "utf8"),
    ).toBe(excludes);
    expect(await git(target, "log", "--format=%s", "HEAD")).toBe(
      "Werft: empty workspace\n",
    );

    // The next turn, on the restored volume: an increment, and the excludes
    // written back by the restore still keep the dependency out.
    await mkdir(join(target, "node_modules", "y"), { recursive: true });
    await writeFile(join(target, "node_modules", "y", "index.js"), "y\n");
    await writeFile(join(target, "out", "new.md"), "new\n");
    const second = await capturedLocal(target, {
      maxBytes: DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
      tips: first.bundle.tips,
    });

    expect(second.bundle.incremental).toBe(true);
    expect(second.untracked).toEqual([]);
    expect(await verdict(second, first)).toEqual({ status: "restorable" });
    const again = await restoredOnANewVolume(second, first);
    expect(await git(again, "ls-files")).toBe(
      "notes/draft.txt\nout/chart.png\nout/latest.md\nout/new.md\nout/report.md\nsrc/build/handwritten.py\n",
    );
    expect(existsSync(join(again, "node_modules"))).toBe(false);
    expect(await readFile(join(again, "out", "new.md"), "utf8")).toBe("new\n");
    expect(await readlink(join(again, "out", "latest.md"))).toBe("report.md");
    expect(await git(again, "remote")).toBe("");
  });

  test("captures a workspace the engine wrote nothing in, and restores it empty", async () => {
    await init(root);

    const empty = await capturedLocal(root);

    expect(empty.untracked).toEqual([]);
    expect(empty.gitCommit).toBe((await git(root, "rev-parse", "HEAD")).trim());
    expect(await verdict(empty)).toEqual({ status: "restorable" });
    const target = await restoredOnANewVolume(empty);
    expect((await readdir(target)).sort()).toEqual([".git"]);
    expect(await git(target, "remote")).toBe("");
    expect(
      await readFile(join(target, ".git", "info", "exclude"), "utf8"),
    ).toBe(excludes);

    // Its first file, on top.
    await writeFile(join(target, "a.txt"), "a\n");
    const next = await capturedLocal(target, {
      maxBytes: DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
      tips: empty.bundle.tips,
    });
    expect(await verdict(next, empty)).toEqual({ status: "restorable" });
  });

  // Unmarked, the file is captured as untracked, read by descriptor through
  // procfs.
  test.skipIf(!existsSync("/proc/self/fd"))(
    "marks new files in the engine's own index only when asked",
    async () => {
      await init(root);
      await writeFile(join(root, "a.txt"), "a\n");

      const unmarked = await captureWorkspace({
        root,
        bundlePath: join(scratch, "unmarked.bundle"),
        signal,
      });
      expect(unmarked).toMatchObject({ status: "captured" });
      expect(await git(root, "status", "--porcelain")).toBe("?? a.txt\n");

      await capturedLocal(root);
      expect(await git(root, "status", "--porcelain")).toBe(" A a.txt\n");
    },
  );

  test("leaves an unmerged path unmerged, so the capture still refuses it", async () => {
    await init(root);
    await writeFile(join(root, "a.txt"), "base\n");
    await git(root, "add", "a.txt");
    await git(root, "commit", "--quiet", "-m", "base");
    await git(root, "checkout", "--quiet", "-b", "side");
    await writeFile(join(root, "a.txt"), "side\n");
    await git(root, "commit", "--quiet", "-am", "side");
    await git(root, "checkout", "--quiet", "main");
    await writeFile(join(root, "a.txt"), "main\n");
    await git(root, "commit", "--quiet", "-am", "main");
    await git(root, "merge", "side").catch(() => undefined);
    await writeFile(join(root, "new.txt"), "new\n");
    const unmerged = await git(root, "ls-files", "--stage", "a.txt");

    const result = await captureWorkspace({
      root,
      bundlePath: join(scratch, "unmerged.bundle"),
      signal,
      markNewFiles: true,
    });

    expect(result).toMatchObject({ status: "refused" });
    expect(await git(root, "ls-files", "--stage", "a.txt")).toBe(unmerged);
    expect(unmerged.trim().split("\n")).toHaveLength(3);
    expect(await git(root, "status", "--porcelain", "new.txt")).toBe(
      " A new.txt\n",
    );
  });
});

describe("a workspace made before the markers were renamed", () => {
  const OLD_MARKER = "# agent-platform: instruction files";

  /** What the previous worker left: its exclude marker, instruction files and scratch. */
  async function legacyWorkspace(): Promise<void> {
    await commitFiles({ "a.txt": "a\n" });
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await writeFile(
      join(root, ".git", "info", "exclude"),
      `${OLD_MARKER}\n/AGENTS.md\n/CLAUDE.md\n`,
    );
    await writeFile(join(root, "AGENTS.md"), "stale platform rules\n");
    await symlink("AGENTS.md", join(root, "CLAUDE.md"));
    await mkdir(join(root, ".git", "agent-platform-checkpoint"));
    await mkdir(join(root, ".git", "agent-platform-fetch-Ab3xYz"));
    await writeFile(join(root, "a.txt"), "edited\n");
    await writeFile(join(root, "notes.txt"), "only here\n");
  }

  // The capture reads the untracked file by descriptor, through procfs.
  test.skipIf(!existsSync("/proc/self/fd"))(
    "keeps its instruction files out of a capture, and the work through a restore and the next capture",
    async () => {
      await legacyWorkspace();
      const signal = new AbortController().signal;

      // The old marker is not ours any more, so the files are left alone...
      expect(
        await placeInstructionFiles({
          root,
          text: "new\n",
          signal,
          files: ["AGENTS.md", "CLAUDE.md"],
        }),
      ).toBe("kept");
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(
        "stale platform rules\n",
      );
      // ...and the exclude lines they came with still keep them out.
      const first = await captured();
      expect(first.untracked.map(({ path }) => path)).toEqual(["notes.txt"]);

      const target = await restore(first);
      // Untracked files travel beside the bundle; the worker writes them back.
      expect((await readdir(target)).sort()).toEqual([".git", "a.txt"]);
      expect(await readFile(join(target, "a.txt"), "utf8")).toBe("edited\n");
      for (const file of first.untracked) {
        await writeFile(
          join(target, file.path),
          await readFile(join(root, file.path)),
        );
      }
      expect(await readFile(join(target, "notes.txt"), "utf8")).toBe(
        "only here\n",
      );
      const again = await captured(target);
      expect(again.untracked.map(({ path }) => path)).toEqual(["notes.txt"]);
    },
    30_000,
  );
});
