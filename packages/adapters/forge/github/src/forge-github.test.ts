import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type GitHubAppRole,
} from "@werft-ai/contracts";
import {
  type CatalogRepository,
  createGitHubConnectionResolver,
  createGitHubGate,
  createGitHubWebhookDeliveries,
  ForgeCredentialError,
  GitHubAppCheckError,
  type GitHubAppCredential,
  GitHubCallError,
  type GitHubConnectionSource,
  GitHubPermissionError,
  type RepoRef,
  RepositoryReplacedError,
  type SessionCatalog,
} from "@werft-ai/platform";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import {
  connectionsOf,
  createAppBotUsers,
  createGitHubAppDirectory,
  createGitHubConnection,
  createRegisteredGitHubConnections,
  REFRESH_BEFORE_EXPIRY_MS,
} from "./forge-github.ts";

import { createInstallationCredentials } from "./installation-credentials.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString();
const publicKey = keys.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const repo = { owner: "acme", name: "app" };
const READ = { contents: "read" } as const;
const WRITE = { contents: "write" } as const;
// Below the ephemeral range and never listened on. A port a stopped listener
// freed can be handed to the next listener of this process, and a connection
// it accepts is not a refusal.
const REFUSING_PORT = 1;

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub({ appId: 101, publicKey });
  await github.createRepository("acme", "app", { "README.md": "hello\n" });
  await github.createRepository("acme", "other", { "README.md": "no\n" });
});
afterAll(async () => {
  await github.stop();
});

function appConnection(
  options: {
    now?: () => Date;
    apiBase?: string;
    numbered?: (repo: Required<RepoRef>) => void;
    fetch?: typeof fetch;
    /** The console's App, which looks each repository's installation up. */
    console?: boolean;
  } = {},
) {
  const warnings: Array<Record<string, unknown>> = [];
  const connection = createGitHubConnection({
    apiBase: options.apiBase ?? github.origin,
    credentials: {
      kind: "app",
      appId: 101,
      ...(options.console ? {} : { installationId: 1 }),
      privateKey,
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.numbered === undefined ? {} : { numbered: options.numbered }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    retryAfterBaseMs: 1,
    paced: false,
    logger: {
      warn: (message: string, fields?: Record<string, unknown>) =>
        warnings.push({ message, ...fields }),
    },
  });
  return { connection, warnings };
}

async function clone(url: string, authorization: string) {
  const dir = await mkdtemp(join(tmpdir(), "forge-clone-"));
  try {
    const child = Bun.spawn(
      [
        "git",
        "-c",
        `http.extraHeader=Authorization: ${authorization}`,
        "clone",
        "--quiet",
        url,
        join(dir, "checkout"),
      ],
      {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: dir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        stderr: "pipe",
      },
    );
    const code = await child.exited;
    if (code !== 0) return null;
    return await Bun.file(join(dir, "checkout", "README.md")).text();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

const basic = (username: string, password: string) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

describe("a GitHub App connection", () => {
  test("asks for a token scoped to the one repository and the permissions named, with a JWT the App signed", async () => {
    const before = github.tokenRequests.length;
    const started = Math.floor(Date.now() / 1000);
    const { connection } = appConnection();
    expect(connection).toMatchObject({
      kind: "app",
      appId: 101,
      githubCom: false,
    });
    const { credential, fresh } = await connection.credential(
      repo,
      READ,
      "session",
    );
    expect(fresh).toBe(true);
    const [asked] = github.tokenRequests.slice(before);
    expect(github.tokenRequests.length - before).toBe(1);
    expect(asked).toMatchObject({
      installationId: 1,
      status: 201,
      body: { repositories: ["app"], permissions: { contents: "read" } },
      jwt: { iss: "101" },
    });
    const jwt = asked?.jwt;
    if (!jwt) throw new Error("no JWT");
    // Back-dated against clock skew, and inside GitHub's 10-minute cap.
    expect(jwt.iat).toBeLessThan(started);
    expect(jwt.exp - jwt.iat).toBeLessThanOrEqual(600);
    expect(credential.username).toBe("x-access-token");
    expect(credential.expiresAt).toBeInstanceOf(Date);

    // The token clones that repository, and no other.
    const authorization = basic(credential.username, credential.password);
    expect(await clone(`${github.origin}/acme/app.git`, authorization)).toBe(
      "hello\n",
    );
    expect(await clone(`${github.origin}/acme/other.git`, authorization)).toBe(
      null,
    );
  });

  test("keeps a token per repository, permission set and use, and re-issues it ten minutes before it expires", async () => {
    let offset = 0;
    const { connection } = appConnection({
      now: () => new Date(Date.now() + offset),
    });
    const before = github.tokenRequests.length;
    const first = await connection.credential(repo, READ, "session");
    const cached = await connection.credential(repo, READ, "session");
    expect(cached.credential.password).toBe(first.credential.password);
    expect(cached.fresh).toBe(false);
    expect(github.tokenRequests.length - before).toBe(1);

    const expiresAt = first.credential.expiresAt?.getTime() ?? 0;
    offset = expiresAt - REFRESH_BEFORE_EXPIRY_MS - Date.now() - 5_000;
    expect(
      (await connection.credential(repo, READ, "session")).credential.password,
    ).toBe(first.credential.password);
    offset = expiresAt - REFRESH_BEFORE_EXPIRY_MS - Date.now() + 1_000;
    const second = await connection.credential(repo, READ, "session");
    expect(second.credential.password).not.toBe(first.credential.password);
    expect(second.fresh).toBe(true);
    expect(github.tokenRequests.length - before).toBe(2);

    // Write access is its own token, asked with contents:write.
    await connection.credential(repo, WRITE, "session");
    expect(github.tokenRequests.at(-1)?.body).toEqual({
      repositories: ["app"],
      permissions: { contents: "write" },
    });
    expect(github.tokenRequests.length - before).toBe(3);

    // The same permissions in another order are the same token.
    offset = 0;
    await connection.credential(
      repo,
      { pull_requests: "write", contents: "read" },
      "session",
    );
    await connection.credential(
      repo,
      { contents: "read", pull_requests: "write" },
      "session",
    );
    expect(github.tokenRequests.length - before).toBe(4);
  });

  test("a session token is cut to every repository of its bundle and no other", async () => {
    await github.createRepository("acme", "outside", { "README.md": "out\n" });
    const { connection } = appConnection();
    const issue = connection.sessionCredential;
    if (issue === undefined) throw new Error("no session credential");
    const before = github.tokenRequests.length;
    const { credential } = await issue(
      [repo, { owner: "acme", name: "other" }],
      READ,
    );
    expect(github.tokenRequests.slice(before)).toMatchObject([
      { body: { repositories: ["app", "other"], permissions: READ } },
    ]);
    const authorization = basic(credential.username, credential.password);
    expect(await clone(`${github.origin}/acme/app.git`, authorization)).toBe(
      "hello\n",
    );
    expect(await clone(`${github.origin}/acme/other.git`, authorization)).toBe(
      "no\n",
    );
    expect(
      await clone(`${github.origin}/acme/outside.git`, authorization),
    ).toBe(null);
  });

  test("a token is for the repository GitHub numbers as the catalog does, and none is handed out for another under its name", async () => {
    const numbers: Required<RepoRef>[] = [];
    const { connection } = appConnection({
      numbered: (found) => numbers.push(found),
    });
    const other = { owner: "acme", name: "other" };
    const issue = connection.sessionCredential;
    if (issue === undefined) throw new Error("no session credential");
    await issue([repo, other], READ);
    const [app, second] = numbers;
    if (app === undefined || second === undefined) throw new Error("no number");
    expect(numbers.map(({ name }) => name)).toEqual(["app", "other"]);
    expect(app.githubId).not.toBe(second.githubId);

    expect((await connection.credential(app, READ, "session")).fresh).toBe(
      true,
    );
    // The number of what was deleted under the name, or renamed away from it.
    const gone = { ...repo, githubId: second.githubId };
    const shared = appConnection({ console: true }).connection;
    for (const [ask, ownApp] of [
      [() => connection.credential(gone, READ, "session"), true],
      [() => issue([other, gone], READ), true],
      [() => shared.credential(gone, READ, "session"), false],
    ] as const) {
      const refused: unknown = await (ask() as Promise<unknown>).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(RepositoryReplacedError);
      expect(refused).toMatchObject({
        repositories: ["acme/app"],
        noAccess: true,
        ownApp,
      });
    }
    // Only what was asked for without a number is told.
    expect(numbers.length).toBe(2);
  });

  test("a token is asked for once, by the name and then by the number GitHub told, and no other number gets it", async () => {
    const numbers: Required<RepoRef>[] = [];
    const { connection } = appConnection({
      numbered: (found) => numbers.push(found),
    });
    const before = github.tokenRequests.length;
    const asked = () => github.tokenRequests.length - before;
    const first = await connection.credential(repo, READ, "session");
    const [app] = numbers;
    if (app === undefined) throw new Error("no number");
    const again = await connection.credential(app, READ, "session");
    expect(again.fresh).toBe(false);
    expect(again.credential).toBe(first.credential);
    expect(asked()).toBe(1);
    // Another use or permission of it is a token of its own, as before.
    expect((await connection.credential(app, WRITE, "session")).fresh).toBe(
      true,
    );
    expect(asked()).toBe(2);
    await expect(
      connection.credential(
        { ...repo, githubId: app.githubId + 1 },
        READ,
        "session",
      ),
    ).rejects.toBeInstanceOf(RepositoryReplacedError);
    expect(asked()).toBe(3);

    // Each of a bundle by its own number.
    const other = { owner: "acme", name: "other" };
    const issue = connection.sessionCredential;
    if (issue === undefined) throw new Error("no session credential");
    const bundle = await issue([app, other], READ);
    const second = numbers.at(-1);
    if (second?.name !== "other") throw new Error("no number");
    const held = await issue([second, app], READ);
    expect(held.fresh).toBe(false);
    expect(held.credential).toBe(bundle.credential);
    expect(asked()).toBe(4);
    await expect(
      issue(
        [
          { ...repo, githubId: second.githubId },
          { ...other, githubId: app.githubId },
        ],
        READ,
      ),
    ).rejects.toBeInstanceOf(RepositoryReplacedError);
  });

  test("a repository renamed on GitHub keeps its token under the name it is registered with, and is numbered by it", async () => {
    const was = { owner: "acme", name: "before" };
    // GitHub follows the rename and answers with the name it has now.
    const answered = (ids: Record<string, number>) => {
      const fetched: typeof fetch = Object.assign(
        async (...[input, init]: Parameters<typeof fetch>) => {
          const answer = await fetch(input, init);
          const { pathname } = new URL(new Request(input).url);
          if (!pathname.endsWith("/access_tokens")) return answer;
          return Response.json(
            {
              ...((await answer.json()) as object),
              repositories: Object.entries(ids).map(([name, id]) => ({
                id,
                name,
              })),
            },
            { status: 201 },
          );
        },
        { preconnect: fetch.preconnect },
      );
      return fetched;
    };
    await github.createRepository("acme", "before", { "README.md": "b\n" });
    const numbers: Required<RepoRef>[] = [];
    const single = appConnection({
      fetch: answered({ after: 41 }),
      numbered: (found) => numbers.push(found),
    }).connection;
    await single.credential(was, READ, "session");
    expect(numbers).toEqual([{ ...was, githubId: 41 }]);
    await single.credential({ ...was, githubId: 41 }, READ, "session");
    await expect(
      single.credential({ ...was, githubId: 40 }, READ, "session"),
    ).rejects.toBeInstanceOf(RepositoryReplacedError);

    const both = appConnection({
      fetch: answered({ after: 41, app: 50 }),
      numbered: (found) => numbers.push(found),
    }).connection;
    await both.sessionCredential?.([{ ...was, githubId: 41 }, repo], READ);
    // Of two, the one without a name in the answer stays without a number.
    await both.sessionCredential?.([was, repo], READ);
    const one = appConnection({
      fetch: answered({ after: 41 }),
      numbered: (found) => numbers.push(found),
    }).connection;
    await one.sessionCredential?.([was, repo], READ);
    expect(numbers.slice(1)).toEqual([
      { ...repo, githubId: 50 },
      { ...repo, githubId: 50 },
    ]);
  });

  test("a session token is cached for its whole bundle: a smaller bundle with the same permissions asks anew", async () => {
    const { connection } = appConnection();
    const issue = connection.sessionCredential;
    if (issue === undefined) throw new Error("no session credential");
    const before = github.tokenRequests.length;
    const wide = await issue([repo, { owner: "acme", name: "other" }], READ);
    const narrow = await issue([repo], READ);
    expect(narrow.fresh).toBe(true);
    expect(narrow.credential.password).not.toBe(wide.credential.password);
    expect(
      github.tokenRequests.slice(before).map(({ body }) => body),
    ).toMatchObject([
      { repositories: ["app", "other"] },
      { repositories: ["app"] },
    ]);
  });

  test("a named installation issues tokens for its own account's repositories only", async () => {
    const fake = await startFakeGitHub({
      appId: 101,
      publicKey,
      installedOn: ["acme/app", "acme/docs"],
    });
    try {
      for (const [owner, name] of [
        ["acme", "app"],
        ["acme", "docs"],
        ["elsewhere", "docs"],
      ] as const) {
        await fake.createRepository(owner, name, { "README.md": owner });
      }
      const { connection } = appConnection({ apiBase: fake.origin });
      const elsewhere = { owner: "elsewhere", name: "docs" };
      await expect(
        connection.credential(elsewhere, READ, "session"),
      ).rejects.toBeInstanceOf(ForgeCredentialError);
      await expect(
        connection.sessionCredential?.([repo, elsewhere], READ),
      ).rejects.toBeInstanceOf(ForgeCredentialError);
      expect(fake.tokenRequests).toEqual([]);

      // GitHub's logins have no case.
      await connection.sessionCredential?.(
        [repo, { owner: "Acme", name: "docs" }],
        READ,
      );
      expect(fake.tokenRequests).toMatchObject([
        { installationId: 1, body: { repositories: ["app", "docs"] } },
      ]);
    } finally {
      await fake.stop();
    }
  });

  test("a repository under another installation than the named one gets no token, and the log says so", async () => {
    const fake = await startFakeGitHub({
      appId: 101,
      installationId: 2,
      publicKey,
    });
    try {
      await fake.createRepository("acme", "app", { "README.md": "hello\n" });
      const { connection, warnings } = appConnection({ apiBase: fake.origin });
      await expect(
        connection.credential(repo, READ, "session"),
      ).rejects.toBeInstanceOf(ForgeCredentialError);
      expect(fake.tokenRequests).toEqual([]);
      expect(warnings).toEqual([
        {
          message:
            "GitHub token refused: the installation set for the connection does not cover the repository",
          repository: "acme/app",
        },
      ]);
    } finally {
      await fake.stop();
    }
  });

  test("concurrent asks for the same token issue it once", async () => {
    const { connection } = appConnection();
    const before = github.tokenRequests.length;
    const all = await Promise.all(
      Array.from({ length: 8 }, () =>
        connection.credential(repo, READ, "session"),
      ),
    );
    expect(new Set(all.map((c) => c.credential.password)).size).toBe(1);
    expect(all.filter((c) => c.fresh)).toHaveLength(1);
    expect(github.tokenRequests.length - before).toBe(1);
  });

  test("a release read and a session of the same repository and permissions get a token each", async () => {
    const { connection } = appConnection();
    const before = github.tokenRequests.length;
    const release = await connection.credential(
      repo,
      READ,
      "release_instructions",
    );
    const session = await connection.credential(repo, READ, "session");
    expect(release.fresh).toBe(true);
    expect(session.fresh).toBe(true);
    expect(session.credential.password).not.toBe(release.credential.password);
    expect(
      (await connection.credential(repo, READ, "release_instructions")).fresh,
    ).toBe(false);
    expect((await connection.credential(repo, READ, "session")).fresh).toBe(
      false,
    );
    expect(github.tokenRequests.length - before).toBe(2);
  });

  test("a conversation read, a release read and a session of the same repository and permissions get a token each", async () => {
    const { connection } = appConnection();
    const before = github.tokenRequests.length;
    const uses = [
      "conversation_read",
      "release_instructions",
      "session",
    ] as const;
    const first = [];
    for (const use of uses)
      first.push(await connection.credential(repo, READ, use));
    expect(first.map((issued) => issued.fresh)).toEqual([true, true, true]);
    expect(
      new Set(first.map((issued) => issued.credential.password)).size,
    ).toBe(3);
    expect(
      (await connection.credential(repo, READ, "conversation_read")).fresh,
    ).toBe(false);
    expect(github.tokenRequests.length - before).toBe(3);
  });

  test("a failing token endpoint fails the ask, naming the status and GitHub's message", async () => {
    const { connection, warnings } = appConnection();
    const before = github.tokenRequests.length;
    github.failTokens(true);
    try {
      const error = await connection.credential(repo, READ, "session").then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ForgeCredentialError);
      expect((error as Error).message).toBe(
        "GitHub installation token request failed (500)",
      );
      expect(warnings).toEqual([
        {
          message: "GitHub request failed",
          request: "installation token request",
          status: 500,
          error: "HttpError",
          github_reason: "Server Error",
        },
      ]);
      expect(github.tokenRequests.length - before).toBe(3);
    } finally {
      github.failTokens(false);
    }
    // Nothing failed is cached: the next ask issues.
    expect(
      (await connection.credential(repo, READ, "session")).credential.username,
    ).toBe("x-access-token");
  });

  test("permissions the installation does not grant are a GitHubPermissionError", async () => {
    const { connection, warnings } = appConnection();
    github.setPermissions({ contents: "read", metadata: "read" });
    try {
      const refused = await connection.credential(repo, WRITE, "session").then(
        () => null,
        (e: unknown) => e,
      );
      expect(refused).toBeInstanceOf(GitHubPermissionError);
      expect(github.tokenRequests.at(-1)?.status).toBe(422);
      expect(warnings).toMatchObject([
        { request: "installation token request", status: 422 },
      ]);
      // What it does grant is still issued.
      expect((await connection.credential(repo, READ, "session")).fresh).toBe(
        true,
      );
    } finally {
      github.setPermissions(undefined);
    }
  });

  test("a GHES API base under /api/v3 works the same", async () => {
    const before = github.tokenRequests.length;
    const { connection } = appConnection({
      apiBase: `${github.origin}/api/v3/`,
    });
    expect(connection.githubCom).toBe(false);
    const { credential } = await connection.credential(repo, READ, "session");
    expect(github.tokenRequests.length - before).toBe(1);
    expect(await connection.api(repo, credential).getRepository()).toEqual({
      id: expect.any(Number),
      defaultBranch: "main",
      private: true,
    });
  });

  test("a stop event cuts cached credentials and unsuspend issues a fresh token", async () => {
    const { connection } = appConnection();
    const first = await connection.credential(repo, WRITE, "session");
    connection.installationChanged?.(2, true);
    expect((await connection.credential(repo, WRITE, "session")).fresh).toBe(
      false,
    );

    connection.installationChanged?.(1, true);
    const before = github.tokenRequests.length;
    await expect(connection.credential(repo, WRITE, "session")).rejects.toThrow(
      "installation access changed",
    );
    expect(github.tokenRequests.length).toBe(before);

    connection.installationChanged?.(1, false);
    const next = await connection.credential(repo, WRITE, "session");
    expect(next.fresh).toBe(true);
    expect(next.credential.password).not.toBe(first.credential.password);
    expect(github.tokenRequests.length).toBe(before + 1);

    connection.installationChanged?.(1, true);
    connection.installationChanged?.(1, false);
    expect((await connection.credential(repo, WRITE, "session")).fresh).toBe(
      true,
    );
    expect(github.tokenRequests.length).toBe(before + 2);
  });

  test("a missed suspend response or deleted installation cannot reuse cached credentials", async () => {
    const fake = await startFakeGitHub({
      appId: 101,
      publicKey,
      control: true,
    });
    const { connection } = appConnection({ apiBase: fake.origin });
    const event = (action: string) =>
      fetch(`${fake.origin}/_fake/installation/event`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
    try {
      await fake.createRepository("acme", "app", { "README.md": "hello\n" });
      await connection.credential(repo, WRITE, "session");
      expect(await (await event("suspend")).json()).toEqual({
        action: "suspend",
        installation: { id: 1, app_id: 101 },
      });
      await expect(
        connection.credential(repo, WRITE, "session"),
      ).rejects.toMatchObject({
        message: "GitHub installation is suspended",
        noAccess: true,
      });
      expect(fake.tokenRequests).toHaveLength(1);

      expect((await event("unsuspend")).status).toBe(200);
      expect((await connection.credential(repo, WRITE, "session")).fresh).toBe(
        true,
      );
      expect(fake.tokenRequests).toHaveLength(2);

      expect((await event("deleted")).status).toBe(200);
      await expect(
        connection.credential(repo, WRITE, "session"),
      ).rejects.toThrow("not installed");
      expect(fake.tokenRequests).toHaveLength(2);
    } finally {
      await fake.stop();
    }
  });

  test.each(["nothing asked while suspended", "one check while suspended"])(
    "without a webhook, a suspension ends the tokens before it: %s",
    async (seen) => {
      const fake = await startFakeGitHub({
        appId: 101,
        publicKey,
        control: true,
      });
      const { connection } = appConnection({ apiBase: fake.origin });
      const event = (action: string) =>
        fetch(`${fake.origin}/_fake/installation/event`, {
          method: "POST",
          body: JSON.stringify({ action }),
        });
      try {
        await fake.createRepository("acme", "app", { "README.md": "hello\n" });
        await connection.credential(repo, WRITE, "session");
        await event("suspend");
        if (seen.startsWith("one check")) {
          await expect(connection.installed(repo)).rejects.toThrow("suspended");
        }
        await event("unsuspend");
        const { credential } = await connection.credential(
          repo,
          WRITE,
          "session",
        );
        expect(
          await clone(
            `${fake.origin}/acme/app.git`,
            basic(credential.username, credential.password),
          ),
        ).toBe("hello\n");
      } finally {
        await fake.stop();
      }
    },
  );

  test.each(["/installation", "/access_tokens"])(
    "a lifecycle event discards a credential while %s is in flight",
    async (path) => {
      const started = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const send: typeof fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).endsWith(path)) {
            started.resolve();
            await resume.promise;
          }
          return fetch(input, init);
        },
        { preconnect: fetch.preconnect },
      );
      const connection = createGitHubConnection({
        apiBase: github.origin,
        credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
        paced: false,
        fetch: send,
      });
      const requesting = connection.credential(repo, WRITE, "session");
      await started.promise;
      // Both deliveries can arrive while a call that began before either is
      // pending. A new call may proceed, but the old one must be dropped.
      connection.installationChanged?.(1, true);
      connection.installationChanged?.(1, false);
      resume.resolve();
      await expect(requesting).rejects.toThrow("installation access changed");
    },
  );

  test("a cache hit waiting for a mint is also discarded after installation invalidation", async () => {
    const mint = Promise.withResolvers<{
      username: string;
      password: string;
    }>();
    const started = Promise.withResolvers<void>();
    const joined = Promise.withResolvers<void>();
    let lookups = 0;
    const credentials = createInstallationCredentials({
      findInstallation: async () => {
        if (++lookups === 2) joined.resolve();
        return { id: 1, suspended: false };
      },
      issue: () => {
        started.resolve();
        return mint.promise;
      },
      lookupFailure: (cause) => new Error("installation lookup", { cause }),
      now: () => new Date(),
    });
    const first = credentials.credentialFor([repo], WRITE, "session");
    await started.promise;
    const same = credentials.credentialFor([repo], WRITE, "session");
    await joined.promise;
    await Bun.sleep(0);
    credentials.installationChanged(1, true);
    mint.resolve({ username: "fixture", password: "fixture" });
    expect(
      (await Promise.allSettled([first, same])).map((one) => one.status),
    ).toEqual(["rejected", "rejected"]);
  });

  test("names itself Werft in the User-Agent", async () => {
    const calls = spyOn(globalThis, "fetch");
    try {
      const { connection } = appConnection();
      const { credential } = await connection.credential(repo, READ, "session");
      await connection.api(repo, credential).getRepository();
      // Another file's unrestored fetch spy can be the one returned here, so
      // only requests to this fake GitHub count.
      const agents = calls.mock.calls
        .filter(([url]) => String(url).startsWith(github.origin))
        .map(([, init]) => new Headers(init?.headers).get("user-agent"));
      expect(agents.length).toBeGreaterThan(0);
      for (const agent of agents) expect(agent).toStartWith("Werft ");
    } finally {
      calls.mockRestore();
    }
  });

  test("sends the token ask, the REST calls and the one-shot reads through the fetch it is given", async () => {
    const sent: string[] = [];
    const send = Object.assign(
      (input: string | URL | Request, init?: RequestInit) => {
        sent.push(new URL(String(input)).pathname);
        return fetch(input, init);
      },
      { preconnect: fetch.preconnect },
    );
    const connection = createGitHubConnection({
      apiBase: github.origin,
      credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
      paced: false,
      fetch: send,
    });
    const { credential } = await connection.credential(repo, READ, "session");
    const api = connection.api(repo, credential);
    await api.getRepository();
    await api.getPullRequest(1).catch(() => undefined);
    expect(sent).toContain("/app/installations/1/access_tokens");
    expect(sent).toContain("/repos/acme/app");
    expect(sent).toContain("/repos/acme/app/pulls/1");
  });

  test("an issue's state is read with the token and no redirect is followed: a transferred issue is told from a renamed repository's", async () => {
    let answer: () => Response = () => new Response(null, { status: 500 });
    let repository: () => Response = () => new Response(null, { status: 500 });
    const warnings: unknown[] = [];
    const asked: {
      path: string;
      redirect?: RequestRedirect;
      auth: string | null;
    }[] = [];
    const send = Object.assign(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        // The token's own requests go to the fake GitHub.
        if (/^\/app\/|\/installation$/.test(url.pathname))
          return fetch(input, init);
        asked.push({
          path: url.pathname,
          ...(init?.redirect === undefined ? {} : { redirect: init.redirect }),
          auth: new Headers(init?.headers).get("authorization"),
        });
        return Promise.resolve(
          url.pathname.includes("/issues/") ? answer() : repository(),
        );
      },
      { preconnect: fetch.preconnect },
    );
    const connection = createGitHubConnection({
      apiBase: github.origin,
      credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
      paced: false,
      fetch: send,
      logger: { warn: (_message, fields) => warnings.push(fields) },
    });
    const { credential } = await connection.credential(
      repo,
      { issues: "read" },
      "conversation_read",
    );
    const api = connection.api(repo, credential);
    const json = (body: unknown) => () => Response.json(body);

    answer = json({ state: "open" });
    expect(await api.itemState(7)).toBe("open");
    expect(asked).toEqual([
      {
        path: "/repos/acme/app/issues/7",
        redirect: "manual",
        auth: `token ${credential.password}`,
      },
    ]);
    answer = json({ state: "closed" });
    expect(await api.itemState(7)).toBe("closed");
    // Not there, and deleted or in a repository that keeps no issues.
    for (const status of [404, 410]) {
      answer = () => new Response("{}", { status });
      expect(await api.itemState(7)).toBe("not_found");
    }
    const moved = (to: string) => () =>
      new Response(null, {
        status: 301,
        headers: { location: `${github.origin}${to}` },
      });
    answer = moved("/repos/acme/other/issues/1");
    repository = json({ id: 1 });
    asked.length = 0;
    expect(await api.itemState(7)).toBe("transferred");
    expect(asked).toEqual(
      ["/repos/acme/app/issues/7", "/repos/acme/app"].map((path) => ({
        path,
        redirect: "manual",
        auth: `token ${credential.password}`,
      })),
    );
    repository = moved("/repositories/1");
    expect(await api.itemState(7)).toBe("renamed");
    for (const status of [302, 401, 403, 429, 502]) {
      repository = () => new Response(null, { status });
      await expect(api.itemState(7)).rejects.toBeInstanceOf(GitHubCallError);
    }
    warnings.length = 0;
    // An error, a rate limit, and a body with no state.
    for (const failing of [
      () => new Response(null, { status: 502 }),
      () =>
        new Response("{}", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-github-request-id": "AB:12",
          },
        }),
      json({ state: "unknown" }),
    ]) {
      answer = failing;
      await expect(api.itemState(7)).rejects.toBeInstanceOf(GitHubCallError);
    }
    expect(warnings).toEqual([
      { request: "issue read", status: 502, error: "HttpError" },
      {
        request: "issue read",
        status: 403,
        error: "HttpError",
        github_request_id: "AB:12",
      },
      { request: "issue read", error: "Error" },
    ]);
    // The other one-shot reads refuse a redirect: the token goes nowhere else.
    asked.length = 0;
    await api.getPullRequest(7).catch(() => undefined);
    expect(asked.map((a) => [a.path, a.redirect])).toEqual([
      ["/repos/acme/app/pulls/7", "error"],
    ]);
  });
});

test("a run still waiting its turn behind other writes when its time passes is not sent", async () => {
  let clock = Date.now();
  const sent: string[] = [];
  // Paced as in production: one write a second.
  const api = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
    now: () => new Date(clock),
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).ref);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch,
  }).api(repo, { username: "x-access-token", password: "none" });
  const run = (ref: string, sendBefore = clock + 30_000) =>
    api.dispatchWorkflow({ workflow: "ci.yml", ref, inputs: {}, sendBefore });
  await run("ahead");
  const waiting = run("waiting").catch((error: unknown) => error);
  clock += 61_000;
  expect(await waiting).toMatchObject({ unsent: true });
  await run("later");
  expect(sent).toEqual(["refs/heads/ahead", "refs/heads/later"]);
});

describe("session writes under a stopped installation", () => {
  test.each(["suspend", "deleted"] as const)(
    "installation %s cuts push and PR grants",
    async (action) => {
      const fake = await startFakeGitHub({
        appId: 101,
        publicKey,
        control: true,
      });
      try {
        await fake.createRepository("acme", "app", { "README.md": "fixture" });
        const { connection } = appConnection({ apiBase: fake.origin });
        const connections = () => ({ kind: "fixed" as const, connection });
        const installations = createGitHubConnectionResolver({
          connections,
          pins: null,
        });
        const sessionId = "11111111-1111-4111-8111-111111111111";
        const ownerId = crypto.randomUUID();
        const repository = {
          url: "https://github.com/acme/app.git",
          branch: "main",
        };
        const catalog: SessionCatalog = {
          connections: {},
          repositories: {
            app: {
              ...repository,
              auth: { kind: "github_app", registered: true },
            },
          },
        };
        const settings = {
          repositories: ["app"],
          features: GITHUB_FEATURES_NONE,
          actions_allow: [],
        };
        const gate = createGitHubGate({
          catalog,
          connections,
          resolver: installations,
          store: {
            context: async () => ({
              ownerId,
              sessionId,
              repositoryId: "app",
              repository,
              attachedRepositoryIds: null,
              startedBy: null,
              agent: { id: "agent", workspaceId: ownerId, githubEnabled: true },
              release: { id: "release" },
              policy: {
                source: "release",
                settings,
                enabledAtStart: true,
                pushAttached: "allow",
                agentSettingsRevision: null,
                currentRepositories: null,
                startActionsAllow: null,
              },
              ceiling: GITHUB_CEILING_NONE,
              ceilingRevision: 0,
              repositoryCeiling: {
                repository_ids: ["app"],
                github_app_repositories: "listed",
              },
            }),
            recordReceipt: async () => "github-receipt",
            findDispatch: async () => null,
            holdForRun: async () => true,
            ownPullRequest: async () => null,
          },
        });
        const webhookSecret = "fixture-only-webhook-secret";
        const delivery = createGitHubWebhookDeliveries({
          webhookSecrets: async () => [
            {
              workspaceId: ownerId,
              connectionId: "app",
              secret: webhookSecret,
            },
          ],
          gate: { lookup: () => ({ ok: true }) },
          pushed: async () => {},
          pullRequestSignalled: async () => {},
          wordsWritten: async () => {},
          installationChanged: (change) =>
            connection.installationChanged?.(
              change.installationId,
              change.action !== "unsuspend",
            ),
          log: { received: async () => {}, mismatched: async () => {} },
          logFailed: () => {},
        });
        const changeInstallation = async (action: string) => {
          const result = await fetch(
            `${fake.origin}/_fake/installation/event`,
            {
              method: "POST",
              body: JSON.stringify({ action }),
            },
          );
          expect(result.status).toBe(200);
          const body = new Uint8Array(await result.arrayBuffer());
          expect(
            await delivery.receive({
              appId: "101",
              event: "installation",
              deliveryId: null,
              body,
              signature: `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`,
            }),
          ).toBe("accepted");
        };

        for (const purpose of ["push", "pull_request"] as const) {
          expect(await gate.grant({ sessionId, purpose })).not.toBeNull();
        }
        const tokenCount = fake.tokenRequests.length;

        await changeInstallation(action);
        for (const purpose of ["push", "pull_request"] as const) {
          await expect(
            gate.grant({ sessionId, purpose }),
          ).rejects.toBeInstanceOf(ForgeCredentialError);
        }
        expect(fake.tokenRequests).toHaveLength(tokenCount);

        if (action === "suspend") {
          await changeInstallation("unsuspend");
          expect(
            await gate.grant({ sessionId, purpose: "push" }),
          ).not.toBeNull();
          expect(fake.tokenRequests).toHaveLength(tokenCount + 1);
        }
      } finally {
        await fake.stop();
      }
    },
  );
});

describe("connectionsOf", () => {
  const base = { branch: "main" };
  const catalog: SessionCatalog = {
    connections: {},
    repositories: {
      app: {
        ...base,
        url: "https://github.com/acme/app.git",
        auth: {
          kind: "github_app",
          app_id: 101,
          installation_id: 202,
          api_base: "https://api.github.com",
          value: privateKey,
          ref: { stored: "repository:app" },
        },
      },
    },
  };

  test("an App has an author connection; the reviewer role and a missing repository have none", () => {
    const connections = connectionsOf(catalog);
    expect(connections("app", "author")).toMatchObject({
      kind: "fixed",
      connection: { kind: "app", appId: 101, githubCom: true },
    });
    expect(fixedOf(connections("app", "author"))).toBe(
      fixedOf(connections("app", "author")),
    );
    expect(connections("app", "reviewer")).toBeNull();
    expect(connections("missing", "author")).toBeNull();
  });

  test("refreshes fixed App connections when installation settings change", () => {
    const changing: SessionCatalog = { connections: {}, repositories: {} };
    const connections = connectionsOf(changing);
    expect(connections("app", "author")).toBeNull();

    changing.repositories = catalog.repositories;
    const first = fixedOf(connections("app", "author"));
    expect(first).not.toBeNull();
    expect(fixedOf(connections("app", "author"))).toBe(first);

    changing.repositories = {};
    expect(connections("app", "author")).toBeNull();

    changing.repositories = catalog.repositories;
    expect(fixedOf(connections("app", "author"))).not.toBe(first);
  });

  test("a connection stays while its App does, whatever else of the settings is read again", () => {
    const { app } = catalog.repositories;
    if (app?.auth?.kind !== "github_app" || "registered" in app.auth) {
      throw new Error("no App of its own");
    }
    const { auth } = app;
    const changing = { ...catalog };
    const connections = connectionsOf(changing);
    const read = (next: SessionCatalog["repositories"]) => {
      changing.repositories = structuredClone(next);
      return fixedOf(connections("app", "author"));
    };
    const first = read({ app });
    expect(first).not.toBeNull();
    expect(read({ app: { ...app, githubId: 41 } })).toBe(first);
    expect(read({ app, other: { ...app, githubId: 42 } })).toBe(first);
    expect(fixedOf(connections("other", "author"))).not.toBe(first);

    const other = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs1", format: "pem" })
      .toString();
    for (const change of [
      { app_id: 102 },
      { installation_id: 203 },
      { api_base: "https://ghe.example.com/api/v3" },
      { value: other },
    ]) {
      const before = read({ app });
      const after = read({ app: { ...app, auth: { ...auth, ...change } } });
      expect([change, after === before]).toEqual([change, false]);
    }
  });

  test("a repository with another number gets no token of the connection that stays", async () => {
    const { app } = catalog.repositories;
    const entry = {
      ...app,
      auth: { ...app?.auth, installation_id: 1, api_base: github.origin },
    } as SessionCatalog["repositories"][string];
    const changing = { ...catalog, repositories: { app: entry } };
    const told: number[] = [];
    const connections = connectionsOf(changing, {
      numbered: ({ githubId }) => told.push(githubId),
    });
    const ask = (number?: number) => {
      const known = number === undefined ? {} : { githubId: number };
      changing.repositories = { app: { ...entry, ...known } };
      const connection = fixedOf(connections("app", "author"));
      if (connection === null) throw new Error("no connection");
      return connection.credential({ ...repo, ...known }, READ, "session");
    };
    expect((await ask()).fresh).toBe(true);
    const [number = 0] = told;
    expect((await ask(number)).fresh).toBe(false);
    await expect(ask(number + 1)).rejects.toBeInstanceOf(
      RepositoryReplacedError,
    );
  });
});

function registeredFor({
  role,
  ...options
}: { role: GitHubAppRole } & Parameters<
  typeof createRegisteredGitHubConnections
>[0]) {
  const all = createRegisteredGitHubConnections({
    ...options,
    store:
      options.store === null
        ? null
        : {
            credentials: (asked) =>
              asked === role
                ? (options.store?.credentials(asked) ?? Promise.resolve([]))
                : Promise.resolve([]),
          },
  });
  return {
    all,
    refresh: () => all.refresh(),
    connection: () => all.connections(role)[0]?.connection ?? null,
  };
}

const fixedOf = (source: GitHubConnectionSource | null) =>
  source?.kind === "fixed" ? source.connection : null;
const firstCandidateOf = (source: GitHubConnectionSource | null) =>
  source?.kind === "registered"
    ? (source.candidates[0]?.connection ?? null)
    : null;

describe("the App registered in the console", () => {
  const credential = (fields: Partial<GitHubAppCredential> = {}) => ({
    id: "8b0d2f4e-0000-4000-8000-000000000001",
    workspaceId: "8b0d2f4e-0000-4000-8000-0000000000aa",
    appId: 101,
    apiBase: github.origin,
    privateKey,
    updatedAt: new Date("2026-10-30T00:00:00Z"),
    ...fields,
  });

  test("finds the installation that covers the repository, then asks for a token on it", async () => {
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => [credential()] },
      paced: false,
    });
    expect(registered.connection()).toBeNull();
    await registered.refresh();
    const before = github.tokenRequests.length;
    const issued = await registered
      .connection()
      ?.credential(repo, READ, "session");
    expect(issued?.credential.username).toBe("x-access-token");
    const [asked] = github.tokenRequests.slice(before);
    expect(asked).toMatchObject({
      installationId: 1,
      status: 201,
      body: { repositories: ["app"], permissions: { contents: "read" } },
    });
  });

  test("registry installation events isolate Apps and connections and an unsuspend reopens the matching one", async () => {
    const author = credential();
    const other = credential({ id: "8b0d2f4e-0000-4000-8000-000000000002" });
    const registry = createRegisteredGitHubConnections({
      store: {
        credentials: async (role) => (role === "author" ? [author, other] : []),
      },
      paced: false,
    });
    await registry.refresh();
    const connection = registry
      .connections("author")
      .find((entry) => entry.id === author.id)?.connection;
    const otherConnection = registry
      .connections("author")
      .find((entry) => entry.id === other.id)?.connection;
    if (connection === undefined || otherConnection === undefined)
      throw new Error("fixture connections missing");
    const initial = await connection.credential(repo, WRITE, "session");
    const event = {
      installationId: 1,
      appId: author.appId,
      connectionIds: [author.id],
      action: "suspend" as const,
    };

    registry.installationChanged({ ...event, appId: 202 });
    expect((await connection.credential(repo, WRITE, "session")).fresh).toBe(
      false,
    );

    registry.installationChanged({ ...event, connectionIds: [other.id] });
    await expect(
      otherConnection.credential(repo, WRITE, "session"),
    ).rejects.toThrow("installation access changed");
    expect((await connection.credential(repo, WRITE, "session")).fresh).toBe(
      false,
    );

    registry.installationChanged(event);
    await expect(connection.credential(repo, WRITE, "session")).rejects.toThrow(
      "installation access changed",
    );
    registry.installationChanged({ ...event, action: "unsuspend" });
    const resumed = await connection.credential(repo, WRITE, "session");
    expect(resumed.fresh).toBe(true);
    expect(resumed.credential.password).not.toBe(initial.credential.password);
    await expect(
      otherConnection.credential(repo, WRITE, "session"),
    ).rejects.toThrow("installation access changed");
  });

  test("reads its own role's App only, with the other registered beside it", async () => {
    const asked: string[] = [];
    const reviewer = registeredFor({
      role: "reviewer",
      store: {
        credentials: async (role: "author" | "reviewer") => {
          asked.push(role);
          return [credential({ appId: role === "reviewer" ? 202 : 101 })];
        },
      },
    });
    await reviewer.refresh();
    expect(asked).toEqual(["reviewer"]);
    expect(reviewer.connection()?.appId).toBe(202);
    asked.length = 0;
    const registered = registeredFor({
      role: "author",
      store: {
        credentials: async (role: "author" | "reviewer") => {
          asked.push(role);
          // GitHub knows no App 999, so a token from it would fail.
          return role === "reviewer"
            ? [
                credential({
                  id: "8b0d2f4e-0000-4000-8000-000000000002",
                  appId: 999,
                }),
              ]
            : [credential()];
        },
      },
      paced: false,
    });
    await registered.refresh();
    const before = github.tokenRequests.length;
    expect(
      (await registered.connection()?.credential(repo, WRITE, "session"))
        ?.credential.username,
    ).toBe("x-access-token");
    expect(asked).toEqual(["author"]);
    expect(github.tokenRequests.slice(before)).toMatchObject([
      { status: 201, body: { permissions: { contents: "write" } } },
    ]);
  });

  test("a repository the App is not installed on fails the ask by name", async () => {
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => [credential()] },
      paced: false,
    });
    await registered.refresh();
    const asking = registered
      .connection()
      ?.credential({ owner: "acme", name: "absent" }, READ, "session");
    await expect(asking).rejects.toEqual(
      new ForgeCredentialError(
        "GitHub App is not installed on acme/absent",
        null,
        false,
        true,
      ),
    );
  });

  test("a replaced App or key gets a new connection; a removed one leaves none", async () => {
    let held = [credential()];
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => held },
    });
    await registered.refresh();
    const first = registered.connection();
    await registered.refresh();
    expect(registered.connection()).toBe(first);
    held = [credential({ updatedAt: new Date("2026-10-30T01:00:00Z") })];
    await registered.refresh();
    expect(registered.connection()).not.toBe(first);
    held = [];
    await registered.refresh();
    expect(registered.connection()).toBeNull();
  });

  test("a slow read from before a delete cannot bring the App back", async () => {
    let release: () => void = () => {};
    const reads = [
      new Promise<ReturnType<typeof credential>[]>((resolve) => {
        release = () => resolve([credential()]);
      }),
      Promise.resolve([]),
    ];
    const registered = registeredFor({
      role: "author",
      store: { credentials: () => reads.shift() ?? Promise.resolve([]) },
    });
    const periodic = registered.refresh();
    const afterDelete = registered.refresh();
    release();
    await Promise.all([periodic, afterDelete]);
    expect(registered.connection()).toBeNull();
  });

  test("connectionsOf hands each role's Apps to repositories written as { kind: github_app }", async () => {
    let reviewerOn = false;
    const registered = createRegisteredGitHubConnections({
      store: {
        credentials: async (role: GitHubAppRole) =>
          role === "author"
            ? [credential()]
            : reviewerOn
              ? [
                  credential({
                    id: "8b0d2f4e-0000-4000-8000-000000000002",
                    appId: 202,
                  }),
                ]
              : [],
      },
    });
    const connections = connectionsOf(
      {
        connections: {},
        repositories: {
          app: {
            branch: "main",
            url: "https://github.com/acme/app.git",
            auth: { kind: "github_app", registered: true },
          },
        },
      },
      { registered: (role) => registered.connections(role) },
    );
    expect(connections("app", "author")).toEqual({
      kind: "registered",
      candidates: [],
    });
    await registered.refresh();
    expect(firstCandidateOf(connections("app", "author"))).toBe(
      registered.connections("author")[0]?.connection ?? null,
    );
    expect(connections("app", "reviewer")).toEqual({
      kind: "registered",
      candidates: [],
    });
    reviewerOn = true;
    await registered.refresh();
    expect(firstCandidateOf(connections("app", "reviewer"))?.appId).toBe(202);
  });

  test("a repository the console adds after startup uses the registered App", async () => {
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => [credential()] },
    });
    await registered.refresh();
    const repositories: Record<string, CatalogRepository> = {};
    const connections = connectionsOf(
      {
        connections: {},
        get repositories() {
          return repositories;
        },
      },
      { registered: (role) => registered.all.connections(role) },
    );
    expect(connections("later", "author")).toBeNull();
    repositories.later = {
      branch: "main",
      url: "https://github.com/acme/later.git",
      auth: { kind: "github_app", registered: true },
    };
    expect(firstCandidateOf(connections("later", "author"))).toBe(
      registered.connection(),
    );
    delete repositories.later;
    expect(connections("later", "author")).toBeNull();
  });

  test("installed asks GitHub with the App's JWT and issues no token", async () => {
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => [credential()] },
    });
    await registered.refresh();
    const before = github.tokenRequests.length;
    expect(await registered.connection()?.installed(repo)).toBe(true);
    expect(
      await registered
        .connection()
        ?.installed({ owner: "acme", name: "absent" }),
    ).toBe(false);
    expect(github.tokenRequests.length).toBe(before);
  });

  test("installedOn answers many repositories from the installation's list, case-insensitively", async () => {
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => [credential()] },
    });
    await registered.refresh();
    const answers = await registered
      .connection()
      ?.installedOn([
        repo,
        { owner: "ACME", name: "Other" },
        { owner: "acme", name: "absent" },
        { owner: "elsewhere", name: "app" },
      ]);
    expect([...(answers ?? [])]).toEqual([
      ["acme/app", true],
      ["acme/other", true],
      ["acme/absent", false],
      ["elsewhere/app", false],
    ]);
    expect((await registered.connection()?.installedOn([]))?.size).toBe(0);
  });

  test("installedOn takes one installation token for any number of repositories", async () => {
    const registered = registeredFor({
      role: "author",
      store: { credentials: async () => [credential()] },
    });
    await registered.refresh();
    const before = github.tokenRequests.length;
    await registered
      .connection()
      ?.installedOn([
        repo,
        { owner: "acme", name: "other" },
        { owner: "acme", name: "absent" },
      ]);
    expect(github.tokenRequests.length - before).toBe(1);
  });

  test("installedOn on a catalog App counts only its named installation", async () => {
    const catalogApp = (installationId: number) =>
      createGitHubConnection({
        apiBase: github.origin,
        credentials: { kind: "app", appId: 101, installationId, privateKey },
        paced: false,
      });
    expect((await catalogApp(1).installedOn([repo])).get("acme/app")).toBe(
      true,
    );
    expect((await catalogApp(202).installedOn([repo])).get("acme/app")).toBe(
      false,
    );
  });

  test("a catalog App is installed only where its named installation covers the repository", async () => {
    const catalogApp = (installationId: number) =>
      createGitHubConnection({
        apiBase: github.origin,
        credentials: { kind: "app", appId: 101, installationId, privateKey },
        paced: false,
      });
    const before = github.tokenRequests.length;
    // The fake's one installation is 1.
    expect(await catalogApp(1).installed(repo)).toBe(true);
    expect(await catalogApp(202).installed(repo)).toBe(false);
    expect(
      await catalogApp(1).installed({ owner: "acme", name: "absent" }),
    ).toBe(false);
    expect(github.tokenRequests.length).toBe(before);
  });
});

describe("createGitHubAppDirectory", () => {
  const directory = createGitHubAppDirectory({ retryAfterBaseMs: 1 });
  const app = () => ({ appId: 101, apiBase: github.origin, privateKey });

  test("describes the App with its permissions, lists its installation, and finds it per repository", async () => {
    expect(await directory.describe(app())).toEqual({
      appId: 101,
      slug: "fake-app",
      name: "Fake fake-app",
      htmlUrl: `${github.origin}/apps/fake-app`,
      clientId: "Iv23lifake-app",
      permissions: {
        contents: "write",
        metadata: "read",
        pull_requests: "write",
      },
      events: ["push"],
      owner: { login: "fake-owner", type: "organization" },
    });
    github.setPermissions({ actions: "write", contents: "read" });
    try {
      expect((await directory.describe(app())).permissions).toEqual({
        actions: "write",
        contents: "read",
      });
    } finally {
      github.setPermissions(undefined);
    }
    expect(await directory.installations(app())).toEqual([
      {
        id: 1,
        account: "acme",
        accountType: "organization",
        accountId: 9001,
        repositorySelection: "selected",
        htmlUrl: `${github.origin}/organizations/acme/settings/installations/1`,
        permissions: expect.any(Object),
        createdAt: new Date("2026-10-01T09:00:00Z"),
        suspendedAt: null,
      },
    ]);
    github.suspendInstallations(true);
    try {
      expect((await directory.installations(app()))[0]?.suspendedAt).toEqual(
        new Date("2026-11-01T00:00:00Z"),
      );
    } finally {
      github.suspendInstallations(false);
    }
    expect(await directory.installationFor(app(), repo)).toEqual({
      id: 1,
      permissions: {
        contents: "write",
        metadata: "read",
        pull_requests: "write",
      },
    });
    expect(
      await directory.installationFor(app(), { owner: "acme", name: "absent" }),
    ).toBeNull();
  });

  test("says whether a repository has a branch of that very name, and nothing of one the App does not reach", async () => {
    expect(await directory.branchExists(app(), repo, "main")).toBe(true);
    expect(await directory.branchExists(app(), repo, "mai")).toBe(false);
    expect(
      await directory.branchExists(
        app(),
        { owner: "acme", name: "absent" },
        "main",
      ),
    ).toBeNull();
  });

  test("a key GitHub does not know for the id is rejected; no answer is unreachable", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs1", format: "pem" })
      .toString();
    const rejected = directory.describe({ ...app(), privateKey: other });
    await expect(rejected).rejects.toMatchObject({ reason: "github_rejected" });
    await expect(rejected).rejects.toBeInstanceOf(GitHubAppCheckError);
    const wrongId = directory.describe({ ...app(), appId: 999 });
    await expect(wrongId).rejects.toMatchObject({ reason: "github_rejected" });
    // A refusal is at once; a request still waiting after this was not
    // refused (a host that drops the connection attempt), and fails here
    // rather than at the 15 s request timeout.
    await expect(
      Promise.race([
        directory.describe({
          ...app(),
          apiBase: `http://127.0.0.1:${REFUSING_PORT}`,
        }),
        Bun.sleep(2_000).then(() => {
          throw new Error("GitHub was not refused within 2 s");
        }),
      ]),
    ).rejects.toMatchObject({ reason: "github_unreachable" });
  });
});

describe("createAppBotUsers", () => {
  const GITHUB_COM = "https://api.github.com";
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  test("asks the users API once for <slug>[bot] and keeps its id", async () => {
    const calls = spyOn(globalThis, "fetch").mockImplementation((async () =>
      answer(200, {
        id: 41898282,
        login: "werft-dev[bot]",
        type: "Bot",
      })) as unknown as typeof fetch);
    try {
      const botUser = createAppBotUsers();
      const app = { slug: "werft-dev", apiBase: `${GITHUB_COM}/` };
      expect(await botUser(app)).toBe("41898282");
      expect(await botUser(app)).toBe("41898282");
      const urls = calls.mock.calls.map(([url]) => String(url));
      expect(urls).toEqual([`${GITHUB_COM}/users/werft-dev%5Bbot%5D`]);
    } finally {
      calls.mockRestore();
    }
  });

  test("a failure is not asked again until the retry wait passes", async () => {
    let at = 0;
    let status = 404;
    const calls = spyOn(globalThis, "fetch").mockImplementation((async () =>
      status === 200
        ? answer(200, { id: 7, login: "werft-dev[bot]" })
        : answer(status, { message: "Not Found" })) as unknown as typeof fetch);
    try {
      const botUser = createAppBotUsers({ now: () => new Date(at) });
      const app = { slug: "werft-dev", apiBase: GITHUB_COM };
      expect(await botUser(app)).toBeNull();
      expect(await botUser(app)).toBeNull();
      expect(calls.mock.calls).toHaveLength(1);
      at = 5 * 60_000;
      status = 200;
      expect(await botUser(app)).toBe("7");
      expect(calls.mock.calls).toHaveLength(2);
    } finally {
      calls.mockRestore();
    }
  });

  test("claims at once share one request; a slow GitHub is cut short, not retried", async () => {
    let answerNow: (() => void) | undefined;
    const calls = spyOn(globalThis, "fetch").mockImplementation(
      ((_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          answerNow = () => resolve(answer(200, { id: 5, login: "a[bot]" }));
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        })) as unknown as typeof fetch,
    );
    try {
      const botUser = createAppBotUsers();
      const app = { slug: "a", apiBase: GITHUB_COM };
      const both = Promise.all([botUser(app), botUser(app)]);
      answerNow?.();
      expect(await both).toEqual(["5", "5"]);
      expect(calls.mock.calls).toHaveLength(1);

      const slow = createAppBotUsers({ timeoutMs: 20 });
      const started = Date.now();
      expect(await slow({ slug: "b", apiBase: GITHUB_COM })).toBeNull();
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(calls.mock.calls).toHaveLength(2);
    } finally {
      calls.mockRestore();
    }
  });

  test("a login other than the App's bot is no answer", async () => {
    const calls = spyOn(globalThis, "fetch").mockImplementation((async () =>
      answer(200, { id: 9, login: "someone" })) as unknown as typeof fetch);
    try {
      expect(
        await createAppBotUsers()({ slug: "werft-dev", apiBase: GITHUB_COM }),
      ).toBeNull();
    } finally {
      calls.mockRestore();
    }
  });

  test("names no bot off github.com, without asking", async () => {
    const calls = spyOn(globalThis, "fetch");
    try {
      expect(
        await createAppBotUsers()({
          slug: "werft-dev",
          apiBase: "https://ghe.example.com/api/v3",
        }),
      ).toBeNull();
      expect(calls.mock.calls).toHaveLength(0);
    } finally {
      calls.mockRestore();
    }
  });
});
