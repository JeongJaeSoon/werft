import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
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
  from: Pick<Awaited<ReturnType<typeof prepared>>, "file" | "size">,
  over: Partial<Parameters<typeof unpackPrepared>[0]> = {},
) {
  await unpackPrepared({
    ...to,
    body: from.file.open(),
    sha256: from.file.sha256,
    size: from.size,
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

  test("are left where they are once the time for them is over", async () => {
    const from = await prepared();
    const to = await worker("session");
    const over = AbortSignal.timeout(30_000);
    over.throwIfAborted = () => {
      throw new Error("out of time");
    };
    await expect(unpack(to, from, { signal: over })).rejects.toThrow(
      "out of time",
    );
    expect(await read(join(to.root, "dist/app.js"))).toBeNull();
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

  test("change nothing when they are more than was said", async () => {
    const from = await prepared();
    const to = await worker("session");
    await expect(unpack(to, from, { size: 10_000 })).rejects.toThrow(
      "too large",
    );
    expect(await read(join(to.root, "dist/app.js"))).toBe(null);
  });

  test("are listed in a file of their own, not where a command's link leads", async () => {
    const { root, home } = await worker("prepared");
    const elsewhere = join(base, "elsewhere");
    await write(elsewhere, "as it was");
    await symlink(elsewhere, join(root, ".git/werft-prepared.json"));
    await packPrepared({ root, home, signal });
    expect(await read(elsewhere)).toBe("as it was");
  });
});

describe("a list a command wrote", () => {
  const PACKAGES = "werft-packages-abc123";

  /** What is stored when the commands made all of it, links among it. */
  async function stored(
    list: unknown,
    links: Record<string, string> = {},
    text = JSON.stringify(list),
  ) {
    const made = join(base, "made");
    await write(join(made, "dist/app.js"), "built");
    for (const path of ["hook", "link/hook", "packages/up/hooks/hook"]) {
      await write(join(made, path), "theirs");
    }
    for (const [path, to] of Object.entries(links)) {
      await rm(join(made, path), { recursive: true, force: true });
      await mkdir(dirname(join(made, path)), { recursive: true });
      await symlink(to, join(made, path));
    }
    if (!(".git/werft-prepared.json" in links)) {
      await write(join(made, ".git/werft-prepared.json"), text);
    }
    const tar = Bun.spawnSync(["tar", "-cf", "-", "-C", made, "."]).stdout;
    const bytes = Bun.zstdCompressSync(tar);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    return {
      body: (async function* () {
        yield bytes;
      })(),
      sha256,
      size: tar.byteLength,
    };
  }
  async function unpacked(of: Awaited<ReturnType<typeof stored>>) {
    const to = await worker("session");
    await symlink(".git/hooks", join(to.root, "link"));
    await symlink("../.git", join(to.root, "packages/up"));
    const scratch = (await workerScratch(to.root, "prepared")) as string;
    const error = await unpackPrepared({
      ...to,
      ...of,
      first: true,
      scratch,
      signal,
    }).then(
      () => null,
      (reason: Error) => reason.message,
    );
    const { root } = to;
    return {
      error,
      moved: await read(join(root, "dist/app.js")),
      hooks: await readdir(join(root, ".git/hooks")),
      git: await readdir(join(root, ".git")),
      outside: await read(join(base, "hook")),
    };
  }
  /** The first of them could go in place. */
  const list = (path: unknown, packages: unknown = PACKAGES) => ({
    packages,
    paths: ["dist", path],
  });

  test("puts its files in place where each is the workspace's own", async () => {
    const { error, moved } = await unpacked(
      await stored(list("hook", PACKAGES)),
    );
    expect([error, moved]).toEqual([null, "built"]);
  });

  test.each([
    ["a path that leads out", list("../hook")],
    ["a path through itself", list("dist/../hook")],
    ["a path from the root", list("/hook")],
    ["no path at all", list("")],
    ["what is no path", list(7)],
    ["git's own folder", list(".git")],
    ["a hook of git's", list(".git/hooks/post-commit")],
    ["a module's git folder, in capitals", list("packages/a/.GIT/config")],
    ["packages of no such name", list("hook", "..")],
    ["packages that are git's", list("hook", "hooks")],
    ["packages deeper in", list("hook", `${PACKAGES}/../hooks`)],
    ["no paths", { packages: PACKAGES }],
    ["nothing", null],
  ])("moves nothing where it names %s", async (_, named) => {
    const before = await worker("fresh");
    const { error, moved, hooks, outside } = await unpacked(
      await stored(named),
    );
    expect(error).not.toBeNull();
    expect([moved, outside]).toEqual([null, null]);
    expect(hooks).toEqual(await readdir(join(before.root, ".git/hooks")));
  });

  test.each([
    ["into a folder the workspace has as a link", list("link/hook"), {}],
    ["through a link up to git's", list("packages/up/hooks/hook"), {}],
    ["out of a folder that is a link", list("out/hook"), { out: "." }],
    [
      "out of packages that are a link",
      list("hook"),
      { [`.git/${PACKAGES}`]: "../dist" },
    ],
    [
      "by a list that is a link",
      list("hook"),
      { ".git/werft-prepared.json": "/dev/zero" },
    ],
    ["by a list behind a link", list("hook"), { ".git": "dist" }],
  ] as [string, unknown, Record<string, string>][])(
    "moves nothing %s",
    async (_, named, links) => {
      const { error, moved, hooks } = await unpacked(
        await stored(named, links),
      );
      expect(error).not.toBeNull();
      expect(moved).toBeNull();
      expect(hooks).not.toContain("hook");
    },
  );

  test("is read no further than a list may be long", async () => {
    const long = JSON.stringify(list("hook")) + " ".repeat(9 * 1024 * 1024);
    const { error, moved } = await unpacked(await stored(null, {}, long));
    expect([error, moved]).toEqual([
      "The prepared files' list is not one: its file",
      null,
    ]);
  });
});
