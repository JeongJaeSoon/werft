import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { GitHubWebhookFailure } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  githubApps,
  githubWebhookDeliveries,
  githubWebhookMismatches,
  workspaces,
} from "../schema.ts";
import {
  createPostgresGitHubWebhookDeliveryStore,
  GITHUB_WEBHOOK_DELIVERIES_PER_WORKSPACE,
  GITHUB_WEBHOOK_MISMATCHES_PER_HOUR,
  type GitHubWebhookDeliveryStore,
  purgeGitHubWebhookDeliveries,
} from "./github-webhook-deliveries.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

let client: PGlite;
let db: Database;
let store: GitHubWebhookDeliveryStore;

const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();
const connection = { workspaceId, connectionId: randomUUID() };
const quiet = { workspaceId, connectionId: randomUUID() };
const elsewhere = {
  workspaceId: otherWorkspaceId,
  connectionId: randomUUID(),
};
const APP = 7;
const QUIET_APP = 8;

const ago = (ms: number) => new Date(Date.now() - ms);
const row = (
  at: Date,
  failure: GitHubWebhookFailure | null = null,
  to = connection,
) => ({
  id: randomUUID(),
  ...to,
  receivedAt: at,
  event: "push",
  repository: "acme/skills",
  failure,
});
const statusOf = async (appId = APP) =>
  (await store.statuses(workspaceId)).get(appId);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresGitHubWebhookDeliveryStore(db);
  await db.insert(workspaces).values([
    { id: workspaceId, slug: "acme", name: "Acme" },
    { id: otherWorkspaceId, slug: "other", name: "Other" },
  ]);
  await db.insert(githubApps).values(
    [
      { ...connection, appId: APP },
      { ...quiet, appId: QUIET_APP },
      { ...elsewhere, appId: APP },
    ].map(({ connectionId, ...app }) => ({
      id: connectionId,
      ...app,
      slug: "werft",
      name: "werft",
      htmlUrl: "https://github.test/apps/werft",
      apiBase: "https://api.github.test",
    })),
  );
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.delete(githubWebhookDeliveries);
  await db.delete(githubWebhookMismatches);
});

test("gives the webhook's last delivery and failures", async () => {
  await db.insert(githubWebhookDeliveries).values([
    row(ago(25 * HOUR_MS), "processing_failed"),
    row(ago(23 * HOUR_MS), "rate_limited"),
    row(ago(2 * HOUR_MS), "processing_failed"),
    // Another workspace's connection of the same App.
    row(ago(0), "body_unreadable", elsewhere),
  ]);
  expect(await statusOf()).toMatchObject({
    state: "failing",
    last: { failure: "processing_failed" },
    failed_24h: 2,
    mismatched: null,
  });
  await store.received({
    connections: [connection],
    event: "ping",
    repository: null,
    failure: null,
  });
  expect(await statusOf()).toMatchObject({
    state: "ok",
    last: { event: "ping", repository: null, failure: null },
    failed_24h: 2,
  });
  expect(await statusOf(QUIET_APP)).toEqual({
    state: "none",
    last: null,
    failed_24h: 0,
    mismatched: null,
  });
});

test("a delivery older than 7 days is not shown even before it is deleted", async () => {
  await db.insert(githubWebhookDeliveries).values(row(ago(7 * DAY_MS + 1000)));
  await db.insert(githubWebhookMismatches).values({
    connectionId: connection.connectionId,
    lastAt: ago(7 * DAY_MS + 1000),
    hours: {},
  });
  expect(await statusOf()).toMatchObject({
    state: "none",
    last: null,
    mismatched: null,
  });
});

test("a mismatched signature fails the state until a later delivery is taken", async () => {
  await db.insert(githubWebhookDeliveries).values(row(ago(HOUR_MS)));
  await store.mismatched([connection.connectionId]);
  expect(await statusOf()).toMatchObject({
    state: "failing",
    failed_24h: 0,
    mismatched: { count_24h: 1, at_least: false },
  });
  await db
    .insert(githubWebhookDeliveries)
    .values(row(new Date(Date.now() + 60_000)));
  expect(await statusOf()).toMatchObject({
    state: "ok",
    mismatched: { count_24h: 1 },
  });
});

test("a flood of mismatched signatures stays one row, whose writes stop at the hour's limit", async () => {
  const hour = Math.floor(Date.now() / HOUR_MS);
  const lastAt = ago(HOUR_MS);
  const full = GITHUB_WEBHOOK_MISMATCHES_PER_HOUR;
  // The next hour too, in case it turns during the test.
  await db.insert(githubWebhookMismatches).values({
    connectionId: connection.connectionId,
    lastAt,
    hours: { [hour - 24]: 9, [hour]: full - 1, [hour + 1]: full - 1 },
  });
  await store.mismatched([connection.connectionId]);
  const [counted] = await db.select().from(githubWebhookMismatches);
  expect(counted?.lastAt.getTime()).toBeGreaterThan(lastAt.getTime());
  expect(Object.keys(counted?.hours ?? {})).not.toContain(String(hour - 24));
  expect(Object.values(counted?.hours ?? {})).toContain(full);
  const version = () =>
    client.query("SELECT ctid, xmax FROM github_webhook_mismatches");
  const before = (await version()).rows;
  for (let sent = 0; sent < 5; sent += 1) {
    await store.mismatched([connection.connectionId]);
  }
  expect(await db.select().from(githubWebhookMismatches)).toEqual([
    counted as NonNullable<typeof counted>,
  ]);
  // Not even a lock on the row.
  expect((await version()).rows).toEqual(before);
  expect((await statusOf())?.mismatched?.at_least).toBe(true);
});

test("the purge deletes what is past 7 days, and a dry run only counts it", async () => {
  await db
    .insert(githubWebhookDeliveries)
    .values([row(ago(8 * DAY_MS)), row(ago(6 * DAY_MS))]);
  await db.insert(githubWebhookMismatches).values([
    {
      connectionId: connection.connectionId,
      lastAt: ago(8 * DAY_MS),
      hours: {},
    },
    { connectionId: quiet.connectionId, lastAt: ago(6 * DAY_MS), hours: {} },
  ]);
  expect(await purgeGitHubWebhookDeliveries(db, { dryRun: true })).toBe(1);
  expect(await db.$count(githubWebhookDeliveries)).toBe(2);
  expect(await db.$count(githubWebhookMismatches)).toBe(2);
  expect(await purgeGitHubWebhookDeliveries(db, { dryRun: false })).toBe(1);
  expect(await db.$count(githubWebhookDeliveries)).toBe(1);
  expect(
    (await db.select().from(githubWebhookMismatches)).map(
      (one) => one.connectionId,
    ),
  ).toEqual([quiet.connectionId]);
});

test("past a workspace's limit the last day's failures and each App's newest delivery stay", async () => {
  const limit = GITHUB_WEBHOOK_DELIVERIES_PER_WORKSPACE;
  await db.insert(githubWebhookDeliveries).values([
    // Older than everything else, and all this App ever got.
    row(ago(5 * DAY_MS), null, quiet),
    row(ago(20 * HOUR_MS), "processing_failed"),
    ...Array.from({ length: limit }, (_, at) => row(ago(at * 1000))),
    row(ago(0), null, elsewhere),
  ]);
  expect(await purgeGitHubWebhookDeliveries(db, { dryRun: false })).toBe(2);
  expect(await db.$count(githubWebhookDeliveries)).toBe(limit + 1);
  expect((await statusOf())?.failed_24h).toBe(1);
  expect((await statusOf(QUIET_APP))?.state).toBe("ok");
});
