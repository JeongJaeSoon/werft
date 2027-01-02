import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { commitAll, runTestGit } from "@werft-ai/testkit/git-http";
import { placePackageDirectories } from "./package-managers.ts";
import { preparedEnvironments } from "./prepared-environment.ts";
import { packPrepared } from "./prepared-files.ts";

let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "prepared-")));
});
afterEach(() => rm(base, { recursive: true, force: true }));

/** A clone of `repositories`, each one's branch under its own remote. */
async function workspace(name: string, repositories: string[]) {
  const [root, home] = [join(base, name), join(base, `${name}-home`)];
  await mkdir(home);
  await runTestGit(["init", "--quiet", "--initial-branch", "main", root], base);
  const git = (...args: string[]) => runTestGit(args, root);
  await Bun.write(join(root, ".gitignore"), "out/\n");
  await commitAll(root, "one");
  for (const id of repositories) {
    await git("remote", "add", id, `https://github.com/o/${id}.git`);
    await git("update-ref", `refs/remotes/${id}/main`, "HEAD");
  }
  await placePackageDirectories(home, root);
  const made = () => readFile(join(root, "out/made"), "utf8").catch(() => null);
  return { root, home, git, made };
}

/** A session, and the server's answers to it for what `app` was prepared with. */
async function session(
  over: {
    sha256?: string;
    workspaceBytes?: number;
    refusal?: number;
    stored?: (file: Uint8Array) => AsyncIterable<Uint8Array>;
  } = {},
) {
  const from = await workspace("prepared", []);
  await Bun.write(join(from.root, "out/made"), "made");
  const signal = AbortSignal.timeout(30_000);
  const { file, size } = await packPrepared({ ...from, signal });
  const bytes = await new Response(file.open() as never).bytes();
  const to = await workspace("session", ["app", "docs"]);
  const asked: string[] = [];
  const logged: string[] = [];
  const prepared = preparedEnvironments({
    root: to.root,
    home: to.home,
    workspaceBytes: over.workspaceBytes ?? Number.POSITIVE_INFINITY,
    withinMs: over.stored === undefined ? 30_000 : 500,
    async ask(id) {
      asked.push(id);
      if (over.refusal !== undefined) {
        throw new WorkerGatewayRequestError(over.refusal, null, "", false);
      }
      const sha256 = over.sha256 ?? file.sha256;
      return id === "app"
        ? { environment: { object_key: "environments/b1/files", sha256, size } }
        : { environment: null };
    },
    objects: (scope) => ({
      stream: async (key) =>
        scope === "environments/b1/" && key === `${scope}files`
          ? (over.stored?.(bytes) ?? file.open())
          : undefined,
    }),
    log: (_, message, { reason }) =>
      void logged.push(
        reason === undefined ? message : `${message}: ${reason}`,
      ),
  });
  return { ...to, asked, logged, prepared };
}

async function* slowly(file: Uint8Array) {
  for (const byte of file) {
    yield Uint8Array.of(byte);
    await Bun.sleep(50);
  }
}
async function* half(file: Uint8Array) {
  yield file.subarray(0, file.length / 2);
  throw new Error("the connection closed");
}
async function* unended(file: Uint8Array) {
  yield file;
  throw Object.assign(new Error("Premature close"), {
    code: "ERR_STREAM_PREMATURE_CLOSE",
  });
}
async function* garbled() {
  yield Bun.zstdCompressSync(new Uint8Array(4_096).fill(7));
}

describe("what a session starts from", () => {
  test("is in place before the first command", async () => {
    const { prepared, made, logged } = await session();
    prepared.start("app");
    await prepared.beforeCommand();
    expect([logged, await made()]).toEqual([
      ["worker.prepared.unpacked"],
      "made",
    ]);
  });

  test("is an attached repository's once its branch is checked out, and once only", async () => {
    const { prepared, made, asked, logged, git } = await session();
    prepared.start("docs");
    prepared.attached("app");
    await prepared.beforeCommand();
    expect([asked, await made()]).toEqual([["docs"], null]);
    await git("checkout", "--quiet", "-b", "work", "--track", "app/main");
    await prepared.beforeCommand();
    await prepared.beforeCommand();
    expect([asked, logged, await made()]).toEqual([
      ["docs", "app"],
      ["worker.prepared.unpacked"],
      "made",
    ]);
  });

  test.each([
    ["it is not what was kept", { sha256: "0".repeat(64) }, "not_unpacked"],
    ["the workspace has no room", { workspaceBytes: 4096 }, "no_room"],
    ["the server cannot say", { refusal: 500 }, "not_unpacked"],
    ["the store takes too long", { stored: slowly }, "not_unpacked"],
    ["the store breaks off", { stored: half }, "not_unpacked"],
    ["the store never ends its answer", { stored: unended }, "not_unpacked"],
    ["the file is no archive", { stored: garbled }, "not_unpacked"],
    ["the server is of before", { refusal: 404 }, null],
  ] as const)(
    "is nothing where %s, and the command runs",
    async (_, over, line) => {
      const { prepared, made, logged, root } = await session(over);
      prepared.start("app");
      await prepared.beforeCommand();
      expect(await made()).toBe(null);
      expect(logged.map((told) => told.split(":")[0])).toEqual(
        line === null ? [] : [`worker.prepared.${line}`],
      );
      const left = await readdir(join(root, ".git"));
      expect(left.filter((name) => name.includes("prepared"))).toEqual([]);
    },
  );
});
