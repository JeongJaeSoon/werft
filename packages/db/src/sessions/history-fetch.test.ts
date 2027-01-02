import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresSlackOutboxStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { recordHistoryFetch } from "./history-fetch.ts";

// What the screen and the Slack thread are told while a worker that restores a
// session is long at fetching its history.

const CATALOG = testSessionCatalog({
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let ownerId: string;
let worker: Awaited<ReturnType<typeof claimedSession>>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG, {
    historyFetches: (fence, fetching) =>
      recordHistoryFetch(db, fence, fetching),
  });
  ownerId = crypto.randomUUID();
  worker = await claimedSession(db, gateway, { ownerId });
  // Only the rows the progress read takes.
  await client.exec("SET session_replication_role = replica");
  const workspace = crypto.randomUUID();
  const installation = crypto.randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0INSTALL')",
    [installation, workspace],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, app_id, redirect_url) VALUES ($1, $2, 'link', 'creating', 'A0APP', 'https://example.invalid/cb')",
    [crypto.randomUUID(), workspace],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, report_mode)
     VALUES ($1, $2, 'owner', $3, $4, $5, '1.1', 'C0ROOM', '1.1', '1.1', $6, 'release-1', 'progress')`,
    [
      crypto.randomUUID(),
      workspace,
      worker.sessionId,
      installation,
      crypto.randomUUID(),
      crypto.randomUUID(),
    ],
  );
});

afterEach(async () => {
  await client.close();
});

function fence() {
  const { kind: _kind, ...rest } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  return rest;
}

/** What the screen says it waits for, and what the thread's message should. */
async function shown() {
  const detail = await createPostgresSessionReader(db).getSession(
    ownerId,
    worker.sessionId,
  );
  const due = await createPostgresSlackOutboxStore(db).progressDue?.(
    10,
    30_000,
  );
  return [detail?.wait_reason, due?.map(({ state }) => state)];
}

const attemptRow = () => eq(attempts.id, fence().attemptId);

test("both say so from when the worker tells until it says it stopped", async () => {
  expect(await shown()).toEqual([null, ["queued:1"]]);

  await recordHistoryFetch(db, fence(), true);
  expect(await shown()).toEqual(["fetching_history", ["history_fetch:1"]]);

  await recordHistoryFetch(db, fence(), false);
  expect(await shown()).toEqual([null, ["queued:1"]]);
});

test("a worker reaches it through its own route, and another session's may not", async () => {
  await gateway.historyFetch(worker.principal, {
    ...worker.scope,
    fetching: true,
  });
  expect((await shown())[0]).toBe("fetching_history");

  await expect(
    gateway.historyFetch(worker.principal, {
      ...worker.scope,
      session_id: crypto.randomUUID(),
      fetching: false,
    }),
  ).rejects.toThrow();
  expect((await shown())[0]).toBe("fetching_history");
});

test.each([
  ["its lease ran out", { leaseExpiresAt: sql`now() - interval '1 second'` }],
  ["it ended without saying", { state: "released" }],
  ["its engine runs", { state: "running" }],
])("neither says so any more once %s", async (_name, change) => {
  await recordHistoryFetch(db, fence(), true);

  await db.update(attempts).set(change).where(attemptRow());

  expect(await shown()).toEqual([null, ["queued:1"]]);
});

test("a worker that lost the session changes nothing", async () => {
  const held = fence();
  await recordHistoryFetch(
    db,
    { ...held, leaseEpoch: held.leaseEpoch - 1 },
    true,
  );

  expect(await shown()).toEqual([null, ["queued:1"]]);
});
