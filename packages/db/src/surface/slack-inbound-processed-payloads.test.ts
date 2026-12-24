import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { processedSlackInboundPayloadPurge } from "./slack-inbound-events.ts";

const HOUR_MS = 60 * 60_000;

let client: PGlite;
let db: Database;
let now: number;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  now = Date.now();
  // The workspace, agent and app the rows name are not under test.
  await client.exec("SET session_replication_role = replica");
});
afterEach(() => client.close());

/** A row as a release that kept a processed event's payload left it. */
const event = (status: string, payload = true) =>
  client.query(
    `INSERT INTO slack_inbound_events (id, workspace_id, agent_id, slack_app_id, team_id, app_id, event_id, event_type, status, payload, received_at)
     VALUES ($1, $2, $2, $2, 'T0', 'A0', $3, 'app_mention', $4, $5, now() - interval '40 days')`,
    [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      status,
      payload ? '{"event":{"text":"hi"}}' : null,
    ],
  );
const held = async () =>
  Object.fromEntries(
    (
      await client.query<{ status: string; n: number }>(
        "SELECT status, count(*)::int AS n FROM slack_inbound_events WHERE payload IS NOT NULL GROUP BY status",
      )
    ).rows.map(({ status, n }) => [status, n]),
  );
const purge = (options: { pageSize: number; budgetMs: number }) =>
  processedSlackInboundPayloadPurge({
    ...options,
    restMs: 24 * HOUR_MS,
    now: () => now,
  });

test("a processed event's old payload goes, page by page, and a received or failed one's stays", async () => {
  for (let i = 0; i < 7; i++) await event("processed");
  await event("processed", false);
  await event("received");
  await event("failed");
  expect(await purge({ pageSize: 3, budgetMs: 1_000 })(db)).toBe(7);
  expect(await held()).toEqual({ received: 1, failed: 1 });
});

test("a call stops at its time and the next goes on after its last page", async () => {
  for (let i = 0; i < 5; i++) await event("processed");
  const run = purge({ pageSize: 2, budgetMs: 0 });
  expect(await run(db)).toBe(2);
  expect(await run(db)).toBe(2);
  expect(await run(db)).toBe(1);
  expect(await held()).toEqual({});
});

test("at the end it rests a day, then walks again for a row left meanwhile", async () => {
  const run = purge({ pageSize: 10, budgetMs: 1_000 });
  await event("processed");
  expect(await run(db)).toBe(1);
  await event("processed");
  now += 23 * HOUR_MS;
  expect(await run(db)).toBe(0);
  now += 2 * HOUR_MS;
  expect(await run(db)).toBe(1);
  expect(await held()).toEqual({});
});
