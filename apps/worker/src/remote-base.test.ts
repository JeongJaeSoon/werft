import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceRepository } from "@werft-ai/contracts";
import { isolatedGit } from "@werft-ai/testkit/git";
import { startGitHttpServer } from "@werft-ai/testkit/git-http";
import {
  type RepositoryAccess,
  remoteHolds,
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
    descriptor: { repository },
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
  const holds = (...asked: string[]) =>
    remoteHolds(
      {
        descriptor: { repository: { id: "sample-app", branch: "main", url } },
        repositoryTransport: null,
      },
      asked,
      new AbortController().signal,
    );

  const [below = "", , tip = ""] = commits;
  expect(await holds(tip, below)).toBe(true);
  expect(await holds(tip, "a".repeat(40))).toBe(false);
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
