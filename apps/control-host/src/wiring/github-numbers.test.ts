import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { StructuredLogger } from "@werft-ai/observability";
import {
  type CatalogRepository,
  catalogRepoRef,
  type GitHubConnection,
} from "@werft-ai/platform";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { wireGitHubConnections, wireGitHubRegistry } from "./github-api.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = keys.privateKey.export({ type: "pkcs1", format: "pem" }).toString();

let client: PGlite;
let db: Database;
let github: FakeGitHub;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  github = await startFakeGitHub({
    appId: 101,
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
  });
  await github.createRepository("acme", "console", { "README.md": "a\n" });
  await github.createRepository("acme", "own", { "README.md": "b\n" });
  await client.query(
    `INSERT INTO catalog_repositories (id, owner, name, url, branch, source, auth_kind, auth, credential_source)
     VALUES ('console', 'acme', 'console', 'https://github.com/acme/console.git', 'main', 'seed', 'github_app', NULL, NULL),
            ('own', 'acme', 'own', 'https://github.com/acme/own.git', 'main', 'console', 'github_app_explicit',
             '{"kind": "github_app", "app_id": 101, "installation_id": 1, "stored": "repository:own"}', 'stored')`,
  );
});
afterAll(async () => {
  await github.stop();
  await client.close();
});

const numberOf = async (id: string) =>
  (
    await client.query<{ number: number | null }>(
      "SELECT github_repository_id::int AS number FROM catalog_repositories WHERE id = $1",
      [id],
    )
  ).rows[0]?.number;

test("the first token of a repository without a number keeps GitHub's, and is the next turn's too, with the console's App and with one of its own", async () => {
  const logger = new StructuredLogger({ sinks: [] });
  const registry = wireGitHubRegistry({
    db,
    logger,
    fetch,
    appStore: {
      credentials: async () => [
        {
          id: randomUUID(),
          workspaceId: randomUUID(),
          appId: 101,
          apiBase: github.origin,
          privateKey: pem,
          updatedAt: new Date(),
        },
      ],
    },
  });
  await registry.refresh();
  const repositories: Record<string, CatalogRepository> = {
    console: {
      url: "https://github.com/acme/console.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
    own: {
      url: "https://github.com/acme/own.git",
      branch: "main",
      auth: {
        kind: "github_app",
        app_id: 101,
        installation_id: 1,
        api_base: github.origin,
        value: pem,
        ref: { stored: "repository:own" },
      },
    },
  };
  const catalog = { connections: {}, repositories };
  const connections = wireGitHubConnections({
    db,
    logger,
    fetch,
    registry,
    catalog,
  });
  const connectionOf = (id: string): GitHubConnection | undefined => {
    const found = connections(id, "author");
    return found?.kind === "fixed"
      ? found.connection
      : found?.candidates[0]?.connection;
  };
  for (const [id, entry] of Object.entries(repositories)) {
    expect([id, await numberOf(id)]).toEqual([id, null]);
    const turn = async () => {
      const repo = catalogRepoRef(catalog.repositories[id] ?? entry);
      if (repo === null) throw new Error("no repository");
      const asked = await connectionOf(id)?.credential(
        repo,
        { contents: "read" },
        "session",
      );
      return { number: repo.githubId, fresh: asked?.fresh };
    };
    expect(await turn()).toEqual({ number: undefined, fresh: true });
    // Written beside the token, which does not wait for it.
    for (let tries = 0; (await numberOf(id)) === null && tries < 100; tries++) {
      await Bun.sleep(10);
    }
    const number = await numberOf(id);
    if (typeof number !== "number") throw new Error(`no number of ${id}`);
    // The settings are read again once it is written: every entry is new.
    catalog.repositories = structuredClone({
      ...catalog.repositories,
      [id]: { ...entry, githubId: number },
    });
    expect([id, await turn()]).toEqual([id, { number, fresh: false }]);
  }
  expect(await numberOf("console")).not.toBe(await numberOf("own"));
});
