import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createPostgresSessionOutcomes,
  type Database,
  outcomeRefreshQuotas,
  sessionOutcomes,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { person } from "@werft-ai/db/testing/people";
import { queuedSession } from "@werft-ai/db/testing/sessions";
import { fixtureRelease } from "@werft-ai/db/testing/spec-pins";
import { CONFIG_FILE, GitHubCallError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { wireOutcomeRefresher } from "./outcome-refresher.ts";

// A session asked to set a repository up, and its open pull request: whether
// that is the one asked for is in its files.

const NO_LIMIT = {
  limit: null,
  remaining: null,
  reset: null,
  retryAfterSeconds: null,
};
const PAGE = Array<string>(100).fill("src/a.ts");

let client: PGlite;
let db: Database;
const github = {
  head: "a".repeat(40),
  base: "main",
  changedFiles: 1,
  page: (_: number): string[] => [],
  listed: 0,
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

beforeEach(async () => {
  await db.delete(sessionOutcomes);
  await db.delete(outcomeRefreshQuotas);
  Object.assign(github, { head: "a".repeat(40), base: "main", listed: 0 });
  const workspaceId = randomUUID();
  const agentReleaseId = await fixtureRelease(db, workspaceId);
  const principal = await person(db, workspaceId, "owner");
  const sessionId = await queuedSession(db, { principal, agentReleaseId });
  await db
    .insert(schema.catalogRepositories)
    .values({
      id: "app",
      owner: "acme",
      name: "app",
      url: "https://github.com/acme/app.git",
      branch: "main",
      authKind: "none",
      source: "console",
    })
    .onConflictDoNothing();
  await db.insert(schema.repositoryEnvironments).values({
    workspaceId,
    repositoryId: "app",
    triedAt: new Date(),
    askedSessionIds: [sessionId],
  });
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: workspaceId,
    sessionId,
    type: "github_pull_request",
    url: "https://github.com/acme/app/pull/7",
    repositoryId: "app",
    externalId: "7",
    state: "open",
    stateChangedAt: new Date(),
    metadata: { head: "setup", base: "main" },
  });
});

/** One pass, as if the last was long ago; what is known of it then. */
async function pass() {
  await db.update(sessionOutcomes).set({ stateCheckedAt: null });
  const api = {
    getPullRequest: async () => ({
      pullRequest: {
        number: 7,
        state: "open",
        headSha: github.head,
        base: github.base,
        title: "Set up",
        mergedAt: null,
        closedAt: null,
        mergeCommitSha: null,
        additions: 1,
        deletions: 0,
        changedFiles: github.changedFiles,
        commits: 1,
      },
      rateLimit: NO_LIMIT,
    }),
    listPullRequestFiles: async (_: number, page: number) => {
      github.listed += 1;
      return {
        files: github.page(page).map((filename) => ({
          filename,
          previousFilename: null,
        })),
      };
    },
  };
  await wireOutcomeRefresher(db, {
    store: createPostgresSessionOutcomes(db),
    gate: { grant: async () => ({ api, unit: async () => "unit" }) } as never,
    catalog: {
      connections: {},
      repositories: {
        app: { url: "https://github.com/acme/app.git", branch: "main" },
      },
    } as never,
    connections: () =>
      ({
        kind: "fixed",
        connection: { kind: "pat", quotaKey: async () => "unit" },
      }) as never,
    logger: { info() {}, warn() {} },
  }).runOnce();
  const [row] = await db.select().from(sessionOutcomes);
  return (row?.metadata as Record<string, unknown>).changes_environment;
}

test("its files say whether it changes the setup, and are read again only once it changed", async () => {
  Object.assign(github, { changedFiles: 2, page: () => ["a.ts", "b.ts"] });
  expect([await pass(), github.listed]).toEqual([false, 1]);
  expect([await pass(), github.listed]).toEqual([false, 1]);

  github.head = "b".repeat(40);
  github.page = () => ["a.ts", CONFIG_FILE];
  expect([await pass(), github.listed]).toEqual([true, 2]);
  github.base = "next";
  expect([await pass(), github.listed]).toEqual([true, 3]);
});

test("one of more files than GitHub lists is read through once, until it changes", async () => {
  Object.assign(github, { changedFiles: 3_001, page: () => PAGE });
  expect([await pass(), github.listed]).toEqual([undefined, 30]);
  expect([await pass(), github.listed]).toEqual([undefined, 30]);
  github.head = "b".repeat(40);
  expect([await pass(), github.listed]).toEqual([undefined, 60]);
});

test("GitHub's 429 on the files stops the reads until it says, and nothing is kept of it", async () => {
  const reset = new Date(Date.now() + 600_000);
  Object.assign(github, {
    changedFiles: 2,
    page: () => {
      throw new GitHubCallError("pull request files read", 429, null, {
        ...NO_LIMIT,
        reset,
      });
    },
  });
  expect([await pass(), github.listed]).toEqual([undefined, 1]);
  const [quota] = await db.select().from(outcomeRefreshQuotas);
  expect(quota?.pausedUntil).toEqual(reset);
  expect([await pass(), github.listed]).toEqual([undefined, 1]);

  await db.update(outcomeRefreshQuotas).set({ pausedUntil: null });
  github.page = () => ["a.ts", CONFIG_FILE];
  expect([await pass(), github.listed]).toEqual([true, 2]);
});
