import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCapture,
} from "../../apps/worker/src/workspace-capture.ts";
import { openBundles } from "./harness.ts";

/**
 * What the gate makes of a checkpoint's bundles, on the ones the worker's own
 * capture writes. The gate itself runs on the D2 stack alone.
 */

let dir: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "d2-gate-bundles-"));
  root = join(dir, "workspace");
  await mkdir(root);
  await git("init", "--quiet", "--initial-branch=main");
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

async function git(...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.test",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.test",
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
  return stdout.trim();
}

async function commit(path: string, body: string): Promise<string> {
  await writeFile(join(root, path), body);
  await git("add", "--all");
  await git("commit", "--quiet", "-m", path);
  return await git("rev-parse", "HEAD");
}

/** A capture on top of `earlier`, leaving out what the remote has at `remote`. */
async function capture(
  remote: string | undefined,
  ...earlier: WorkspaceCapture[]
): Promise<WorkspaceCapture> {
  const before = earlier.at(-1)?.remoteBase;
  const result = await captureWorkspace({
    root,
    bundlePath: join(dir, `${crypto.randomUUID()}.bundle`),
    signal: new AbortController().signal,
    ...(remote === undefined
      ? {}
      : {
          remoteBase: {
            commits: [remote],
            ...(before && { carried: before.carried, needs: before.needs }),
          },
        }),
    ...(earlier.length === 0
      ? {}
      : {
          base: {
            maxBytes: DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
            tips: earlier.flatMap(({ bundle }) => bundle.tips),
          },
        }),
  });
  if (result.status !== "captured") throw new Error(result.reason);
  return result.capture;
}

const bytesOf = (...chain: WorkspaceCapture[]) =>
  Promise.all(chain.map(({ bundle }) => Bun.file(bundle.path).bytes()));

const workspaceOf = ({ gitCommit, remoteBase }: WorkspaceCapture) => ({
  gitCommit,
  ...(remoteBase && { remoteBase }),
});

/** A remote with two commits, checked out by a session. */
async function session(): Promise<{ older: string; base: string }> {
  const older = await commit("a.txt", "a\n");
  const base = await commit("b.txt", "b\n");
  return { older, base };
}

/** Three captures, each on the one before; the last changed nothing. */
async function chainOf(remote: string | undefined) {
  await commit("b.txt", "b, then local\n");
  const first = await capture(remote);
  await commit("b.txt", "b, then more\n");
  const second = await capture(remote, first);
  const third = await capture(remote, first, second);
  expect([second, third].map(({ bundle }) => bundle.incremental)).toEqual([
    true,
    true,
  ]);
  return { bundles: await bytesOf(first, second, third), last: third };
}

test("a session that committed nothing opens", async () => {
  const { base } = await session();
  const only = await capture(base);
  expect(only.remoteBase?.needs).toEqual([base]);
  const opened = await openBundles(await bytesOf(only), workspaceOf(only));
  expect(opened.problems).toEqual([]);
  expect(opened.heads).toContain("refs/checkpoint/worktree");
}, 60_000);

test("bundles that lack other commits than the manifest needs are refused", async () => {
  const { older, base } = await session();
  const light = await capture(base);
  const bundles = await bytesOf(light);
  const { gitCommit } = light;
  for (const needs of [[], [older], [base, older]]) {
    const { problems } = await openBundles(bundles, {
      gitCommit,
      remoteBase: { commits: [base], needs },
    });
    expect(problems).toContain(
      `the bundles lack the commits [${base}], the manifest needs [${[...needs].sort().join(" ")}]`,
    );
  }
  const unnamed = await openBundles(bundles, { gitCommit });
  expect(unnamed.problems).toHaveLength(2);
}, 60_000);

test("a chain opens whole, and is refused without its first bundle, at another commit or as no bundle", async () => {
  const { base } = await session();
  const { bundles, last } = await chainOf(base);
  const workspace = workspaceOf(last);
  const opens = async (...given: Parameters<typeof openBundles>) =>
    (await openBundles(...given)).problems.length === 0;
  expect(await opens(bundles, workspace)).toBe(true);
  expect(await opens(bundles.slice(1), workspace)).toBe(false);
  expect(await opens(bundles, { ...workspace, gitCommit: base })).toBe(false);
  expect(await opens([new TextEncoder().encode("text")], workspace)).toBe(
    false,
  );
}, 60_000);

test("a manifest that names no remote base needs bundles that lack nothing", async () => {
  await session();
  const { bundles, last } = await chainOf(undefined);
  const workspace = workspaceOf(last);
  expect(workspace).not.toHaveProperty("remoteBase");
  expect((await openBundles(bundles, workspace)).problems).toEqual([]);
  expect(
    (await openBundles(bundles.slice(1), workspace)).problems,
  ).toHaveLength(2);
}, 60_000);
