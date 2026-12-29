import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitWorkspaceBundleVerifier } from "@werft-ai/storage";
import { isolatedGit } from "@werft-ai/testkit/git";

import {
  restoreCheckpointTree,
  stageCheckpointBundle,
} from "./checkpoint-restore.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCapture,
} from "./workspace-capture.ts";

let scratch: string;
let remote: string;
let work: string;
/** The commit the session started from, and the one before it. */
let base: string;
let older: string;
const git = isolatedGit(() => scratch);
const signal = new AbortController().signal;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "94s-3324-remote-base-"));
  remote = join(scratch, "remote.git");
  const seed = join(scratch, "seed");
  work = join(scratch, "work");
  await git(
    scratch,
    "init",
    "--quiet",
    "--bare",
    "--initial-branch=main",
    remote,
  );
  await git(scratch, "init", "--quiet", "--initial-branch=main", seed);
  const write = async (path: string, body: string) => {
    await mkdir(join(seed, path, ".."), { recursive: true });
    await writeFile(join(seed, path), body);
  };
  await write(".gitattributes", "* text=auto\n");
  await write("a.txt", "a\n");
  await write("dir/b.txt", "b\n");
  await write("untouched.txt", "only the remote has this\n");
  await write("dir/untouched.txt", "nor this\n");
  await write("dir/.gitattributes", "*.txt text eol=lf\n");
  await write(
    "dir/.gitmodules",
    '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n',
  );
  await write("gone.txt", "gone\n");
  await write("removed.txt", "removed\n");
  await write("renamed.txt", "renamed\n");
  await git(seed, "add", "--all");
  await git(seed, "commit", "--quiet", "-m", "the remote's history");
  older = (await git(seed, "rev-parse", "HEAD")).trim();
  await write("dir/c.txt", "c\n");
  await git(seed, "add", "--all");
  await git(seed, "commit", "--quiet", "-m", "where the session started");
  base = (await git(seed, "rev-parse", "HEAD")).trim();
  await git(seed, "push", "--quiet", remote, "main");
  await git(scratch, "clone", "--quiet", remote, work);
});

afterEach(async () => {
  await rm(scratch, { force: true, recursive: true });
});

const attempt = (
  more: {
    carried?: readonly string[];
    commits?: readonly string[];
    maxBundleBytes?: number;
    tips?: readonly string[];
    chainBytes?: number;
    writeStash?: boolean;
  } = {},
) =>
  captureWorkspace({
    root: work,
    bundlePath: join(scratch, `capture-${crypto.randomUUID()}.bundle`),
    signal,
    keepBranches: true,
    writeIndex: true,
    writeStash: more.writeStash ?? true,
    limits: {
      ...DEFAULT_WORKSPACE_CAPTURE_LIMITS,
      ...(more.maxBundleBytes === undefined
        ? {}
        : { maxBundleBytes: more.maxBundleBytes }),
    },
    remoteBase: {
      commits: more.commits ?? [base],
      ...(more.carried === undefined ? {} : { carried: more.carried }),
    },
    ...(more.tips === undefined
      ? {}
      : { base: { maxBytes: more.chainBytes ?? 1 << 28, tips: more.tips } }),
  });

async function capture(
  more: Parameters<typeof attempt>[0] = {},
): Promise<WorkspaceCapture> {
  const result = await attempt(more);
  if (result.status !== "captured") throw new Error(result.reason);
  return result.capture;
}

/** What a restore does with the remote: its history first, then the bundles. */
async function restored(...chain: WorkspaceCapture[]): Promise<string> {
  const capture = chain[chain.length - 1] as WorkspaceCapture;
  const repository = join(scratch, `staged-${crypto.randomUUID()}.git`);
  await git(scratch, "init", "--quiet", "--bare", repository);
  await git(
    repository,
    "fetch",
    "--quiet",
    remote,
    "+refs/heads/*:refs/remote-base/*",
  );
  const root = join(scratch, `restored-${crypto.randomUUID()}`);
  await mkdir(root);
  await restoreCheckpointTree({
    origin: remote,
    root,
    signal,
    staged: await stageCheckpointBundle({
      bases: chain.slice(0, -1).map((link) => link.bundle.path),
      bundle: capture.bundle.path,
      gitCommit: capture.gitCommit,
      repository,
      signal,
    }),
  });
  // Untracked files travel apart from the bundle, which the session's
  // restore writes back.
  for (const file of capture.untracked) {
    await writeFile(
      join(root, file.path),
      await readFile(join(work, file.path)),
    );
    if (file.executable) await chmod(join(root, file.path), 0o755);
  }
  return root;
}

const sha256 = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

async function gitState(at: string) {
  return {
    status: await git(at, "status", "--porcelain=v1", "--untracked-files=all"),
    index: await git(at, "ls-files", "-s"),
    staged: await git(at, "diff", "--cached", "--binary"),
    unstaged: await git(at, "diff", "--binary"),
    head: (await git(at, "rev-parse", "HEAD")).trim(),
  };
}

/** Every object the pack of a bundle holds. */
async function packed(bundle: string): Promise<string> {
  const bytes = await readFile(bundle);
  const end = bytes.indexOf("\n\n");
  const pack = join(scratch, `${crypto.randomUUID()}.pack`);
  await writeFile(pack, bytes.subarray(end + 2));
  await git(scratch, "index-pack", pack);
  return git(scratch, "verify-pack", "-v", pack);
}

async function commitLocally(path: string, body: string, message: string) {
  await writeFile(join(work, path), body);
  await git(work, "add", path);
  await git(work, "commit", "--quiet", "-m", message);
  return (await git(work, "rev-parse", "HEAD")).trim();
}

describe("a light checkpoint, opened where the remote's history is", () => {
  test("brings back staged and unstaged edits, each as it was", async () => {
    await writeFile(join(work, "a.txt"), "a, staged\n");
    await writeFile(join(work, "dir", "b.txt"), "b, staged\n");
    await writeFile(join(work, "dir", "c.txt"), "c, unstaged\n");
    await git(work, "add", "a.txt", "dir/b.txt");
    await writeFile(join(work, "dir", "b.txt"), "b, staged, then edited\n");
    const before = await gitState(work);

    const light = await capture();
    const root = await restored(light);

    expect(light.remoteBase?.commits).toEqual([base]);
    expect(light.bundle.incremental).toBe(false);
    expect(before.status).toBe("M  a.txt\nMM dir/b.txt\n M dir/c.txt\n");
    expect(await gitState(root)).toEqual(before);
    expect(await git(root, "show", ":dir/b.txt")).toBe("b, staged\n");
  });

  test("brings back commits the remote does not have, on HEAD's branch and on another", async () => {
    await git(work, "branch", "side", older);
    const first = await commitLocally("a.txt", "a, local\n", "first local");
    const second = await commitLocally("n.txt", "new\n", "second local");
    await git(work, "switch", "--quiet", "side");
    const aside = await commitLocally("s.txt", "side\n", "on the side");
    await git(work, "switch", "--quiet", "main");
    for (const commit of [first, second, aside]) {
      await expect(git(remote, "cat-file", "-e", commit)).rejects.toThrow();
    }
    const log = (at: string, ...range: string[]) =>
      git(at, "log", "--format=%H %P %an %ae %aI %s", ...range);

    const root = await restored(await capture());

    expect((await git(root, "rev-parse", "HEAD", "side")).split("\n")).toEqual([
      second,
      aside,
      "",
    ]);
    expect(await log(root, `${base}..HEAD`)).toBe(
      await log(work, `${base}..HEAD`),
    );
    expect(await log(root, `${older}..side`)).toBe(
      await log(work, `${older}..side`),
    );
    expect((await git(root, "symbolic-ref", "HEAD")).trim()).toBe(
      "refs/heads/main",
    );
  });

  test("brings back new files: staged, marked intent-to-add, untracked, executable", async () => {
    await writeFile(join(work, "staged.txt"), "staged\n");
    await git(work, "add", "staged.txt");
    await writeFile(join(work, "marked.txt"), "marked\n");
    await git(work, "add", "--intent-to-add", "marked.txt");
    await writeFile(join(work, "run.sh"), "#!/bin/sh\n");
    await chmod(join(work, "run.sh"), 0o755);
    await git(work, "add", "run.sh");
    const files = ["staged.txt", "marked.txt", "run.sh"];
    // Read by descriptor through procfs, which not every host has.
    if (existsSync("/proc/self/fd")) {
      await writeFile(join(work, "notes.txt"), "untracked\n");
      files.push("notes.txt");
    }
    const before = await gitState(work);

    const root = await restored(await capture());

    expect(before.status).toContain(
      " A marked.txt\nA  run.sh\nA  staged.txt\n",
    );
    expect(await gitState(root)).toEqual(before);
    for (const file of files) {
      expect(await sha256(join(root, file))).toBe(
        await sha256(join(work, file)),
      );
      expect((await stat(join(root, file))).mode & 0o111).toBe(
        (await stat(join(work, file))).mode & 0o111,
      );
    }
    expect((await stat(join(root, "run.sh"))).mode & 0o111).not.toBe(0);
  });

  test("keeps deleted files deleted, staged or not", async () => {
    await git(work, "rm", "--quiet", "removed.txt");
    await rm(join(work, "gone.txt"));
    await git(work, "mv", "renamed.txt", "moved.txt");
    const before = await gitState(work);

    const root = await restored(await capture());

    expect(before.status).toBe(
      " D gone.txt\nR  renamed.txt -> moved.txt\nD  removed.txt\n",
    );
    expect(await gitState(root)).toEqual(before);
    expect(existsSync(join(root, "gone.txt"))).toBe(false);
    expect(existsSync(join(root, "removed.txt"))).toBe(false);
  });

  test("leaves out the history the remote has", async () => {
    await commitLocally("a.txt", "a, local\n", "local");
    await commitLocally("dir/b.txt", "b, local\n", "local, in a folder");
    const light = await capture();
    const whole = await capture({ commits: [] });

    const objects = await packed(light.bundle.path);

    expect(objects).not.toContain(older);
    expect(objects).not.toContain(
      (await git(work, "rev-parse", `${base}:untouched.txt`)).trim(),
    );
    expect(light.bundle.bytes).toBeLessThan(whole.bundle.bytes);
    // Without the remote the bundle cannot be opened, by git or by a server.
    await expect(
      stageCheckpointBundle({
        bundle: light.bundle.path,
        gitCommit: light.gitCommit,
        repository: join(scratch, "alone.git"),
        signal,
      }),
    ).rejects.toThrow();
    expect(
      await createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
        bytes: light.bundle.bytes,
        commit: light.gitCommit,
        key: "light",
        path: light.bundle.path,
      }),
    ).toMatchObject({ status: "unusable" });
    // With its needs it is restorable, and the changed files count as git
    // counts them, which takes the old side of each.
    const numstat = (
      await git(work, "diff", "--numstat", base, light.gitCommit)
    )
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split("\t").map(Number));
    expect(
      await createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
        bytes: light.bundle.bytes,
        commit: light.gitCommit,
        diffFrom: { upstream: true },
        key: "light",
        needs: light.remoteBase?.needs ?? [],
        path: light.bundle.path,
      }),
    ).toMatchObject({
      diff: {
        additions: numstat.reduce((sum, [added = 0]) => sum + added, 0),
        deletions: numstat.reduce((sum, [, removed = 0]) => sum + removed, 0),
        filesChanged: numstat.length,
      },
      status: "restorable",
    });
  });

  test("carries the .gitattributes and .gitmodules of the remote's folders as well as its root", async () => {
    await commitLocally("a.txt", "a, local\n", "local");
    const objects = await packed((await capture()).bundle.path);

    for (const path of [
      ".gitattributes",
      "dir/.gitattributes",
      "dir/.gitmodules",
    ]) {
      expect(objects).toContain(
        (await git(work, "rev-parse", `${base}:${path}`)).trim(),
      );
    }
  });

  test("leaves a stash out of the bundle and the restored tree while stash writing is off", async () => {
    await writeFile(join(work, "a.txt"), "a, stashed\n");
    await git(work, "stash", "push", "--quiet", "-m", "set aside");
    const stash = (await git(work, "rev-parse", "refs/stash")).trim();
    await commitLocally("n.txt", "new\n", "local");

    const light = await capture({ writeStash: false });
    const root = await restored(light);

    expect(await packed(light.bundle.path)).not.toContain(stash);
    expect(
      await git(scratch, "bundle", "list-heads", light.bundle.path),
    ).not.toContain("stash");
    expect(await git(root, "stash", "list")).toBe("");
  });

  test("is a whole bundle when the workspace no longer holds the remote's commit", async () => {
    await commitLocally("a.txt", "a, local\n", "local");
    const whole = await capture({ commits: ["1".repeat(40)] });

    expect(whole.remoteBase).toBeUndefined();
    expect(
      await git(scratch, "bundle", "list-heads", whole.bundle.path),
    ).toContain(whole.gitCommit);
    await stageCheckpointBundle({
      bundle: whole.bundle.path,
      gitCommit: whole.gitCommit,
      repository: join(scratch, "alone.git"),
      signal,
    });
  });

  test("is refused over the bundle limit, counting its header", async () => {
    // A capture stamps the commits and tags it writes with the time, which
    // moves the size. It takes `git` and PATH from this process but no date
    // variables, so a `git` found first on PATH pins them.
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "git"),
      [
        "#!/bin/sh",
        "export GIT_AUTHOR_DATE='@1700000000 +0000'",
        "export GIT_COMMITTER_DATE='@1700000000 +0000'",
        `: > '${join(bin, "used")}'`,
        `exec '${Bun.which("git")}' "$@"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    onTestFinished(() => {
      process.env.PATH = path;
    });
    const size = (await capture()).bundle.bytes;
    const limited = (maxBundleBytes: number) => attempt({ maxBundleBytes });

    expect(existsSync(join(bin, "used"))).toBe(true);
    expect(await limited(size)).toMatchObject({ status: "captured" });
    expect(await limited(size + 32)).toMatchObject({ status: "captured" });
    expect(await limited(size - 32)).toMatchObject({
      overLimit: true,
      status: "refused",
    });
    expect(await limited(100)).toMatchObject({
      overLimit: true,
      status: "refused",
    });
  }, 30_000);

  test("starts a chain over when a new commit builds on one the chain has but does not offer", async () => {
    const first = await commitLocally("n.txt", "one\n", "one");
    await commitLocally("n.txt", "two\n", "two");
    const link = await capture();
    await git(work, "reset", "--quiet", "--hard", first);
    await commitLocally("m.txt", "other\n", "built on the first");

    const rewritten = await capture({ tips: link.bundle.tips });

    expect(rewritten.bundle.incremental).toBe(false);
    expect(await restored(rewritten)).toBeString();
  });

  test("keeps an unpushed commit the engine pointed refs/remotes/origin at", async () => {
    const unpushed = await commitLocally("a.txt", "a, local\n", "unpushed");
    await git(work, "update-ref", "refs/remotes/origin/main", unpushed);

    const root = await restored(await capture());

    expect(await git(root, "cat-file", "-t", unpushed)).toBe("commit\n");
    expect((await git(root, "rev-parse", "origin/main")).trim()).toBe(unpushed);
  });

  test("carries upstream commits the engine merged", async () => {
    const other = join(scratch, "other");
    await git(scratch, "clone", "--quiet", remote, other);
    await writeFile(join(other, "upstream.txt"), "newer\n");
    await git(other, "add", "upstream.txt");
    await git(other, "commit", "--quiet", "-m", "upstream");
    await git(other, "push", "--quiet", "origin", "main");
    await commitLocally("a.txt", "a, local\n", "local");
    await git(work, "fetch", "--quiet", "origin");
    await git(work, "merge", "--quiet", "--no-edit", "origin/main");
    const merged = (await git(work, "rev-parse", "origin/main")).trim();
    // The restore's remote is the one the session started from.
    await git(remote, "update-ref", "refs/heads/main", base);

    const root = await restored(await capture());

    expect(await git(root, "cat-file", "-t", merged)).toBe("commit\n");
    expect(await git(root, "show", "HEAD:upstream.txt")).toBe("newer\n");
  });

  test("brings back the stash on a light checkpoint, and names the commit an entry builds on", async () => {
    await git(work, "checkout", "--quiet", "--detach", older);
    await writeFile(join(work, "a.txt"), "a, stashed on an old commit\n");
    await git(work, "stash", "push", "--quiet", "-m", "on an old commit");
    await git(work, "checkout", "--quiet", "main");
    await commitLocally("n.txt", "new\n", "local");
    await writeFile(join(work, "a.txt"), "a, edited\n");
    await git(work, "stash", "push", "--quiet", "-m", "on the base's branch");
    const before = await git(work, "stash", "list");

    const light = await capture();
    const root = await restored(light);

    // The entry's parent is a commit of the remote the base does not hold.
    expect(light.remoteBase?.needs).toContain(older);
    expect(await git(root, "stash", "list")).toBe(before);
    expect(await git(root, "stash", "show", "-p", "stash@{1}")).toBe(
      await git(work, "stash", "show", "-p", "stash@{1}"),
    );
  });

  test("a second link carries only what the first did not", async () => {
    await commitLocally("n.txt", "new\n", "local");
    await writeFile(join(work, "a.txt"), "a, edited\n");
    const first = await capture();
    await writeFile(join(work, "dir", "b.txt"), "b, edited\n");
    const second = await capture({
      carried: first.remoteBase?.carried ?? [],
      tips: first.bundle.tips,
    });
    const rootTree = (await git(work, "rev-parse", `${base}^{tree}`)).trim();

    const root = await restored(first, second);

    expect(second.bundle.incremental).toBe(true);
    expect(await packed(first.bundle.path)).toContain(rootTree);
    expect(await packed(second.bundle.path)).not.toContain(rootTree);
    expect(await gitState(root)).toEqual(await gitState(work));
  });

  test("a link that does not fit on the chain stands alone with all it needs", async () => {
    await writeFile(join(work, "a.txt"), "a, edited\n");
    const first = await capture();
    await writeFile(join(work, "dir", "b.txt"), "b, edited\n");
    const second = await capture({
      carried: first.remoteBase?.carried ?? [],
      chainBytes: 1,
      tips: first.bundle.tips,
    });

    const root = await restored(second);

    expect(second.bundle.incremental).toBe(false);
    expect(await gitState(root)).toEqual(await gitState(work));
    // Verified as the server does, with no remote to fill in what it lacks.
    expect(
      await createGitWorkspaceBundleVerifier({ tempRoot: scratch }).verify({
        bytes: second.bundle.bytes,
        commit: second.gitCommit,
        diffFrom: { upstream: true },
        key: "standalone",
        needs: second.remoteBase?.needs ?? [],
        path: second.bundle.path,
      }),
    ).toMatchObject({ status: "restorable" });
  });
});
