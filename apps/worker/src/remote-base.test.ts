import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceRepository } from "@werft-ai/contracts";
import { isolatedGit } from "@werft-ai/testkit/git";
import { startGitHttpServer } from "@werft-ai/testkit/git-http";
import {
  fetchObjects,
  fetchRemoteBases,
  goneFromRemote,
  objectsFailure,
  RemoteBaseUnreachable,
  type RepositoryAccess,
  repositoryGit,
} from "./remote-base.ts";

let into: string;

beforeEach(async () => {
  into = await mkdtemp(join(tmpdir(), "94s-3596-remote-base-"));
});

afterEach(async () => {
  await rm(into, { force: true, recursive: true });
});

/** The environment a git of `repositoryGit` runs in, as its own child sees it. */
async function environmentOf(
  repository: WorkspaceRepository,
  network: boolean,
) {
  const access: RepositoryAccess = {
    repository,
    repositoryTransport: () => "http://127.0.0.1:1",
  };
  const { git } = repositoryGit(access, into, new AbortController().signal);
  const ran = await git(["-c", "alias.environment=!env", "environment"], {
    network,
  });
  expect(ran.code).toBe(0);
  return new Map(
    ran.stdout.split("\n").map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }),
  );
}

test("a server that gives no commit by its id still holds one below the branch's tip", async () => {
  await using stack = new AsyncDisposableStack();
  const server = await startGitHttpServer({
    intercept(request) {
      request.headers.delete("git-protocol");
      return undefined;
    },
  });
  stack.defer(() => server.stop());
  const git = isolatedGit(() => into);
  await git(into, "init", "--quiet", "--initial-branch=main");
  const commits: string[] = [];
  for (const at of ["one", "two", "three"]) {
    await git(into, "commit", "--quiet", "--allow-empty", "-m", at);
    commits.push((await git(into, "rev-parse", "HEAD")).trim());
  }
  await git(into, "clone", "--quiet", "--bare", ".", `${server.root}/app.git`);
  const url = `${server.origin}/app.git`;
  const gone = (...commits: string[]) =>
    goneFromRemote(
      [{ access: { repository: { url }, repositoryTransport: null }, commits }],
      new AbortController().signal,
    );

  const [below = "", , tip = ""] = commits;
  const unknown = "a".repeat(40);
  expect(await gone(tip, below)).toEqual([]);
  expect(await gone(tip, unknown)).toEqual([unknown]);
});

test("an attached repository is fetched whole beside one that leaves out old contents and shares its history", async () => {
  await using stack = new AsyncDisposableStack();
  const server = await startGitHttpServer();
  stack.defer(() => server.stop());
  const git = isolatedGit(() => into);
  const work = join(into, "work");
  await git(into, "init", "--quiet", "--initial-branch=main", work);
  const commits: string[] = [];
  for (const text of ["one", "two", "three"]) {
    await writeFile(join(work, "a.txt"), text);
    await git(work, "add", "a.txt");
    await git(work, "commit", "--quiet", "-m", text);
    commits.push((await git(work, "rev-parse", "HEAD")).trim());
  }
  const [, second = "", third = ""] = commits;
  const baseOf = async (name: string, commit: string) => {
    const served = join(server.root, `${name}.git`);
    await git(into, "clone", "--quiet", "--bare", work, served);
    await git(served, "config", "uploadpack.allowFilter", "true");
    const access: RepositoryAccess = {
      repository: { url: `${server.origin}/${name}.git` },
      repositoryTransport: null,
    };
    return { access, commits: [commit] };
  };
  const target = join(into, "target.git");
  await git(into, "init", "--quiet", "--bare", target);
  const own = await baseOf("own", third);
  const fork = await baseOf("fork", second);
  const missingOf = async (commit: string) =>
    (
      await git(target, "rev-list", "--objects", "--missing=print", commit)
    ).match(/^\?/gm)?.length ?? 0;

  await fetchRemoteBases(
    [
      { ...own, contentsOnDemand: true },
      { ...fork, access: { ...fork.access, attachedId: "fork" } },
    ],
    target,
    new AbortController().signal,
  );

  expect(await missingOf(second)).toBe(0);
  expect(await missingOf(third)).toBe(0);
});

describe("contents downloaded by their ids", () => {
  const FILE_BYTES = 200_000;

  /** One file's contents asked of a server that answers POST as `stall` says. */
  async function fetchOne(bounds: { deadlineMs: number; maxBytes: number }) {
    let stall = false;
    const server = await startGitHttpServer({
      intercept: ({ method }) =>
        stall && method === "POST"
          ? new Promise<Response>(() => {})
          : undefined,
    });
    const git = isolatedGit(() => into);
    const served = join(server.root, "app.git");
    const work = join(into, "work");
    try {
      await git(into, "init", "--quiet", "--bare", served);
      await git(served, "config", "uploadpack.allowAnySHA1InWant", "true");
      await git(into, "init", "--quiet", work);
      await writeFile(join(work, "a.bin"), randomBytes(FILE_BYTES));
      await git(work, "add", "a.bin");
      await git(work, "commit", "--quiet", "-m", "one");
      await git(work, "push", "--quiet", served, "HEAD:main");
      const id = (await git(work, "rev-parse", "HEAD:a.bin")).trim();
      const target = join(into, "target.git");
      await git(into, "init", "--quiet", "--bare", target);
      const access: RepositoryAccess = {
        repository: { url: `${server.origin}/app.git` },
        repositoryTransport: null,
      };
      stall = bounds.deadlineMs < 1_000;
      await fetchObjects(
        access,
        target,
        [id],
        new AbortController().signal,
        bounds,
      );
      return (await git(target, "cat-file", "-s", id)).trim();
    } finally {
      await server.stop();
    }
  }

  test("arrive", async () => {
    expect(await fetchOne({ deadlineMs: 30_000, maxBytes: 1_000_000 })).toBe(
      String(FILE_BYTES),
    );
  });

  test("are not waited for past the deadline, which is no fault of their size", async () => {
    await expect(
      fetchOne({ deadlineMs: 700, maxBytes: 1_000_000 }),
    ).rejects.toThrow(/^The repository did not answer: .*700ms deadline/s);
  });

  // Nowhere else is the size held to anything.
  test.skipIf(process.platform !== "linux")(
    "stop at the bytes they may take, which is no silence of the repository's",
    async () => {
      await expect(
        fetchOne({ deadlineMs: 30_000, maxBytes: 100_000 }),
      ).rejects.toThrow("contents to download are over 100000 bytes");
    },
  );

  test("fail with the disk's word where it is full, and not as if nobody answered", () => {
    const full =
      "fatal: write error: No space left on device\nfatal: fetch-pack: invalid index-pack output";
    expect(objectsFailure(full).message).toStartWith(
      "The disk has no room for what the repository sent: fatal: write error",
    );
    expect(objectsFailure("fatal: early EOF")).toBeInstanceOf(
      RemoteBaseUnreachable,
    );
    expect(objectsFailure("upload-pack: not our ref 12")).toMatchObject({
      gone: true,
    });
    expect(
      objectsFailure("The requested URL returned error: 403"),
    ).toMatchObject({ gone: false });
  });
});

// Booleans only: a failure must not print an environment.
describe("a git in the worker's own repository", () => {
  const repository = { id: "sample-app", branch: "main" };

  test("holds the remote's credential only while it reaches the remote", async () => {
    const password = crypto.randomUUID();
    const url = new URL("https://repository.invalid/app.git");
    url.username = "session";
    url.password = password;
    const named = { ...repository, url: url.href };

    const reaching = await environmentOf(named, true);
    const local = await environmentOf(named, false);

    expect(reaching.get("WORKER_GIT_PASSWORD") === password).toBe(true);
    expect([...local.values()].some((value) => value.includes(password))).toBe(
      false,
    );
    expect(local.get("GIT_ALLOW_PROTOCOL")).toBe("file");
  });

  test("is let through to the repository relay only while it reaches the remote", async () => {
    const routed = {
      ...repository,
      url: "https://repository.invalid/app.git",
      access: { kind: "egress_token" as const, token: crypto.randomUUID() },
    };

    const reaching = await environmentOf(routed, true);
    const local = await environmentOf(routed, false);

    expect(reaching.get("GIT_ALLOW_PROTOCOL")).toBe("http");
    expect(local.get("GIT_ALLOW_PROTOCOL")).toBe("file");
  });
});
