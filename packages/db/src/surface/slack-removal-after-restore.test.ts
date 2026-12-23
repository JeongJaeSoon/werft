import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  addBusinessDays,
  type Deletion,
  type DeletionRecord,
  type DeletionRecords,
  deletionRecord,
  SecretKey,
  UNINSTALL_DUE_BUSINESS_DAYS,
  UNINSTALL_PURGE_BUSINESS_DAYS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { createPostgresJudgmentBatchStore } from "../conversations/judgment-batches.ts";
import {
  holdDeletionRecord,
  storePendingRecords,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

const WORKSPACE = randomUUID();
const APP = randomUUID();
const INSTALL = randomUUID();
const CONVERSATION = randomUUID();
const KEY = { workspaceId: WORKSPACE, appId: "A0APP", teamId: "T0TEAM" };
const SECRET = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const DAY = 24 * 60 * 60_000;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

describe("a database restored from a backup made before a Slack app was removed", () => {
  let backup: Blob | File;
  let agentId: string;
  const open: PGlite[] = [];

  // An app that listens in a channel: one message held for a judgment, and a
  // channel summary.
  beforeAll(async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const releaseId = await makeFixtureRelease(db, { workspaceId: WORKSPACE });
    const agents = await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    );
    agentId = agents.rows[0]?.agent_id as string;
    const topic = randomUUID();
    const line = randomUUID();
    await client.exec(`
      UPDATE agents SET conversation_rollout = 'on', active_release_id = '${releaseId}'
      WHERE id = '${agentId}';
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
      VALUES ('${APP}', '${WORKSPACE}', 'agent', '${agentId}', 'created', '${KEY.appId}', '1.2', 'https://console.example/cb');
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at)
      VALUES ('${INSTALL}', '${WORKSPACE}', '${KEY.appId}', '${KEY.teamId}', 'U0BOT', 'verified', now() - interval '60 days');
      INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
      VALUES (gen_random_uuid(), '${WORKSPACE}', '${agentId}', 'slack_bot', '${INSTALL}', 'U0BOT', 'slack/bot');
      INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id)
      VALUES (gen_random_uuid(), '${WORKSPACE}', '${KEY.teamId}', 'C0ONE');
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, listen, ceiling_actions, ceiling_disclosure, status, m1_judgments_per_hour)
      VALUES (gen_random_uuid(), '${WORKSPACE}', '${agentId}', 'slack', '${INSTALL}', 'C0ONE', 'public_channel', 'on', 'free', '{}', 'full', 'ready', 12);
      INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
      VALUES ('${CONVERSATION}', '${WORKSPACE}', '${agentId}', 'channel', '${KEY.teamId}', 'C0ONE');
      INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
      VALUES ('${topic}', '${WORKSPACE}', '${agentId}', '${CONVERSATION}', 'channel');
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, body, buffer_expires_at, received_at)
      VALUES (gen_random_uuid(), '${WORKSPACE}', '${agentId}', '${topic}', 1, '${KEY.teamId}', 'C0ONE', '1700000000.000100', 'slack_user', 'U0PERSON', 'held text', now() + interval '30 days', now() - interval '40 days');
      INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version)
      VALUES ('${WORKSPACE}', '${KEY.teamId}', 'C0ONE', 1);
      INSERT INTO channel_summary_lines (id, workspace_id, team_id, channel_id, origin_id, text, written_by_agent_id, from_version)
      VALUES ('${line}', '${WORKSPACE}', '${KEY.teamId}', 'C0ONE', '${line}', 'summed text', '${agentId}', 1);`);
    backup = await client.dumpDataDir("none");
    await client.close();
  }, 120_000);

  afterEach(async () => {
    for (const client of open.splice(0)) await client.close();
  });

  async function restored() {
    const client = await PGlite.create({ loadDataDir: backup });
    open.push(client);
    const db = drizzle(client, { schema }) as unknown as Database;
    const values = async (query: string) =>
      (await client.query<{ value: unknown }>(query)).rows.map(
        (row) => row.value,
      );
    return {
      client,
      db,
      values,
      texts: () =>
        values(`SELECT body AS value FROM conversation_inputs WHERE body IS NOT NULL
          UNION ALL SELECT text FROM channel_summary_lines ORDER BY 1`),
      bookings: () => db.select().from(schema.slackUninstallPurges),
      /** What the next judgment would send to the model. */
      judged: async () =>
        (
          await createPostgresJudgmentBatchStore(db).closeNext()
        )?.batch.inputs.map((input) => input.body) ?? [],
    };
  }

  type Bucket = ReturnType<typeof deletionBucket>;

  /** What the API does with the bucket's records before it takes a request. */
  const start = async (db: Database, bucket: Bucket, keys?: string[]) =>
    applyDeletionRecords(
      db,
      bucket.store,
      keys ?? (await bucket.store.list()),
      (key) => {
        throw new Error(`cannot apply ${key}`);
      },
    );

  /** As if another start had not marked any of them applied. */
  const applyOver = async (
    { client, db }: Awaited<ReturnType<typeof restored>>,
    bucket: Bucket,
  ) => {
    await client.exec("DELETE FROM applied_deletion_records");
    expect(await start(db, bucket)).toBe(bucket.objects.size);
  };

  async function bucketWith(...deletions: Deletion[]) {
    const bucket = deletionBucket();
    for (const deletion of deletions) {
      await bucket.store.write(deletionRecord(deletion));
    }
    return bucket;
  }
  const removedAt = (at: Date, installation_id = INSTALL): Deletion => ({
    kind: "slack_install_removed",
    at,
    installation_id,
  });
  const purgedAt = (at: Date): Deletion => ({
    kind: "slack_install_purged",
    workspace_id: WORKSPACE,
    at,
    installation_id: INSTALL,
  });

  const purge = (db: Database) =>
    createPostgresSlackUninstallPurge(db, "disabled").run(
      new Date(),
      (error) => {
        throw error;
      },
    );
  const byEvent = (db: Database, records: DeletionRecords) =>
    createPostgresSlackInstallStore(db, records).revokeInstallation(KEY);
  const inConsole = (db: Database, records: DeletionRecords) =>
    createPostgresSlackAppStore(db, SECRET, records).finishDelete({
      workspaceId: WORKSPACE,
      slackAppId: APP,
      actor: null,
    });
  const removals: [string, typeof byEvent | typeof inConsole][] = [
    ["Slack reported", byEvent],
    ["made in the console", inConsole],
  ];

  /** The record is written after the commit, which nothing waits for. */
  async function settled(done: () => boolean | Promise<boolean>) {
    for (let tries = 0; !(await done()); tries += 1) {
      if (tries === 200) throw new Error("not settled");
      await Bun.sleep(10);
    }
  }

  test.each(removals)(
    "a removal %s is carried out again before a held message is judged, on the day it was booked for",
    async (_name, remove) => {
      const bucket = deletionBucket();
      const original = await restored();
      await remove(original.db, bucket.store);
      await settled(() => bucket.objects.size === 1);
      const [booked] = await original.bookings();

      expect(await (await restored()).judged()).toEqual(["held text"]);

      const older = await restored();
      expect(await start(older.db, bucket)).toBe(1);
      expect(await older.judged()).toEqual([]);
      // The rest is kept until its day, for a reinstall.
      expect(await older.texts()).toEqual(["summed text"]);
      for (const table of [
        "slack_installations",
        "agent_identities",
        "surface_bindings",
      ]) {
        expect(
          await older.values(`SELECT status AS value FROM ${table}`),
        ).toEqual(["revoked"]);
      }
      const again = await older.bookings();
      // toMatchObject would take any two dates for the same.
      expect(again.map(({ purgeAfter, dueAt }) => [purgeAfter, dueAt])).toEqual(
        [[booked?.purgeAfter as Date, booked?.dueAt as Date]],
      );

      expect(await start(older.db, bucket)).toBe(0);
      await applyOver(older, bucket);
      expect(await older.bookings()).toEqual(again);
    },
  );

  test.each(removals)(
    "a removal %s stands while the store is away, and its record waits; none waits where there is no store",
    async (_name, remove) => {
      const waiting = "SELECT record_id AS value FROM pending_deletion_records";
      const bucket = deletionBucket();
      bucket.state.down = true;
      const original = await restored();
      await remove(original.db, bucket.store);
      await settled(() => bucket.state.writes === 1);
      expect(await original.values(waiting)).toHaveLength(1);
      expect(
        await original.values(
          "SELECT status AS value FROM slack_installations",
        ),
      ).toEqual(["revoked"]);

      bucket.state.down = false;
      await storePendingRecords(original.db, bucket.store);
      expect(await original.values(waiting)).toEqual([]);
      expect(bucket.records()).toMatchObject([
        { kind: "slack_install_removed", installation_id: INSTALL },
      ]);

      const without = await restored();
      await remove(without.db, "disabled");
      expect(await without.values(waiting)).toEqual([]);
    },
  );

  test("a removal whose day has passed is booked anew from the first start, which a later one does not move, and a reinstall until then keeps the rest", async () => {
    const bucket = await bucketWith(removedAt(daysAgo(30)));
    const older = await restored();
    const before = new Date();
    await start(older.db, bucket);
    const [booking] = await older.bookings();
    const from = (days: number) => [
      addBusinessDays(before, days).getTime(),
      addBusinessDays(new Date(), days).getTime(),
    ];
    for (const [at, days] of [
      [booking?.purgeAfter, UNINSTALL_PURGE_BUSINESS_DAYS],
      [booking?.dueAt, UNINSTALL_DUE_BUSINESS_DAYS],
    ] as const) {
      const [earliest, latest] = from(days);
      expect(at?.getTime()).toBeGreaterThanOrEqual(earliest as number);
      expect(at?.getTime()).toBeLessThanOrEqual(latest as number);
    }

    await Bun.sleep(20);
    expect(await start(older.db, bucket)).toBe(0);
    await applyOver(older, bucket);
    expect(await older.bookings()).toEqual([booking as never]);

    expect(await purge(older.db)).toMatchObject({ finished: 0, waiting: 0 });
    await createPostgresSlackInstallStore(older.db).recordInstallation({
      ...KEY,
      botUserId: "U0BOT",
    });
    await older.client.exec(
      "UPDATE slack_uninstall_purges SET purge_after = now()",
    );
    expect(await purge(older.db)).toMatchObject({ finished: 0, waiting: 0 });
    expect(await older.texts()).toEqual(["summed text"]);
  });

  test.each([
    ["removed, the earlier record first", removedAt, false],
    ["removed, the last removal's record first", removedAt, true],
    ["purged, the earlier record first", purgedAt, false],
    ["purged, the last removal's record first", purgedAt, true],
  ])(
    "an app installed again and removed again is purged on the day the last removal was booked for: before that %s",
    async (_name, earlier, reversed) => {
      const last = new Date(Date.now() - DAY / 24);
      const bucket = await bucketWith(earlier(daysAgo(6)), removedAt(last));
      const keys = [...bucket.objects.keys()];
      const older = await restored();
      await start(older.db, bucket, reversed ? keys.reverse() : keys);
      const open = async () =>
        (await older.bookings())
          .filter((row) => !row.cancelledAt && !row.finishedAt)
          .map((row) => [row.revokedAt, row.purgeAfter, row.dueAt]);
      const booked = [
        [
          last,
          addBusinessDays(last, UNINSTALL_PURGE_BUSINESS_DAYS),
          addBusinessDays(last, UNINSTALL_DUE_BUSINESS_DAYS),
        ],
      ];
      expect(await open()).toEqual(booked);
      await applyOver(older, bucket);
      expect(await open()).toEqual(booked);
    },
  );

  test("a removal Slack reports late counts its days from when Werft takes the report", async () => {
    const { db, bookings } = await restored();
    const before = Date.now();
    await createPostgresSlackInstallStore(db).revokeInstallation(
      KEY,
      daysAgo(3),
    );
    const [booking] = await bookings();
    // The database's clock and this one's are the same.
    expect(booking?.revokedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  test("an app removed twice while the store is away is removed both times, with one record waiting", async () => {
    const bucket = deletionBucket();
    bucket.state.down = true;
    const { db, values } = await restored();
    expect(await byEvent(db, bucket.store)).toBe("revoked");
    expect(await byEvent(db, bucket.store)).toBe("revoked");
    expect(
      await values("SELECT record_id AS value FROM pending_deletion_records"),
    ).toHaveLength(1);
  });

  test("of two records that wait, the one the store does not take keeps waiting", async () => {
    const bucket = deletionBucket();
    const { db, values } = await restored();
    for (const at of [daysAgo(2), daysAgo(1)]) {
      await holdDeletionRecord(db, bucket.store, removedAt(at));
    }
    const takesOne = {
      ...bucket.store,
      write: async (record: DeletionRecord) =>
        bucket.objects.size === 0 ? bucket.store.write(record) : "refused",
    } satisfies DeletionRecords;
    expect(await storePendingRecords(db, takesOne)).toMatchObject({
      stored: 1,
    });
    const waiting = await values(
      "SELECT body::jsonb AS value FROM pending_deletion_records",
    );
    expect(waiting).toHaveLength(1);
    expect(waiting).not.toEqual(bucket.records());
  });

  test("a purged app leaves the booking of another app open", async () => {
    const older = await restored();
    const other = randomUUID();
    await older.client.exec(`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id, status, revoked_at)
      VALUES ('${other}', '${WORKSPACE}', 'A0OTHER', '${KEY.teamId}', 'revoked', now() - interval '30 days');
      INSERT INTO slack_uninstall_purges (id, workspace_id, installation_id, revoked_at, purge_after, due_at)
      VALUES (gen_random_uuid(), '${WORKSPACE}', '${other}', now() - interval '30 days', now() + interval '1 day', now() + interval '9 days');`);
    await start(older.db, await bucketWith(purgedAt(daysAgo(20))));
    const finished = new Map(
      (await older.bookings()).map((row) => [
        row.installationId,
        row.finishedAt !== null,
      ]),
    );
    expect(finished).toEqual(
      new Map([
        [other, false],
        [INSTALL, true],
      ]),
    );
  });

  test.each([
    ["the removal first", false],
    ["the purge first", true],
  ])(
    "a removal whose content was purged leaves neither the content nor a booking: %s",
    async (_name, reversed) => {
      const bucket = await bucketWith(
        removedAt(daysAgo(30)),
        purgedAt(daysAgo(20)),
      );
      const keys = await bucket.store.list();
      const older = await restored();
      const ordered = reversed ? keys.reverse() : keys;
      expect(await start(older.db, bucket, ordered)).toBe(2);
      expect(await older.texts()).toEqual([]);
      const bookings = await older.bookings();
      expect(bookings).toHaveLength(1);
      expect(bookings[0]?.finishedAt).not.toBeNull();
      await applyOver(older, bucket);
      expect(await older.bookings()).toEqual(bookings);
    },
  );

  test.each([
    [
      "a turn yet to run",
      () => `
        INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, slack_installation_id, created_at)
        SELECT gen_random_uuid(), workspace_id, agent_id, conversation_id, id, 'm2', 'running', 'slack_user', 'U0PERSON', '${INSTALL}', now() - interval '40 days'
        FROM conversation_topics;
        INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until, input_unanswered_at)
        SELECT id, gen_random_uuid(), 1, topic_id, 'queued', now() + interval '1 day', 0, '\\x01', '\\x02', now() + interval '7 days', now()
        FROM conversation_turns;`,
    ],
    [
      "a session it started",
      (sessionId: string) =>
        `UPDATE sessions SET channel = 'slack' WHERE id = '${sessionId}';`,
    ],
    [
      "a message to a session it joined, yet to run",
      (sessionId: string) => `
        INSERT INTO turns (session_id, sequence, message, status, channel, slack_message, created_at)
        VALUES ('${sessionId}', 9, 'joined', 'queued', 'slack', '{"team_id":"${KEY.teamId}","channel_id":"C0ONE","ts":"1700000000.000200"}', now() - interval '40 days');`,
    ],
  ])(
    "what a purge would still have to come back for keeps the booking: %s",
    async (name, leftover) => {
      const older = await restored();
      // The rows these name are not what is under test.
      await older.client.exec("SET session_replication_role = replica");
      const { sessionId } = await newPartitionedSession(older.db, "linked");
      await older.client.exec(`
        UPDATE sessions SET workspace_id = '${WORKSPACE}' WHERE id = '${sessionId}';
        ${
          name === "a turn yet to run"
            ? ""
            : `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, role, muted, created_by)
        VALUES (gen_random_uuid(), '${WORKSPACE}', gen_random_uuid(), '${sessionId}', '${INSTALL}', gen_random_uuid(), 'slack:T0TEAM:C0ONE:200.2', 'C0ONE', '200.2', '200.2', '${agentId}', gen_random_uuid(), 'primary', false, gen_random_uuid());`
        }
        ${leftover(sessionId)}`);
      const bucket = await bucketWith(
        purgedAt(daysAgo(20)),
        removedAt(daysAgo(30)),
      );
      await start(older.db, bucket, [...bucket.objects.keys()]);
      const bookings = await older.bookings();
      expect(bookings).toMatchObject([{ finishedAt: null, cancelledAt: null }]);
      // Its day has passed, so it counts from the restore.
      expect(bookings[0]?.purgeAfter.getTime()).toBeGreaterThan(Date.now());
    },
  );

  test.each([
    ["the install was verified again after it", removedAt(daysAgo(61))],
    ["it is of another install", removedAt(daysAgo(1), randomUUID())],
  ])("a removal leaves the app as it is when %s", async (_name, removal) => {
    const bucket = await bucketWith(removal);
    const older = await restored();
    expect(await start(older.db, bucket)).toBe(1);
    expect(
      await older.values("SELECT status AS value FROM slack_installations"),
    ).toEqual(["verified"]);
    expect(await older.bookings()).toEqual([]);
    expect(await older.judged()).toEqual(["held text"]);
  });
});
