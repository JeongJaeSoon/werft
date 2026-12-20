import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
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
import { isolatedGit } from "@werft-ai/testkit/git";

import {
  restoreCheckpointTree,
  stageCheckpointBundle,
} from "./checkpoint-restore.ts";
import {
  CHECKPOINT_STASH_WRITE,
  readStashes,
  restoreStashes,
} from "./checkpoint-stash.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCapture,
} from "./workspace-capture.ts";

let scratch: string;
let work: string;
const git = isolatedGit(() => scratch);
const signal = new AbortController().signal;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "94s-3325-stash-"));
  work = join(scratch, "work");
  await mkdir(work);
  await git(work, "init", "--quiet", "--initial-branch=main");
  await write("a.txt", "a\n");
  await write("b.txt", "b\n");
  await write(".gitignore", "ignored.log\n");
  await git(work, "add", "--all");
  await git(work, "commit", "--quiet", "-m", "start");
});

afterEach(async () => {
  await rm(scratch, { force: true, recursive: true });
});

const write = (path: string, body: string | Uint8Array) =>
  writeFile(join(work, path), body);

const capture = async (
  more: {
    maxBundleBytes?: number;
    tips?: readonly string[];
    writeStash?: boolean;
  } = {},
): Promise<WorkspaceCapture> => {
  const result = await captureWorkspace({
    root: work,
    bundlePath: join(scratch, `capture-${crypto.randomUUID()}.bundle`),
    signal,
    keepBranches: true,
    writeStash: more.writeStash ?? true,
    limits: {
      ...DEFAULT_WORKSPACE_CAPTURE_LIMITS,
      ...(more.maxBundleBytes === undefined
        ? {}
        : { maxBundleBytes: more.maxBundleBytes }),
    },
    ...(more.tips === undefined
      ? {}
      : { base: { maxBytes: 1 << 28, tips: more.tips } }),
  });
  if (result.status !== "captured") throw new Error(result.reason);
  return result.capture;
};

/** What a restore does: the bundles staged, then the workspace replaced. */
async function restored(...chain: WorkspaceCapture[]): Promise<string> {
  const last = chain[chain.length - 1] as WorkspaceCapture;
  const repository = join(scratch, `staged-${crypto.randomUUID()}.git`);
  const root = join(scratch, `restored-${crypto.randomUUID()}`);
  await mkdir(root);
  const tree = await restoreCheckpointTree({
    origin: null,
    root,
    signal,
    staged: await stageCheckpointBundle({
      bases: chain.slice(0, -1).map((link) => link.bundle.path),
      bundle: last.bundle.path,
      gitCommit: last.gitCommit,
      repository,
      signal,
    }),
  });
  expect(tree.stashesSkipped).toEqual([]);
  return root;
}

/** Everything git shows of the stash, down to the reflog file. */
async function stashState(at: string) {
  const list = await git(at, "stash", "list");
  const count = list.split("\n").filter(Boolean).length;
  const shown = [];
  for (let n = 0; n < count; n += 1) {
    shown.push(await git(at, "stash", "show", "-p", `stash@{${n}}`));
    shown.push(
      await git(
        at,
        "stash",
        "show",
        "-p",
        "--include-untracked",
        `stash@{${n}}`,
      ),
    );
  }
  const reflog = await readFile(
    join(at, ".git", "logs", "refs", "stash"),
  ).catch(() => "");
  return { list, shown, reflog: reflog.toString() };
}

const stash = (...args: string[]) =>
  git(work, "stash", "push", "--quiet", ...args);

async function threeEntries() {
  await write("a.txt", "a, first\n");
  await stash("-m", "first\n\nwith a second paragraph");
  await write("a.txt", "a, second\n");
  await write("new.txt", "new\n");
  await write("run.sh", "#!/bin/sh\n");
  await chmod(join(work, "run.sh"), 0o755);
  await stash("--include-untracked", "-m", "second, with untracked files");
  await write("a.txt", "a, third, staged\n");
  await git(work, "add", "a.txt");
  await write("b.txt", "b, third, not staged\n");
  await stash();
  // The reflog of an entry carries when it was made, so a restore that wrote
  // its own time would show once a second has gone by.
  await Bun.sleep(1100);
}

const heads = (bundle: string) => git(scratch, "bundle", "list-heads", bundle);

describe("a checkpoint with git stash entries", () => {
  test("brings back the stash list and what each entry shows, tracked and untracked", async () => {
    await threeEntries();
    const before = await stashState(work);

    const root = await restored(await capture());

    expect(before.list.split("\n").filter(Boolean)).toHaveLength(3);
    expect(before.reflog).toContain("with a second paragraph");
    expect(await stashState(root)).toEqual(before);
  });

  test("brings back a stash made on a commit HEAD is no longer on", async () => {
    await write("a.txt", "a, on a commit that goes\n");
    await git(work, "commit", "--quiet", "--all", "-m", "to be dropped");
    const dropped = (await git(work, "rev-parse", "HEAD")).trim();
    await write("b.txt", "b, stashed\n");
    await stash("-m", "on the dropped commit");
    await git(work, "reset", "--quiet", "--hard", "HEAD~1");
    const before = await stashState(work);

    const root = await restored(await capture());

    expect(await stashState(root)).toEqual(before);
    expect(await git(root, "cat-file", "-t", dropped)).toBe("commit\n");
  });

  test("carries the stash in a bundle built on the checkpoint before", async () => {
    await threeEntries();
    const first = await capture();
    await git(work, "stash", "drop", "--quiet", "stash@{1}");
    await write("b.txt", "b, a new stash\n");
    await stash("-m", "after the first checkpoint");
    const before = await stashState(work);

    const second = await capture({ tips: first.bundle.tips });

    expect(second.bundle.incremental).toBe(true);
    const root = await restored(first, second);
    expect(await stashState(root)).toEqual(before);
  });

  test("a stash applies after the restore as it did before", async () => {
    await threeEntries();
    await git(work, "reset", "--quiet", "--hard");
    const root = await restored(await capture());

    const applied = async (at: string) => {
      await git(at, "stash", "apply", "--quiet", "stash@{1}");
      const files = ["a.txt", "new.txt", "run.sh"];
      return {
        status: await git(
          at,
          "status",
          "--porcelain=v1",
          "--untracked-files=all",
        ),
        files: await Promise.all(
          files.map(async (file) => [
            createHash("sha256")
              .update(await readFile(join(at, file)))
              .digest("hex"),
            ((await stat(join(at, file))).mode & 0o111) !== 0,
          ]),
        ),
      };
    };

    expect(await applied(root)).toEqual(await applied(work));
  });

  test("carries no stash while writing it is off, and restores as before", async () => {
    await threeEntries();

    const off = await capture({ writeStash: false });
    const byDefault = await captureWorkspace({
      root: work,
      bundlePath: join(scratch, "default.bundle"),
      signal,
    });

    expect(CHECKPOINT_STASH_WRITE).toBe(false);
    expect(
      byDefault.status === "captured" && byDefault.capture.stashLeftOut,
    ).toBeFalsy();
    for (const bundle of [
      off.bundle.path,
      byDefault.status === "captured" ? byDefault.capture.bundle.path : "",
    ]) {
      expect(await heads(bundle)).not.toContain("refs/checkpoint/stash/");
    }
    expect((await stashState(await restored(off))).list).toBe("");
  });

  test("carries every entry, however many there are", async () => {
    for (let n = 0; n < 18; n += 1) {
      await write("a.txt", `a, ${n}\n`);
      await stash("-m", `entry ${n}`);
    }
    const before = await stashState(work);

    const light = await capture();
    const root = await restored(light);

    expect(before.list.split("\n").filter(Boolean)).toHaveLength(18);
    expect(light.stashLeftOut).toBeUndefined();
    expect(await stashState(root)).toEqual(before);
  });

  test("leaves out an entry that holds ignored files", async () => {
    await write("a.txt", "a, kept\n");
    await write("new.txt", "new\n");
    await stash("--include-untracked", "-m", "kept, with an untracked file");
    await write("b.txt", "b, left out\n");
    await write("ignored.log", "an ignored file\n");
    await stash("--all", "-m", "left out");
    await write("a.txt", "a, kept too\n");
    await stash("-m", "kept too");

    const light = await capture();
    const root = await restored(light);

    expect(light.stashLeftOut).toEqual({ ignored: 1, overLimit: 0 });
    const leftOut = (await git(work, "rev-parse", "stash@{1}")).trim();
    expect(await heads(light.bundle.path)).not.toContain(leftOut);
    expect((await stashState(root)).list).toBe(
      "stash@{0}: On main: kept too\nstash@{1}: On main: kept, with an untracked file\n",
    );
  });

  test("bundles without the stash when the stash puts it over the limit", async () => {
    await write("big.bin", randomBytes(200_000));
    await stash("--include-untracked", "-m", "a big file");
    await write("a.txt", "a, edited\n");
    const limit = 60_000;

    const light = await capture({ maxBundleBytes: limit });
    const root = await restored(light);

    expect(light.bundle.bytes).toBeLessThan(limit);
    expect(light.stashLeftOut).toEqual({ ignored: 0, overLimit: 1 });
    expect(await heads(light.bundle.path)).not.toContain("stash");
    expect((await stashState(root)).list).toBe("");
  });

  test("leaves out an entry whose paths cannot be asked about", async () => {
    const asked: string[][] = [];
    const left = await readStashes(async (args) => {
      asked.push(args);
      return args[0] === "stash"
        ? { code: 0, stdout: "aaaa\n" }
        : { code: 0, stdout: "f\ufffd\0" };
    });

    expect(left).toEqual({ commits: [], ignored: 1 });
    expect(asked.some(([name]) => name === "check-ignore")).toBe(false);
  });

  test("puts back the entries git will store and reports the ones it will not", async () => {
    await write("a.txt", "a, stashed\n");
    await stash("-m", "kept");
    const entry = (await git(work, "rev-parse", "refs/stash")).trim();
    const plain = (await git(work, "rev-parse", "HEAD")).trim();
    const elsewhere = join(scratch, "elsewhere");
    await mkdir(elsewhere);
    await git(elsewhere, "init", "--quiet", "--initial-branch=main");
    await git(elsewhere, "fetch", "--quiet", work, "main", "refs/stash");
    const runIn = (env: Record<string, string>) => async (args: string[]) => {
      const child = Bun.spawn(["git", ...args], {
        cwd: elsewhere,
        env: { ...process.env, ...env },
        stderr: "pipe",
        stdout: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, stderr, stdout };
    };

    const skipped = await restoreStashes([plain, entry], runIn);

    expect(skipped).toEqual([plain]);
    expect(await git(elsewhere, "stash", "list")).toBe(
      "stash@{0}: On main: kept\n",
    );
  });
});
