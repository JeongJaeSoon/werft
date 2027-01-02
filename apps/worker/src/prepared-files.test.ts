import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runTestGit } from "@werft-ai/testkit/git-http";
import { placePackageDirectories } from "./package-managers.ts";
import { packPrepared, unpackPrepared } from "./prepared-files.ts";
import { workerScratch } from "./workspace.ts";

let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "prepared-files-")));
});
afterEach(() => rm(base, { recursive: true, force: true }));

const signal = AbortSignal.timeout(30_000);
const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const read = (path: string) => readFile(path, "utf8").catch(() => null);

/** A worker's two folders, with a repository that ignores what it builds. */
async function worker(name: string) {
  const [root, home] = [join(base, name, "work"), join(base, name, "home")];
  await mkdir(root, { recursive: true });
  await mkdir(home);
  await runTestGit(["init", "--quiet", root], base);
  await write(join(root, ".gitignore"), "node_modules/\ndist/\n.env*\n*.log\n");
  await write(join(root, "packages/a/index.js"), "tracked");
  await runTestGit(["add", "-A"], root);
  await placePackageDirectories(home, root);
  return { root, home };
}

async function prepared() {
  const from = await worker("prepared");
  const { root, home } = from;
  await write(join(root, "node_modules/left-pad/index.js"), "pad");
  await write(join(root, "node_modules/.env.sample/index.js"), "a package's");
  await write(join(root, "packages/a/node_modules/b/index.js"), "b");
  await write(join(root, "dist/app.js"), "built");
  await write(join(root, "dist/.env"), "COPIED=1");
  await write(join(root, "dist/build.log"), "printed");
  await write(join(root, ".env"), "MADE=1");
  await write(join(root, "npm-debug.log"), "printed");
  await write(join(root, "untracked.txt"), "not ignored");
  await write(join(home, ".cache/uv/wheel"), "wheel");
  await write(join(home, ".cache/tmp/half"), "half");
  await write(join(home, ".npm/_logs/run"), "run");
  await write(join(home, "go/pkg/mod/m.go"), "package m");
  await write(join(home, ".npmrc"), "registry=somewhere");
  return { ...from, ...(await packPrepared({ root, home, signal })) };
}

async function unpack(
  to: { root: string; home: string },
  from: Pick<Awaited<ReturnType<typeof prepared>>, "file">,
  over: Partial<Parameters<typeof unpackPrepared>[0]> = {},
) {
  await unpackPrepared({
    ...to,
    body: from.file.open(),
    sha256: from.file.sha256,
    first: true,
    scratch: (await workerScratch(to.root, "prepared")) as string,
    signal,
    ...over,
  });
}

describe("a preparation's files", () => {
  test("put a session where the commands left off, without settings files, logs or the configuration", async () => {
    const from = await prepared();
    const to = await worker("session");
    await unpack(to, from);
    const { root, home } = to;
    for (const [path, text] of [
      [join(root, "node_modules/left-pad/index.js"), "pad"],
      [join(root, "node_modules/.env.sample/index.js"), "a package's"],
      [join(root, "packages/a/node_modules/b/index.js"), "b"],
      [join(root, "dist/app.js"), "built"],
      [join(home, ".cache/uv/wheel"), "wheel"],
      [join(home, "go/pkg/mod/m.go"), "package m"],
      [join(root, "dist/.env"), null],
      [join(root, "dist/build.log"), null],
      [join(root, ".env"), null],
      [join(root, "npm-debug.log"), null],
      [join(root, "untracked.txt"), null],
      [join(home, ".cache/tmp/half"), null],
      [join(home, ".npm/_logs/run"), null],
      [join(home, ".npmrc"), null],
    ] as const) {
      expect([path, await read(path)]).toEqual([path, text]);
    }
    expect(from.size).toBeGreaterThan(from.file.bytes);
  });

  test("are found under the folder they were made in, which installed programs name", async () => {
    const from = await prepared();
    const made = dirname(await readlink(join(from.home, ".cache")));
    const to = await worker("session");
    await unpack(to, from);
    const same = join(to.root, made.slice(from.root.length));
    expect(await realpath(join(to.home, ".cache"))).toBe(join(same, ".cache"));
    // A second repository's are beside the first's, and both are found.
    const second = await worker("second");
    await write(join(second.home, ".cache/pip/wheel"), "second");
    // Go leaves its modules read-only.
    const module = join(second.home, "go/pkg/mod/b@v1");
    await write(join(module, "b.go"), "package b");
    await chmod(module, 0o555);
    await unpack(to, await packPrepared({ ...second, signal }), {
      first: false,
    });
    expect(await read(join(to.home, ".cache/pip/wheel"))).toBe("second");
    expect(await read(join(to.home, ".cache/uv/wheel"))).toBe("wheel");
    const kept = join(to.home, "go/pkg/mod/b@v1");
    expect(await read(join(kept, "b.go"))).toBe("package b");
    expect((await lstat(kept)).mode & 0o777).toBe(0o555);
    for (const path of [module, kept]) await chmod(path, 0o755);
  });

  test("leave what the workspace holds as it is", async () => {
    const from = await prepared();
    const to = await worker("session");
    const mine = join(to.root, "node_modules/mine/index.js");
    await write(mine, "mine");
    await write(join(to.home, ".cache/uv/wheel"), "mine");
    await unpack(to, from);
    expect(await read(mine)).toBe("mine");
    expect(await read(join(to.root, "node_modules/left-pad/index.js"))).toBe(
      null,
    );
    expect(await read(join(to.home, ".cache/uv/wheel"))).toBe("mine");
  });

  test("change nothing when they are not the ones that were kept", async () => {
    const from = await prepared();
    const to = await worker("session");
    await expect(unpack(to, from, { sha256: "0".repeat(64) })).rejects.toThrow(
      "not the ones that were kept",
    );
    expect(await read(join(to.root, "dist/app.js"))).toBe(null);
    expect(await read(join(to.home, ".cache/uv/wheel"))).toBe(null);
  });
});
