import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { enqueueSlackProgress } from "@werft-ai/chat-slack";
import { DEFAULT_USER_LOCALE, slackWerftWord } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { createPostgresSlackOutboxStore } from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";

// A task thread's progress message while the model provider's 429 still says
// to wait: what it says, and that saying it runs no model and no turn.

const CONNECTION = "anthropic-main";
const MODEL = "claude-sonnet-5-5";
const word = (name: Parameters<typeof slackWerftWord>[1]) =>
  slackWerftWord(DEFAULT_USER_LOCALE, name);

let client: PGlite;
let db: PgliteDatabase<typeof tables>;
let session: string;

beforeEach(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema: tables });
  const workspace = crypto.randomUUID();
  const installation = crypto.randomUUID();
  session = crypto.randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0INSTALL')",
    [installation, workspace],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, app_id, redirect_url) VALUES ($1, $2, 'link', 'creating', 'A0APP', 'https://example.invalid/cb')",
    [crypto.randomUUID(), workspace],
  );
  await client.query(
    `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode, runtime_spec, model, spec_source, spec_source_digest, spec_digest)
     VALUES ($1, $2, 'owner', 'none', jsonb_build_object('connection', jsonb_build_object('id', $3::text)), $4, '{}'::jsonb, $5, $5)`,
    [
      session,
      workspace,
      CONNECTION,
      MODEL,
      crypto.randomUUID().replaceAll("-", ""),
    ],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, report_mode)
     VALUES ($1, $2, 'owner', $3, $4, $5, '1.1', 'C0ROOM', '1.1', '1.1', $6, 'release-1', 'progress')`,
    [
      crypto.randomUUID(),
      workspace,
      session,
      installation,
      crypto.randomUUID(),
      crypto.randomUUID(),
    ],
  );
  await client.query(
    "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 1, 'go', 'running')",
    [session],
  );
});

afterEach(async () => {
  await client.close();
});

const throttle = (model: string) =>
  schema.recordProviderThrottle(db as never, {
    call: { sessionId: session },
    model,
    retryAfterSeconds: 60,
  });

async function pass() {
  return enqueueSlackProgress({
    outbox: createPostgresSlackOutboxStore(db as never),
    consoleOrigin: null,
    limit: 10,
  });
}

async function shown() {
  const { rows } = await client.query<{ key: string; text: string }>(
    "SELECT dedupe_key AS key, split_part(body -> 'foot' ->> 'text', ' · ', 1) AS text FROM slack_outbox ORDER BY seq",
  );
  return rows.map(({ key, text }) => ({
    state: key.replace(/^progress:[^:]+:\d+:/, ""),
    text,
  }));
}

async function count(table: string) {
  const { rows } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${table}`,
  );
  return rows[0]?.n;
}

test("a running turn's message tells of the provider's wait in the server's own words, with no model call and no turn", async () => {
  await throttle(MODEL);
  expect(await pass()).toBe(1);
  expect(await shown()).toEqual([
    { state: "provider_wait:1", text: word("providerWait") },
  ]);
  expect(await count("turns")).toBe(1);
  for (const table of [
    "provider_exchanges",
    "provider_usage",
    "conversation_calls",
  ]) {
    expect([table, await count(table)]).toEqual([table, 0]);
  }
});

test("once the wait runs out, the message goes back to running", async () => {
  await throttle(MODEL);
  await pass();
  await client.exec(
    "UPDATE provider_throttles SET throttled_until = clock_timestamp() - interval '1 second'",
  );
  expect(await pass()).toBe(1);
  expect(await shown()).toEqual([
    { state: "provider_wait:1", text: word("providerWait") },
    { state: "running:1", text: word("running") },
  ]);
});

test("a wait on another model, or a turn not yet running, leaves the message as it was", async () => {
  await throttle("claude-haiku-5-5");
  await pass();
  expect(await shown()).toEqual([
    { state: "running:1", text: word("running") },
  ]);
  await client.exec("DELETE FROM slack_outbox");
  await client.exec("UPDATE turns SET status = 'queued'");
  await throttle(MODEL);
  await pass();
  expect(await shown()).toEqual([{ state: "queued:1", text: word("queued") }]);
});
