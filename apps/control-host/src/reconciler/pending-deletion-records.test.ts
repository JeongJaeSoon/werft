import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { deleteRecordsAsV0616 } from "@werft-ai/db/testing/conversation-records";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  appliedRecordId,
  deletionRecord,
  deletionRecordKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { bucketServer } from "../testing/bucket-server.ts";
import { reconcilerPass } from "./main.ts";

const WORKSPACE = randomUUID();
const APP = { appId: "A0APP", teamId: "T0TEAM" };

let client: PGlite;
let bucket: ReturnType<typeof bucketServer>;
let sink: MemoryLogSink;

beforeEach(async () => {
  client = await migratedPGlite();
  bucket = bucketServer();
  sink = new MemoryLogSink();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
    [WORKSPACE],
  );
});
afterEach(async () => {
  await bucket.stop();
  await client.close();
});

const pass = (dryRun = false) =>
  reconcilerPass(
    drizzle(client, { schema: tables }) as unknown as NodePgDatabase<
      typeof tables
    >,
    bucket.environment,
    createLogger({ sinks: [sink] }),
    dryRun,
  );
const logged = (level: string) =>
  sink.records.filter((record) => record.level === level);

/** A message deleted in Slack at `at` while the store was away. */
async function waitingRecord(at: Date) {
  const record = deletionRecord({
    workspace_id: WORKSPACE,
    kind: "slack_message_deleted",
    at,
    team_id: APP.teamId,
    channel_id: "C0ONE",
    ts: "1700000000.000100",
  });
  const key = deletionRecordKey(record);
  await client.query(
    "INSERT INTO pending_deletion_records (record_id, body, written_at) VALUES ($1, $2, $3)",
    [appliedRecordId(key), JSON.stringify(record), at],
  );
  return key;
}
const waiting = async () =>
  (await client.query("SELECT 1 FROM pending_deletion_records")).rows.length;

describe("deletion records of a reconciler pass", () => {
  test("one that waited for the store is written, and waits no more", async () => {
    const key = await waitingRecord(new Date());
    await pass();
    expect(bucket.keys).toEqual([key]);
    expect(await waiting()).toBe(0);
    expect(
      logged("info").find(({ message }) => message.includes("records written"))
        ?.fields,
    ).toMatchObject({ records: 1 });
  });

  test("while the store is away the pass ends, and warns since when the oldest waits", async () => {
    const oldest = new Date("2026-12-23T01:02:03.000Z");
    await waitingRecord(new Date("2026-12-23T02:00:00.000Z"));
    await waitingRecord(oldest);
    bucket.state.failing = 403;
    await pass();
    expect(await waiting()).toBe(2);
    expect(
      logged("warn").find(({ message }) => message.includes("still wait"))
        ?.fields,
    ).toMatchObject({ oldest_at: oldest.toISOString() });
  });

  test("a dry run writes none", async () => {
    await waitingRecord(new Date());
    await pass(true);
    expect(bucket.keys).toEqual([]);
    expect(await waiting()).toBe(1);
  });

  test("what an earlier delete of a conversation's records left goes, but not in a dry run", async () => {
    // The agent and the app the rows name are not under test.
    await client.exec(`
      SET session_replication_role = replica;
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      SELECT gen_random_uuid(), id, '${APP.appId}', '${APP.teamId}' FROM workspaces;
      INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
      SELECT gen_random_uuid(), id, gen_random_uuid(), 'channel', '${APP.teamId}', 'C0ONE'
      FROM workspaces;
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, conversation_turn_id)
      SELECT gen_random_uuid(), i.workspace_id, c.agent_id, gen_random_uuid(), i.id, 'conversation_reply', 'C0ONE', '1.000001', '{"text":"deleted answer"}', 'one', 'sent', gen_random_uuid()
      FROM slack_installations i, conversations c`);
    const [conversation] = (
      await client.query<{ id: string }>("SELECT id FROM conversations")
    ).rows;
    await deleteRecordsAsV0616(
      drizzle(client, { schema: tables }) as unknown as schema.Database,
      { conversationId: conversation?.id as string, admin: randomUUID() },
    );
    await client.exec("RESET session_replication_role");
    const left = async () =>
      (await client.query("SELECT 1 FROM slack_outbox")).rows.length;
    await pass(true);
    expect(await left()).toBe(1);
    await pass();
    expect(await left()).toBe(0);
    expect(
      logged("info").find(({ message }) => message.includes("earlier deletes"))
        ?.fields,
    ).toMatchObject({ conversations: 1 });
  });

  test("the purge of a removed Slack install writes its own, and while the store is away deletes nothing and says the rest waits", async () => {
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
      [randomUUID(), WORKSPACE, APP.appId, APP.teamId],
    );
    // The app and the agent the message names are not under test.
    await client.exec(`
      SET session_replication_role = replica;
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
      SELECT gen_random_uuid(), workspace_id, gen_random_uuid(), gen_random_uuid(), id, 'reply', 'C0ONE', '', '{"text":"unsent words"}', 'one', 'failed'
      FROM slack_installations;
      RESET session_replication_role`);
    await schema
      .createPostgresSlackInstallStore(
        drizzle(client, { schema: tables }) as unknown as schema.Database,
      )
      .revokeInstallation(APP);
    await client.exec(
      "UPDATE slack_uninstall_purges SET purge_after = now() - interval '1 hour'",
    );
    const text = async () =>
      (
        await client.query<{ text: string }>(
          "SELECT body ->> 'text' AS text FROM slack_outbox",
        )
      ).rows[0]?.text;

    bucket.state.failing = 403;
    await pass();
    expect(await text()).toBe("unsent words");
    expect(logged("warn").map(({ message }) => message)).toContain(
      "Removed Slack install purge stopped until its next run: a deletion record could not be written, so what is left stays past its day",
    );

    bucket.state.failing = null;
    await pass();
    expect(await text()).toBe("");
    expect(bucket.keys).toEqual([
      expect.stringMatching(/^deletions\/slack-install\//),
    ]);
  });
});
