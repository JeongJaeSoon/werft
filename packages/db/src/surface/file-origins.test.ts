// What a copied session, and one given work, withhold of the session they go
// on from: through its deletion, its cleanup and a restored backup, and after.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import {
  createPostgresSessionPurge,
  createWithheldFilesReader,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  actIn,
  copyOf,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingWorld,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import {
  createPostgresSlackSourceMarkStore,
  purgeUnknownSlackSourceMarks,
} from "./slack-source-marks.ts";

type Records = Parameters<typeof createPostgresConversationHiding>[1];
/** Where the request is written: on the turn, or on the input it names. */
type By = "message" | "input";

let client: PGlite;
let db: Database;
let world: HidingWorld;
let tick = 0;
const nextTs = () => `17300000${String(++tick).padStart(2, "0")}.000100`;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  await db.execute(sql`DELETE FROM hidden_conversations`);
  world = await hidingWorld(db);
});

/** Rows laid down as they are, whatever they stand on. */
async function lay(statement: SQL) {
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(statement);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

const checkpoint = (
  of: string,
  revision: number,
  turn: number | null,
  outputs: Record<string, string>,
) =>
  lay(sql`
    INSERT INTO checkpoints (session_id, revision, manifest_ref,
      manifest_sha256, turn_id, changed_outputs)
    VALUES (${of}::uuid, ${revision}, 'm', ${"a".repeat(64)},
      (SELECT id FROM turns WHERE session_id = ${of}::uuid
        AND sequence = ${turn}),
      ${JSON.stringify(Object.entries(outputs).map(([path, sha256]) => ({ path, sha256 })))}::jsonb)`);

const placeAt = (ts: string) => ({
  team_id: HIDING_TEAM,
  channel_id: HIDING_CHANNEL,
  ts,
});

/** Another turn of the session, asked by the message. */
const turnAsked = (sessionId: string, sequence: number, ts: string) =>
  lay(sql`
    INSERT INTO turns (session_id, sequence, message, status, channel,
      slack_message, sources)
    VALUES (${sessionId}::uuid, ${sequence}, 'and more', 'completed', 'slack',
      ${JSON.stringify(placeAt(ts))}::jsonb,
      ${JSON.stringify({ direct: [placeAt(ts)], inherited: [] })}::jsonb)`);

/** A thread's session with a file of its request, and another person's copy. */
async function scene(by: By = "message") {
  const ts = nextTs();
  const topic = await hidingThread(db, world, ts);
  const { sessionId } = topic;
  const inputId = randomUUID();
  // A task a conversation turn opened leaves the input that turn's.
  await lay(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
      slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id,
      ${by === "input" ? sql`client_message_id, slack_mirror, body` : sql`turn_id`})
    VALUES (${inputId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${topic.topicId}::uuid, 1, ${HIDING_TEAM},
      ${HIDING_CHANNEL}, ${ts}, ${
        by === "input"
          ? sql`'user', ${idOf(world.member)}, ${inputId}, 'pending', 'x'`
          : sql`'slack_user', 'U0A',
            (SELECT id FROM turns WHERE session_id = ${sessionId}::uuid)`
      })`);
  const place = by === "message" ? placeAt(ts) : null;
  await lay(sql`
    UPDATE turns SET slack_message = ${place && JSON.stringify(place)}::jsonb,
      sources = ${JSON.stringify({
        direct: [{ input_id: inputId, ...place }],
        inherited: [],
      })}::jsonb
    WHERE session_id = ${sessionId}::uuid`);
  await checkpoint(sessionId, 1, 1, { "out/a.md": "first" });
  const copy = await copyOf(db, world, sessionId, world.admin);
  await checkpoint(copy, 1, null, { "out/a.md": "first" });
  return { ...topic, ts, copy };
}

const markDeleted = (ts: string, records: Records = "disabled") =>
  createPostgresSlackSourceMarkStore(db, records).markDeleted({
    workspaceId: world.workspaceId,
    teamId: HIDING_TEAM,
    channelId: HIDING_CHANNEL,
    ts,
    at: new Date(),
  });

const why = async (session: string, path = "out/a.md", of = db) =>
  (await createWithheldFilesReader(of).withheldFiles(session)).output(path);

const pass = (of = db, records: Records = "disabled") =>
  createPostgresConversationDeletion(of, records).run((error) => {
    throw error;
  });

/** Every purge due, done; `between` after each session's rows went. */
async function purge(of = db, records: Records = "disabled") {
  const job = createPostgresSessionPurge(of, records);
  const { claimed } = await job.claim();
  for (const claim of claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
  return claimed.map(({ sessionId }) => sessionId);
}

/** The cleanup of unused sessions takes the session, its days gone by. */
async function cleanedUp(sessionId: string) {
  await closed(sessionId);
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "deleted",
    purgeAfter: new Date(Date.now() - 1000),
  });
  expect(await purge()).toEqual([sessionId]);
}

async function closed(sessionId: string) {
  await lay(sql`
    UPDATE sessions SET admission_state = 'closed', status = 'stopped'
    WHERE id = ${sessionId}::uuid`);
  await lay(sql`
    UPDATE turns SET status = 'completed', ended_at = now()
    WHERE session_id = ${sessionId}::uuid`);
}

/** Hidden with the copies kept, booked for deletion, and its days gone by. */
async function booked(
  sessionId: string,
  keep: string[],
  records: Records = "disabled",
) {
  const store = createPostgresConversationHiding(db, records);
  const done = await store.hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id: sessionId },
    reason: "sensitive",
    keep,
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  const [user] = rowsOf<{ hash: string }>(
    await db.execute(sql`
      SELECT password_hash AS hash FROM users
      WHERE id = ${idOf(world.primaryOwner)}::uuid`),
  );
  expect(
    await store.scheduleDeletion({
      ...actIn(world, world.primaryOwner),
      hiddenId: done.hiddenId,
      reason: "personal_data",
      memory: false,
      sessionCount: 1,
      proof: { kind: "password", passwordHash: user?.hash ?? "" },
    }),
  ).toEqual({ outcome: "done" });
  await db.execute(sql`
    UPDATE hidden_conversations
    SET delete_after = delete_after - interval '7 days'
    WHERE state = 'delete_scheduled'`);
}

const checkpointsOf = async (sessionId: string, of = db) =>
  rowsOf(
    await of.execute(sql`
      SELECT revision FROM checkpoints WHERE session_id = ${sessionId}::uuid`),
  ).length;

test.each([
  ["open", "message"],
  ["open", "input"],
  ["closed before the message was deleted", "message"],
  ["closed before the message was deleted", "input"],
] as const)(
  "[보안] a copy withholds the file all through its source's deletion: source %s, request by its %s",
  async (source, by) => {
    const { sessionId, copy, ts } = await scene(by);
    expect(await why(copy)).toBeNull();
    if (source !== "open") await closed(sessionId);
    await markDeleted(ts);
    expect(await why(copy)).toBe("copied_request");
    await booked(sessionId, [copy]);
    expect(await why(copy)).toBe("copied_request");
    await pass();
    expect(await why(copy)).toBe("copied_request");
    await purge();
    expect(await why(copy)).toBe("copied_request");
    await pass();
    expect(await checkpointsOf(sessionId)).toBe(0);
    expect(await why(copy)).toBe("copied_request");
    await purgeUnknownSlackSourceMarks(db, {
      limit: 100,
      dryRun: false,
      retentionMs: -60_000,
    });
    expect(await why(copy)).toBe("copied_request");
  },
);

test("[보안] a backup of before the message was deleted withholds the copy's file again", async () => {
  const bucket = deletionBucket();
  const { sessionId, copy, ts } = await scene();
  const backup = await client.dumpDataDir("none");
  await markDeleted(ts, bucket.store);
  // The record of the mark is written behind it.
  await Bun.sleep(50);
  await booked(sessionId, [copy], bucket.store);
  await pass(db, bucket.store);
  await purge(db, bucket.store);
  await pass(db, bucket.store);
  expect(await why(copy)).toBe("copied_request");

  const older = await PGlite.create({ loadDataDir: backup });
  try {
    const back = drizzle(older, { schema }) as unknown as Database;
    await applyDeletionRecords(
      back,
      bucket.store,
      await bucket.store.list(),
      (key, what) => {
        throw new Error(`${key}: ${what}`);
      },
    );
    const again = () => why(copy, "out/a.md", back);
    expect(await again()).toBe("copied_request");
    await markDeletionsReplayed(back, await servedBy(back));
    await pass(back, bucket.store);
    expect(await again()).toBe("copied_request");
    await purge(back, bucket.store);
    await pass(back, bucket.store);
    expect(await checkpointsOf(sessionId, back)).toBe(0);
    expect(await again()).toBe("copied_request");
  } finally {
    await older.close();
  }
}, 60_000);

test.each(["message", "input"] as const)(
  "[보안] a source the cleanup emptied: its request by %s, deleted before and after",
  async (by) => {
    const before = await scene(by);
    await markDeleted(before.ts);
    await cleanedUp(before.sessionId);
    expect(await why(before.copy)).toBe("copied_request");

    const after = await scene(by);
    await cleanedUp(after.sessionId);
    // Nobody deleted a message: the copy's file is given as before.
    expect(await why(after.copy)).toBeNull();
    await markDeleted(after.ts);
    expect(await why(after.copy)).toBe("copied_request");
  },
);

/** A scene whose session was asked twice, and a copy of what both made. */
async function askedTwice() {
  const made = await scene();
  const { sessionId } = made;
  const second = nextTs();
  await turnAsked(sessionId, 2, second);
  await checkpoint(sessionId, 2, 2, { "out/b.md": "second" });
  const later = await copyOf(db, world, sessionId, world.admin);
  await lay(sql`UPDATE sessions SET forked_from_revision = 2
    WHERE id = ${later}::uuid`);
  await checkpoint(later, 1, null, {
    "out/a.md": "first",
    "out/b.md": "second",
  });
  return { ...made, second, later };
}

test("[보안] of a source emptied since, only the files of the message deleted before", async () => {
  const { sessionId, second, later } = await askedTwice();
  await markDeleted(second);
  await cleanedUp(sessionId);
  expect(await why(later, "out/a.md")).toBeNull();
  expect(await why(later, "out/b.md")).toBe("copied_request");
});

test("[보안] of a source deleted for good, only the files of the message deleted since", async () => {
  const { sessionId, ts, copy, second, later } = await askedTwice();
  // It renamed one of them, and wrote its own.
  await checkpoint(later, 2, 1, {
    "out/moved.md": "second",
    "out/own.md": "x",
  });
  await lay(sql`UPDATE checkpoints SET changed_files = 1
    WHERE session_id = ${later}::uuid`);
  const names = async () =>
    (await createWithheldFilesReader(db).withheldFiles(later)).unnamed;
  await booked(sessionId, [copy, later]);
  await pass();
  await purge();
  await pass();
  expect(await checkpointsOf(sessionId)).toBe(0);
  const files = ["out/a.md", "out/b.md", "out/moved.md", "out/own.md"];
  const all = () => Promise.all(files.map((path) => why(later, path)));
  // The conversation's own messages are marked as deleted with it or not:
  // what the copy says follows Slack alone.
  const untouched = await all();
  expect(untouched).toEqual([null, null, null, null]);
  expect(await names()).toEqual([]);
  await markDeleted(second);
  expect(await names()).toEqual(["copied_request"]);
  expect(await all()).toEqual([null, "copied_request", "later_request", null]);
  expect(await why(copy)).toBeNull();
  await markDeleted(ts);
  expect(await why(copy)).toBe("copied_request");
  expect((await all())[0]).toBe("copied_request");
});

test("[보안] a copy of a copy, and work handed on, after each before them is gone", async () => {
  const { sessionId, copy, ts } = await scene();
  const second = await copyOf(db, world, copy, world.admin);
  await checkpoint(second, 1, null, { "out/a.md": "first" });
  const given = async (from: string) => {
    const receiver = await copyOf(db, world, sessionId, world.admin);
    await lay(sql`UPDATE sessions SET forked_from_session_id = NULL,
      forked_from_revision = NULL WHERE id = ${receiver}::uuid`);
    await checkpoint(receiver, 1, 1, { "out/a.md": "made of it" });
    await lay(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
        asked_by_user_id, person_wrote_at, state, receiver_session_id,
        opened_at)
      VALUES (${randomUUID()}::uuid, ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${randomUUID()}::uuid, ${from}::uuid, 1, 'k',
        ${idOf(world.member)}::uuid, now(), 'working', ${receiver}::uuid,
        now())`);
    return receiver;
  };
  const receiver = await given(sessionId);
  const next = await given(receiver);
  const judged = () =>
    Promise.all([copy, second, receiver, next].map((id) => why(id)));
  const NONE = [null, null, null, null];
  expect(await judged()).toEqual(NONE);
  await cleanedUp(sessionId);
  await cleanedUp(copy);
  await cleanedUp(receiver);
  // The two between are empty now, and say so of themselves alone.
  expect(await judged()).toEqual([
    "source_emptied",
    null,
    "source_emptied",
    null,
  ]);
  await markDeleted(ts);
  expect(await why(second)).toBe("copied_request");
  expect(await why(next)).toBe("session_request");
});

test("[보안] work handed on before a request deleted since, once its giver is gone", async () => {
  const { sessionId } = await scene();
  const second = nextTs();
  await turnAsked(sessionId, 2, second);
  const receiver = await copyOf(db, world, sessionId, world.admin);
  await lay(sql`UPDATE sessions SET forked_from_session_id = NULL,
    forked_from_revision = NULL WHERE id = ${receiver}::uuid`);
  // Nothing says which word of the giver's this one goes on.
  await lay(sql`
    INSERT INTO turns (session_id, sequence, message, status)
    VALUES (${receiver}::uuid, 2, 'and more', 'completed')`);
  await checkpoint(receiver, 1, 1, { "out/a.md": "first" });
  await checkpoint(receiver, 2, 2, { "out/b.md": "since" });
  await lay(sql`
    INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
      receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
      asked_by_user_id, person_wrote_at, state, receiver_session_id, opened_at)
    VALUES (${randomUUID()}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${randomUUID()}::uuid, ${sessionId}::uuid, 1,
      'k', ${idOf(world.member)}::uuid, now(), 'working', ${receiver}::uuid,
      now())`);
  await cleanedUp(sessionId);
  const both = () =>
    Promise.all(["out/a.md", "out/b.md"].map((path) => why(receiver, path)));
  expect(await both()).toEqual([null, null]);
  await markDeleted(second);
  expect(await both()).toEqual([null, "later_request"]);
});

test("what is kept for a copy says no word, no name and nobody", async () => {
  const { sessionId, copy } = await scene();
  await cleanedUp(sessionId);
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT * FROM session_file_origins WHERE session_id = ${copy}::uuid
      ORDER BY scope`),
  );
  expect(rows.map(({ scope, outputs }) => [scope, outputs])).toEqual([
    // The message that started it: every file, whichever they are.
    ["copied", null],
    ["known", null],
  ]);
  expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
    [
      "channel_id",
      "file_id",
      "file_sha256",
      "id",
      "outputs",
      "scope",
      "session_id",
      "team_id",
      "ts",
      "workspace_id",
    ].sort(),
  );
  // And goes when the copy itself is emptied.
  await cleanedUp(copy);
  expect(
    rowsOf(
      await db.execute(sql`
        SELECT 1 FROM session_file_origins WHERE session_id = ${copy}::uuid`),
    ),
  ).toEqual([]);
});

test("a copy still being made of a session is not opened once it is emptied", async () => {
  const { sessionId } = await scene();
  const forkId = randomUUID();
  await lay(sql`
    INSERT INTO session_forks (id, owner_id, request_key, source_session_id,
      source_revision, source_manifest_ref, source_manifest_sha256,
      source_manifest_version, requested_by, status, copied)
    VALUES (${forkId}::uuid, 'o', 'k', ${sessionId}::uuid, 1, 'm', 's', 'v',
      ${idOf(world.admin)}::uuid, 'copied', '{}')`);
  await cleanedUp(sessionId);
  expect(
    rowsOf(
      await db.execute(sql`
        SELECT status FROM session_forks WHERE id = ${forkId}::uuid`),
    ),
  ).toEqual([{ status: "failed" }]);
});
