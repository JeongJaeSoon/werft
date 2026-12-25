import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { conversationIdSchema } from "@werft-ai/contracts";
import { deletionRecordKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { purgeJudgmentBuffer } from "../conversations/judgment-buffer.ts";
import { storePendingRecords } from "../deletion-records.ts";
import { createPostgresSessionCleanup } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSessionPurge } from "../sessions/cleanup-purge.ts";
import { removeAllRecordsRecorded } from "../testing/conversation-records.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { slackSessionCloseParticipation } from "./session-close-participation.ts";
import { slackSessionPurgeParticipation } from "./session-purge-participation.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const CONVERSATION = conversationIdSchema.parse(randomUUID());
const ADMIN = "admin@example.invalid";
const KEY = { workspaceId: WORKSPACE, appId: "A0APP", teamId: "T0TEAM" };
const PLACE = {
  workspaceId: WORKSPACE,
  teamId: KEY.teamId,
  channelId: "C0ONE",
};
const TS = "1700000000.000100";
const DAY = 24 * 60 * 60_000;

describe("what was deleted since the backup a database is restored from", () => {
  let backup: Blob | File;
  let sessionId: string;
  const open: PGlite[] = [];

  beforeAll(async () => {
    const client = await migratedPGlite();
    // The rows the seeded rows name are not what is under test.
    await client.exec("SET session_replication_role = replica");
    const db = drizzle(client, { schema }) as unknown as Database;
    const q = (text: string, values: unknown[]) => client.query(text, values);
    const admin = randomUUID();
    const topic = randomUUID();
    const line = randomUUID();

    await q("INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')", [
      WORKSPACE,
    ]);
    await q(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'a')",
      [admin, ADMIN],
    );
    await q(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
      [WORKSPACE, admin],
    );
    await registerSlackInstallation(db, KEY);
    await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
    await q(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'created', $4, '1.2', 'https://console.example/cb')`,
      [randomUUID(), WORKSPACE, AGENT, KEY.appId],
    );
    await q(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', $4, $5)`,
      [CONVERSATION, WORKSPACE, AGENT, PLACE.teamId, PLACE.channelId],
    );
    await q(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
       VALUES ($1, $2, $3, $4, 'channel')`,
      [topic, WORKSPACE, AGENT, CONVERSATION],
    );
    await q(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, body, buffer_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'slack_user', 'U0PERSON', 'held text', now() + interval '30 days')`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        topic,
        PLACE.teamId,
        PLACE.channelId,
        TS,
      ],
    );
    await q(
      `INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version)
       VALUES ($1, $2, $3, 1)`,
      [WORKSPACE, PLACE.teamId, PLACE.channelId],
    );
    await q(
      `INSERT INTO channel_summary_lines (id, workspace_id, team_id, channel_id, origin_id, text, written_by_agent_id, from_version)
       VALUES ($1, $2, $3, $4, $1, 'summed text', $5, 1)`,
      [line, WORKSPACE, PLACE.teamId, PLACE.channelId, AGENT],
    );

    ({ sessionId } = await newPartitionedSession(db, "restored"));
    await q(
      `UPDATE sessions SET admission_state = 'closed', status = 'stopped',
         workspace_id = $2, title = 'session title' WHERE id = $1`,
      [sessionId, WORKSPACE],
    );
    await q(
      "UPDATE turns SET status = 'completed', message = 'turn text' WHERE session_id = $1",
      [sessionId],
    );
    backup = await client.dumpDataDir("none");
    await client.close();
  }, 120_000);

  afterEach(async () => {
    for (const client of open.splice(0)) await client.close();
  });

  /** The backup with `change` made to it, as one taken a little later. */
  async function backupWith(change: string) {
    const client = await PGlite.create({ loadDataDir: backup });
    open.push(client);
    await client.exec("SET session_replication_role = replica");
    await client.exec(change);
    return client.dumpDataDir("none");
  }

  /** A database as the backup has it, and the texts it holds. */
  async function restored(from: Blob | File = backup) {
    const client = await PGlite.create({ loadDataDir: from });
    open.push(client);
    const db = drizzle(client, { schema }) as unknown as Database;
    const texts = async () =>
      (
        await client.query<{ text: string }>(`
          SELECT body AS text FROM conversation_inputs WHERE body IS NOT NULL
          UNION ALL SELECT text FROM channel_summary_lines
          UNION ALL SELECT title FROM sessions WHERE title IS NOT NULL
          UNION ALL SELECT message FROM turns WHERE message <> ''
          ORDER BY 1`)
      ).rows.map((row) => row.text);
    return { client, db, texts };
  }

  type Bucket = ReturnType<typeof deletionBucket>;

  /** What the API does with the bucket's records before it takes a request. */
  const start = async (db: Database, bucket: Bucket) =>
    applyDeletionRecords(db, bucket.store, await bucket.store.list(), (key) => {
      throw new Error(`cannot apply ${key}`);
    });

  /** One run of the session purge job. */
  async function purgeSessions(
    db: Database,
    bucket: Bucket,
    onFailure?: (error: unknown) => void,
  ) {
    const purge = createPostgresSessionPurge(
      db,
      bucket.store,
      slackSessionCloseParticipation,
      slackSessionPurgeParticipation,
    );
    const { claimed } = await purge.claim(onFailure);
    for (const claim of claimed) {
      await purge.finish(claim, {
        rows: await purge.rows(claim.sessionId),
        objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
      });
    }
    return claimed.length;
  }

  const unusedSession = (db: Database, id = sessionId) =>
    seedSessionCleanup(db, {
      sessionId: id,
      workspaceId: WORKSPACE,
      state: "deleted",
      purgeAfter: new Date(Date.now() - DAY),
    });

  const deleteInSlack = (db: Database, bucket: Bucket, ts = TS) =>
    createPostgresSlackSourceMarkStore(db, bucket.store).markDeleted({
      ...PLACE,
      ts,
      at: new Date(),
    });

  const deleteRecords = (db: Database, bucket: Bucket) =>
    removeAllRecordsRecorded(db, bucket.store, {
      id: CONVERSATION,
      workspaceId: WORKSPACE,
    });

  /** One pass of the delete booked when the app was removed. */
  const uninstallPass = (
    db: Database,
    bucket: Bucket,
    onFailure = (error: unknown): void => {
      throw error;
    },
  ) =>
    createPostgresSlackUninstallPurge(db, bucket.store).run(
      new Date(Date.now() + 60 * DAY),
      onFailure,
    );

  async function removeApp(db: Database, bucket: Bucket) {
    await createPostgresSlackInstallStore(db).revokeInstallation(KEY);
    return uninstallPass(db, bucket);
  }

  const one = async (client: PGlite, query: string) =>
    (await client.query<{ value: unknown }>(query)).rows[0]?.value;
  const pending = (client: PGlite) =>
    one(client, "SELECT count(*)::int AS value FROM pending_deletion_records");
  const cleanup = (client: PGlite) =>
    one(client, "SELECT state AS value FROM session_cleanups");
  const installStatus = (client: PGlite) =>
    one(client, "SELECT status AS value FROM slack_installations");

  const everything = ["held text", "session title", "summed text", "turn text"];

  /** One of each row the app brings in, an hour before now and one after. */
  const rowsBeforeAndAfter = () =>
    [
      { name: "early", at: "now() - interval '1 hour'", second: 1650000000 },
      { name: "later", at: "now() + interval '1 hour'", second: 1800000000 },
    ]
      .map(({ name, at, second }, index) => {
        const turn = randomUUID();
        const message = (ts: string) =>
          JSON.stringify({
            team_id: PLACE.teamId,
            channel_id: PLACE.channelId,
            ts,
          });
        const place = `'${WORKSPACE}', '${AGENT}', '${PLACE.teamId}', '${PLACE.channelId}'`;
        return `
        INSERT INTO conversation_inputs (id, topic_id, workspace_id, agent_id, slack_team_id, slack_channel_id, seq, slack_ts, requester_kind, requester_id, body, buffer_expires_at, received_at)
        SELECT gen_random_uuid(), id, ${place}, ${index + 2}, '${second}.000001', 'slack_user', 'U0PERSON', '${name}', now() + interval '1 day', ${at}
        FROM conversation_topics;
        INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, slack_installation_id, sources, created_at)
        SELECT '${turn}', t.workspace_id, t.agent_id, t.conversation_id, t.id, 'm2', 'running', 'slack_user', '${name}', i.id, '{"direct":[${message(`${second}.000002`)}]}', ${at}
        FROM conversation_topics t, slack_installations i;
        INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until, input_unanswered_at, outcome, ended_at)
        SELECT '${turn}', gen_random_uuid(), 1, id, 'ended', now(), 0, '\\x01', '\\x02', now() + interval '7 days', now(), '{"kind":"not_taken"}', now()
        FROM conversation_topics;
        INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id, created_at)
        VALUES (${place}, '${second}.000003', 'mention', '${turn}', ${at});
        INSERT INTO conversation_judgments (id, workspace_id, agent_id, slack_team_id, slack_channel_id, conversation_id, grade, refs, prompt_version, outcome, decision, reason, judged_at, target_ts, created_at)
        VALUES (gen_random_uuid(), ${place}, '${CONVERSATION}', 'buffer_m1', '{${second}.000004}', 3, 'judged', 'speak', 'needs_agent', now(), '${second}.000004', ${at});
        INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, created_at)
        SELECT gen_random_uuid(), workspace_id, '${AGENT}', gen_random_uuid(), id, 'reply', '${PLACE.channelId}', '', '{"text":"${name}"}', '${turn}', 'failed', ${at}
        FROM slack_installations;
        INSERT INTO turns (session_id, sequence, message, status, channel, slack_message, created_at)
        VALUES ('${sessionId}', ${index + 2}, '${name}', 'completed', 'slack', '${message(`${second}.000005`)}', ${at});`;
      })
      .join("");

  test.each<
    [string, (db: Database, bucket: Bucket) => Promise<unknown>, string[]]
  >([
    [
      "an unused session, purged",
      async (db, bucket) => {
        await unusedSession(db);
        await purgeSessions(db, bucket);
      },
      ["held text", "summed text"],
    ],
    [
      "a message deleted in Slack",
      (db, bucket) => deleteInSlack(db, bucket),
      ["session title", "summed text", "turn text"],
    ],
    ["a conversation's records", deleteRecords, ["session title", "turn text"]],
    [
      "what a removed Slack app had brought in",
      removeApp,
      ["session title", "turn text"],
    ],
  ])("is deleted again, once: %s", async (_name, remove, left) => {
    const bucket = deletionBucket();
    const original = await restored();
    expect(await original.texts()).toEqual(everything);
    await remove(original.db, bucket);
    expect(await original.texts()).toEqual(left);
    expect(await start(original.db, bucket)).toBe(0);

    const older = await restored();
    expect(await older.texts()).toEqual(everything);
    expect(await start(older.db, bucket)).toBe(1);
    // A session's texts are hidden from the start on, and go with the job.
    await purgeSessions(older.db, bucket);
    expect(await older.texts()).toEqual(left);
    expect(await start(older.db, bucket)).toBe(0);

    expect(bucket.objects.size).toBe(1);
    const [stored] = [...bucket.objects.values()];
    for (const text of [...everything, ADMIN, "U0PERSON"]) {
      expect(stored).not.toContain(text);
    }
  });

  test("a session open in the backup is closed and hidden before a request is taken", async () => {
    const bucket = deletionBucket();
    const original = await restored();
    await unusedSession(original.db);
    await purgeSessions(original.db, bucket);

    const older = await restored(
      await backupWith(
        "UPDATE sessions SET admission_state = 'active', status = 'idle'",
      ),
    );
    await start(older.db, bucket);
    expect(await cleanup(older.client)).toBe("purging");
    expect(
      await one(older.client, "SELECT admission_state AS value FROM sessions"),
    ).toBe("closed");
  });

  test("a purge under way in the restored database keeps its claim", async () => {
    const bucket = deletionBucket();
    const original = await restored();
    await unusedSession(original.db);
    await purgeSessions(original.db, bucket);

    const { client, db } = await restored();
    await unusedSession(db);
    await client.exec(
      "UPDATE session_cleanups SET state = 'purging', purge_claimed_at = now()",
    );
    await start(db, bucket);
    expect(
      await one(
        client,
        "SELECT purge_claimed_at > 'epoch' AS value FROM session_cleanups",
      ),
    ).toBe(true);
  });

  test("a purge whose record may be stored has begun: the cleanup shows the session to nobody again, so that no start deletes what is shown", async () => {
    const bucket = deletionBucket();
    bucket.state.mute = true;
    const { client, db, texts } = await restored();
    await unusedSession(db);
    const failures: unknown[] = [];
    expect(
      await purgeSessions(db, bucket, (error) => void failures.push(error)),
    ).toBe(0);
    expect(failures).toHaveLength(1);
    expect(bucket.objects.size).toBe(1);

    // The cleanup did not run for a day: it shows what it had hidden.
    await client.exec(
      "INSERT INTO session_cleanup_sweep (id, last_run_at) VALUES (true, now() - interval '2 days')",
    );
    await createPostgresSessionCleanup(db).apply(90);
    expect(await cleanup(client)).toBe("purging");
    expect(await texts()).toEqual(everything);

    bucket.state.mute = false;
    await start(db, bucket);
    await client.exec("UPDATE session_cleanups SET purge_claimed_at = 'epoch'");
    expect(await purgeSessions(db, bucket)).toBe(1);
    expect(bucket.objects.size).toBe(1);
    expect(await start(db, bucket)).toBe(0);
  });

  test("a session a person brought back is neither recorded nor deleted by a restore", async () => {
    const bucket = deletionBucket();
    const { db, texts } = await restored();
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: WORKSPACE,
      state: "restored",
      purgeAfter: new Date(Date.now() - DAY),
    });
    expect(await purgeSessions(db, bucket)).toBe(0);
    expect(bucket.objects.size).toBe(0);
    expect(await start(db, bucket)).toBe(0);
    expect(await texts()).toEqual(everything);
  });

  test("a purge an older release began is recorded when it is taken over", async () => {
    const bucket = deletionBucket();
    const { client, db } = await restored();
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: WORKSPACE,
      state: "purging",
      purgeAfter: new Date(Date.now() - DAY),
    });
    await client.exec(
      "UPDATE session_cleanups SET purge_claimed_at = now() - interval '1 hour'",
    );
    expect(await purgeSessions(db, bucket)).toBe(1);
    expect(bucket.records()).toMatchObject([{ session_id: sessionId }]);
  });

  test("a message deleted in Slack while the store is away goes at once, is recorded when the store is back, and then stays gone after a restore", async () => {
    const bucket = deletionBucket();
    const { client, db, texts } = await restored();
    const left = ["session title", "summed text", "turn text"];
    bucket.state.down = true;
    expect(await deleteInSlack(db, bucket)).toBe("recorded");
    expect(await texts()).toEqual(left);
    expect(await storePendingRecords(db, bucket.store)).toMatchObject({
      stored: 0,
      oldestLeft: expect.any(Date),
      error: expect.any(Error),
    });
    expect(bucket.objects.size).toBe(0);

    bucket.state.down = false;
    expect(await storePendingRecords(db, bucket.store)).toEqual({
      stored: 1,
      oldestLeft: null,
    });
    expect(await pending(client)).toBe(0);

    const older = await restored();
    expect(await start(older.db, bucket)).toBe(1);
    expect(await older.texts()).toEqual(left);
    // Its record is in the bucket: there is no other to write.
    expect(await pending(older.client)).toBe(0);
  });

  test("a message deleted in Slack is recorded right after its delete, and no row is left to write", async () => {
    const bucket = deletionBucket();
    const { client, db } = await restored();
    await deleteInSlack(db, bucket);
    expect(bucket.records()).toMatchObject([
      { kind: "slack_message_deleted", ts: TS },
    ]);
    expect(await pending(client)).toBe(0);
  });

  test.each([
    [
      "a summary line",
      `DELETE FROM conversation_inputs;
       INSERT INTO channel_summary_line_sources (line_id, input_id, workspace_id, team_id, channel_id, ts, speaker_kind, speaker_id)
       SELECT id, gen_random_uuid(), workspace_id, team_id, channel_id, '${TS}', 'slack_user', 'U0PERSON' FROM channel_summary_lines`,
      "summed text",
    ],
    ["a held message", "DELETE FROM channel_summary_lines", "held text"],
  ])(
    "a message Werft had as %s alone leaves a record, and stays gone after a restore",
    async (_name, change, text) => {
      const bucket = deletionBucket();
      const taken = await backupWith(change);
      const original = await restored(taken);
      expect(await original.texts()).toContain(text);
      await deleteInSlack(original.db, bucket);
      expect(bucket.objects.size).toBe(1);

      const older = await restored(taken);
      await start(older.db, bucket);
      expect(await older.texts()).toEqual(["session title", "turn text"]);
    },
  );

  test("a message Werft has nothing of leaves no record, nor does any where there is no object store", async () => {
    const bucket = deletionBucket();
    const { client, db } = await restored();
    await deleteInSlack(db, bucket, "1600000000.000100");
    expect(bucket.state.writes).toBe(0);
    await createPostgresSlackSourceMarkStore(db, "disabled").markDeleted({
      ...PLACE,
      ts: TS,
      at: new Date(),
    });
    expect(await pending(client)).toBe(0);
  });

  test("a removed post of an agent's is recorded, and marked after a restore", async () => {
    const bucket = deletionBucket();
    const ts = "1700000000.000900";
    const taken = await backupWith(`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, slack_ts)
      SELECT gen_random_uuid(), workspace_id, '${AGENT}', gen_random_uuid(), id, 'reply', '${PLACE.channelId}', '1.0', '{"text":"an answer"}', 'reply:own', 'sent', '${ts}'
      FROM slack_installations`);
    const original = await restored(taken);
    await deleteInSlack(original.db, bucket, ts);
    const older = await restored(taken);
    expect(await start(older.db, bucket)).toBe(1);
    expect(
      await one(older.client, "SELECT ts AS value FROM deleted_sources"),
    ).toBe(ts);
  });

  test("a message Werft had already let go when Slack deleted it leaves no record, and goes again by the same retention after a restore", async () => {
    const bucket = deletionBucket();
    const taken = await backupWith(`
      DELETE FROM channel_summary_lines;
      INSERT INTO agents (id, workspace_id, managing_team_id, slug, name)
      VALUES ('${AGENT}', '${WORKSPACE}', gen_random_uuid(), 'agent', 'agent')`);
    const retention = (db: Database) =>
      purgeJudgmentBuffer(db, { limit: 10, dryRun: false });
    const original = await restored(taken);
    expect(await retention(original.db)).toMatchObject({ unlistened: 1 });
    await deleteInSlack(original.db, bucket);
    expect(bucket.objects.size).toBe(0);

    const older = await restored(taken);
    await start(older.db, bucket);
    expect(await older.texts()).toContain("held text");
    expect(await retention(older.db)).toMatchObject({ unlistened: 1 });
    expect(await older.texts()).toEqual(["session title", "turn text"]);
  });

  test("a record of a workspace the backup does not have yet keeps no start from finishing", async () => {
    const bucket = deletionBucket();
    await deleteInSlack((await restored()).db, bucket);
    const older = await restored(
      await backupWith("DELETE FROM workspaces; DELETE FROM memberships"),
    );
    expect(await start(older.db, bucket)).toBe(1);
  });

  test.each([
    ["a deleted message", deleteInSlack],
    ["a conversation's records", deleteRecords],
  ])(
    "a start that dies before it stops the sessions of %s leaves them to the next",
    async (_name, remove) => {
      const bucket = deletionBucket();
      const taken = await backupWith(`
      UPDATE sessions SET admission_state = 'active', status = 'idle';
      UPDATE turns SET sources = '{"direct":[],"inherited":[{"team_id":"${PLACE.teamId}","channel_id":"${PLACE.channelId}","ts":"${TS}"}]}'`);
      await remove((await restored(taken)).db, bucket);

      const { client, db } = await restored(taken);
      await client.exec(`
      CREATE FUNCTION die() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'the start died'; END $$;
      CREATE TRIGGER die BEFORE UPDATE ON sessions
        FOR EACH ROW EXECUTE FUNCTION die()`);
      await expect(start(db, bucket)).rejects.toThrow();
      const stopped = () =>
        one(
          client,
          "SELECT source_deleted_at IS NOT NULL AS value FROM sessions",
        );
      expect(await stopped()).toBe(false);

      await client.exec("DROP TRIGGER die ON sessions");
      expect(await start(db, bucket)).toBe(1);
      expect(await stopped()).toBe(true);
    },
  );

  test("with the store away a purge deletes nothing of its target, leaves the rest of the pass, and is done once the store is back", async () => {
    const bucket = deletionBucket();
    bucket.state.down = true;
    const { client, db, texts } = await restored();
    const { sessionId: second } = await newPartitionedSession(db, "second");
    await client.query(
      "UPDATE sessions SET admission_state = 'closed', status = 'stopped', workspace_id = $2 WHERE id = $1",
      [second, WORKSPACE],
    );
    await client.query(
      "UPDATE turns SET status = 'completed', message = 'second text' WHERE session_id = $1",
      [second],
    );
    const before = await texts();
    const failures: unknown[] = [];

    await unusedSession(db);
    await unusedSession(db, second);
    const failed = (error: unknown) => void failures.push(error);
    expect(await purgeSessions(db, bucket, failed)).toBe(0);
    expect(failures).toHaveLength(1);
    expect(bucket.state.writes).toBe(1);
    expect(
      (await client.query("SELECT state FROM session_cleanups ORDER BY state"))
        .rows,
    ).toEqual([{ state: "deleted" }, { state: "purging" }]);

    const other = { ...KEY, appId: "A0OTHER" };
    await registerSlackInstallation(db, other);
    await client.exec(`
      SET session_replication_role = replica;
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
      SELECT gen_random_uuid(), workspace_id, '${AGENT}', gen_random_uuid(), id, 'reply', 'C0ONE', '', '{"text":"said"}', id::text, 'failed'
      FROM slack_installations;
      RESET session_replication_role`);
    for (const key of [KEY, other]) {
      await createPostgresSlackInstallStore(db).revokeInstallation(key);
    }
    // One of the two: the pass stops at the first the store does not take.
    expect(await uninstallPass(db, bucket, failed)).toEqual({
      finished: 0,
      waiting: 0,
      failed: 1,
    });
    expect(await texts()).toEqual(before);

    bucket.state.down = false;
    await client.query(
      "UPDATE session_cleanups SET purge_claimed_at = 'epoch' WHERE state = 'purging'",
    );
    expect(await purgeSessions(db, bucket)).toBe(2);
    expect(await uninstallPass(db, bucket)).toMatchObject({ finished: 2 });
    expect(await texts()).toEqual([]);
  });

  test("an app removal that finds nothing left to delete is carried over too, and leaves one record however often the cleanup runs", async () => {
    const bucket = deletionBucket();
    const { db } = await restored(
      await backupWith(
        "DELETE FROM conversation_inputs; DELETE FROM channel_summary_lines; DELETE FROM channel_summaries",
      ),
    );
    expect(await removeApp(db, bucket)).toMatchObject({ finished: 1 });
    expect(await uninstallPass(db, bucket)).toMatchObject({ finished: 0 });
    expect(bucket.objects.size).toBe(1);

    const older = await restored();
    await start(older.db, bucket);
    expect(await older.texts()).toEqual(["session title", "turn text"]);
    expect(await installStatus(older.client)).toBe("revoked");
  });

  test("an app removal that has made only its first pass is carried over, and the install reads as removed", async () => {
    const bucket = deletionBucket();
    const taken = await backupWith(`
      INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
      SELECT gen_random_uuid(), workspace_id, '${AGENT}', 'slack_bot', id, 'U0BOT', 'slack/bot'
      FROM slack_installations;
      INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, slack_installation_id)
      SELECT gen_random_uuid(), t.workspace_id, t.agent_id, t.conversation_id, t.id, 'm2', 'running', 'slack_user', 'U0PERSON', i.id
      FROM conversation_topics t, slack_installations i;
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until, input_unanswered_at)
      SELECT id, gen_random_uuid(), 1, topic_id, 'queued', now() + interval '1 day', 0, '\\x01', '\\x02', now() + interval '7 days', now()
      FROM conversation_turns`);
    const original = await restored(taken);
    expect(await removeApp(original.db, bucket)).toMatchObject({
      finished: 0,
      waiting: 1,
    });
    // A pass that still waits and deletes nothing more adds no record.
    expect(await uninstallPass(original.db, bucket)).toMatchObject({
      waiting: 1,
    });
    expect(bucket.objects.size).toBe(1);

    const older = await restored(taken);
    await start(older.db, bucket);
    expect(await older.texts()).toEqual(["session title", "turn text"]);
    expect(await installStatus(older.client)).toBe("revoked");
    // The console reads this one, and offers the reinstall.
    expect(
      await one(older.client, "SELECT status AS value FROM agent_identities"),
    ).toBe("revoked");
  });

  test.each([
    ["before the app was removed", false],
    ["after its cleanup and before the session purge job", true],
  ])(
    "a session a removed app had started is hidden from the start on, restored from a backup made %s",
    async (_when, afterwards) => {
      const bucket = deletionBucket();
      const taken = await backupWith(`
        UPDATE sessions SET channel = 'slack';
        INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, role, muted, created_by)
        SELECT gen_random_uuid(), workspace_id, gen_random_uuid(), '${sessionId}', id, gen_random_uuid(), 'slack:T0TEAM:C0ONE:200.2', 'C0ONE', '200.2', '200.2', '${AGENT}', gen_random_uuid(), 'primary', false, gen_random_uuid()
        FROM slack_installations`);
      const original = await restored(taken);
      expect(await removeApp(original.db, bucket)).toMatchObject({
        finished: 1,
      });
      expect(await cleanup(original.client)).toBe("purging");

      const older = await restored(
        afterwards ? await original.client.dumpDataDir("none") : taken,
      );
      await start(older.db, bucket);
      expect(await cleanup(older.client)).toBe("purging");
    },
  );

  test.each([
    ["a conversation's records", deleteRecords],
    ["a removed app", removeApp],
  ])(
    "a record of %s that names another workspace than its row is told, and deletes nothing",
    async (_name, remove) => {
      const bucket = deletionBucket();
      await remove((await restored()).db, bucket);
      const [record] = bucket.records();
      if (!record || !("workspace_id" in record)) throw new Error("no record");
      const foreign = { ...record, workspace_id: randomUUID() };
      bucket.objects.set(deletionRecordKey(record), JSON.stringify(foreign));

      const { client, db, texts } = await restored();
      const told: string[][] = [];
      const again = async () =>
        applyDeletionRecords(
          db,
          bucket.store,
          await bucket.store.list(),
          (...skipped) => void told.push(skipped),
        );
      expect(await again()).toBe(0);
      expect(told).toEqual([[deletionRecordKey(record), "other_workspace"]]);
      expect(await texts()).toEqual(everything);
      expect(await installStatus(client)).toBe("verified");
      // Not marked applied: the next start tells it again.
      await again();
      expect(told).toHaveLength(2);
    },
  );

  test("a backup taken after a reinstall keeps its connection, what the reinstall kept and what came in since", async () => {
    const bucket = deletionBucket();
    const { client, db } = await restored();
    await removeApp(db, bucket);
    await registerSlackInstallation(db, KEY);
    await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
    await client.exec(`
      SET session_replication_role = replica;
      UPDATE slack_installations SET verified_at = now() + interval '2 seconds';
      UPDATE turns SET message = 'since the reinstall';
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, created_at)
      SELECT gen_random_uuid(), workspace_id, '${AGENT}', gen_random_uuid(), id, 'reply', 'C0ONE', '', '{"text":"kept"}', 'kept', 'failed', now() - interval '1 hour'
      FROM slack_installations;
      DELETE FROM applied_deletion_records`);
    const later = await client.dumpDataDir("none");

    const older = await restored(later);
    expect(await start(older.db, bucket)).toBe(1);
    expect(await installStatus(older.client)).toBe("verified");
    expect(
      await one(
        older.client,
        "SELECT body ->> 'text' AS value FROM slack_outbox",
      ),
    ).toBe("kept");
    expect(await older.texts()).toEqual([
      "session title",
      "since the reinstall",
    ]);
  });

  test.each<
    [string, (db: Database, bucket: Bucket) => Promise<unknown>, string[]]
  >([
    ["a conversation's records", deleteRecords, ["joined early", "sent early"]],
    ["a removed app", removeApp, ["turn early"]],
  ])(
    "of the rows %s names, those made after the record stay",
    async (_name, remove, notItsOwn) => {
      const bucket = deletionBucket();
      await remove((await restored()).db, bucket);

      const older = await restored(
        await backupWith(`${rowsBeforeAndAfter()}
          INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, role, muted, created_by)
          SELECT gen_random_uuid(), workspace_id, gen_random_uuid(), '${sessionId}', id, gen_random_uuid(), 'slack:T0TEAM:C0ONE:200.2', 'C0ONE', '200.2', '200.2', '${AGENT}', gen_random_uuid(), 'primary', false, gen_random_uuid()
          FROM slack_installations`),
      );
      await start(older.db, bucket);
      const { rows } = await older.client.query<{ row: string }>(`
        SELECT 'held ' || body AS row FROM conversation_inputs
        UNION ALL SELECT 'turn ' || requester_id FROM conversation_turns
        UNION ALL SELECT 'sealed ' || t.requester_id FROM conversation_turns t
          JOIN conversation_turn_queue q ON q.turn_id = t.id
          WHERE q.turn_ciphertext IS NOT NULL
        UNION ALL SELECT 'engaged ' || CASE WHEN ts > '17' THEN 'later' ELSE 'early' END
          FROM conversation_engagements
        UNION ALL SELECT 'judged ' || CASE WHEN target_ts > '17' THEN 'later' ELSE 'early' END
          FROM conversation_judgments
        UNION ALL SELECT 'sent ' || (body ->> 'text') FROM slack_outbox
          WHERE body ->> 'text' <> ''
        UNION ALL SELECT 'joined ' || message FROM turns
          WHERE channel = 'slack' AND message <> ''`);
      expect(rows.map(({ row }) => row).sort()).toEqual(
        [
          "engaged later",
          "held later",
          "joined later",
          "judged later",
          "sealed later",
          "sent later",
          "turn later",
          ...notItsOwn,
        ].sort(),
      );
      // A message marked as deleted is not taken in again.
      expect(
        await one(
          older.client,
          "SELECT count(*)::int AS value FROM deleted_sources WHERE ts > '18'",
        ),
      ).toBe(0);
    },
  );

  test("a later admin delete the backup has keeps its time and its person", async () => {
    const bucket = deletionBucket();
    await deleteRecords((await restored()).db, bucket);
    const { client, db } = await restored(
      await backupWith(`
        UPDATE conversations SET records_deleted_at = now() + interval '1 hour',
          records_deleted_by_user_id = (SELECT id FROM users)`),
    );
    await start(db, bucket);
    expect(
      await one(
        client,
        "SELECT records_deleted_at > now() AND records_deleted_by_user_id IS NOT NULL AS value FROM conversations",
      ),
    ).toBe(true);
  });

  test("a conversation's records deleted again name no person and write no receipt", async () => {
    const bucket = deletionBucket();
    await deleteRecords((await restored()).db, bucket);
    const [record] = bucket.records();
    if (record?.kind !== "conversation_records_deleted") {
      throw new Error("no record");
    }

    const { client, db } = await restored();
    await start(db, bucket);
    const { rows } = await client.query(
      "SELECT records_deleted_at AS at, records_deleted_by_user_id AS by FROM conversations",
    );
    expect(rows).toEqual([{ at: new Date(record.at), by: null }]);
    expect(
      await one(
        client,
        "SELECT count(*)::int AS value FROM receipts WHERE operation = 'delete_conversation_records'",
      ),
    ).toBe(0);
  });
});
