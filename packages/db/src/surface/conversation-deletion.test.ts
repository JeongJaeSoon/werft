import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { ConversationDeletion } from "@werft-ai/contracts";
import {
  type Caller,
  type DeletionRecord,
  deletionRecordKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  setPrimaryOwnerAsOperator,
  transferPrimaryOwner,
} from "../access-control/primary-owner.ts";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { createPostgresDirectMessageReadStore } from "../conversations/direct-message-reads.ts";
import {
  bookedDeletions,
  threadHidingOf,
} from "../conversations/hidden-conversations.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { SESSION_TABLES_ON_PURGE } from "../sessions/cleanup-tables.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import {
  attachMessageFiles,
  createPostgresMessageFiles,
} from "../sessions/message-files.ts";
import { EMPTIED_BY_DELETION } from "../sessions/receipt-writes.ts";
import { checkStorageCounter } from "../sessions/storage-counter-check.ts";
import { rowsOf } from "../statement-rows.ts";
import { putWords, rowsHolding } from "../testing/conversation-words.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  actIn,
  carriedOn,
  copyOf,
  HIDING_CHANNEL,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { countedBytes } from "../testing/storage-counter.ts";
import {
  EMPTIED_WORDS,
  WORDS_AT_DELETION,
} from "../testing/words-at-deletion.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import {
  createPostgresConversationHiding,
  createPostgresHideAsks,
} from "./conversation-hiding.ts";
import { hideJoiningSession } from "./hidden-threads.ts";

const DAY = 24 * 60 * 60_000;

let client: PGlite;
let db: Database;
let world: HidingWorld;
let tick = 0;

const fileId = () => randomUUID().replaceAll("-", "");

const thread = () => {
  tick += 1;
  return `17100000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  // A pass takes every workspace's, so an earlier test's would be counted.
  await db.execute(sql`DELETE FROM hidden_conversations`);
  world = await hidingWorld(db);
});

type Records = Parameters<typeof createPostgresConversationHiding>[1];

const hidingOf = (records: Records = "disabled") =>
  createPostgresConversationHiding(db, records);

/** Hidden by the primary owner. */
async function hidden(id: string, records?: Records, of = world) {
  const done = await hidingOf(records).hide({
    ...actIn(of, of.primaryOwner),
    ref: { by: "id", id },
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  return done.hiddenId;
}

const count = async (from: ReturnType<typeof sql>) =>
  rowsOf<{ n: number }>(
    await db.execute(sql`SELECT count(*)::int AS n FROM ${from}`),
  )[0]?.n;

/** How many sessions the person was shown to go with it. */
const sessionsWith = async (hiddenId: string) =>
  (await count(sql`hidden_sessions WHERE hidden_id = ${hiddenId}::uuid`)) ?? 0;

/** They just gave the password their account has. */
async function passwordProof(by: Caller) {
  const [user] = rowsOf<{ hash: string }>(
    await db.execute(sql`
      SELECT password_hash AS hash FROM users WHERE id = ${idOf(by)}::uuid`),
  );
  return { kind: "password" as const, passwordHash: user?.hash ?? "" };
}

const book = async (hiddenId: string, by = world.primaryOwner) =>
  hidingOf().scheduleDeletion({
    ...actIn(world, by),
    hiddenId,
    reason: "personal_data",
    sessionCount: await sessionsWith(hiddenId),
    proof: await passwordProof(by),
  });

/** So many days go by for each deletion that is booked. */
const daysPass = (days: number) =>
  db.execute(sql`
    UPDATE hidden_conversations
    SET delete_after = delete_after - make_interval(days => ${days})
    WHERE state = 'delete_scheduled'`);

async function bookDue(hiddenId: string) {
  expect(await book(hiddenId)).toEqual({ outcome: "done" });
  await daysPass(7);
}

/** One pass of the reconciler's step. */
const pass = (of = db, records: Records = "disabled") =>
  createPostgresConversationDeletion(of, records).run((error) => {
    throw error;
  });

/** One run of the session purge job. */
async function purgeSessions(of = db, records: Records = "disabled") {
  const job = createPostgresSessionPurge(of, records);
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
}

const stateOf = async (hiddenId: string, of = db) =>
  rowsOf<{ state: string }>(
    await of.execute(sql`
      SELECT state FROM hidden_conversations WHERE id = ${hiddenId}::uuid`),
  )[0]?.state;

describe("a deletion carried out", () => {
  test("after its seven days no table holds a word of the thread or the DM, and another thread of the channel is as it was", async () => {
    const [word, kept] = [randomUUID(), randomUUID()];
    const [ts, besideTs] = [thread(), thread()];
    const mine = await hidingThread(db, world, ts);
    const copy = await copyOf(db, world, mine.sessionId, world.admin);
    const dm = await hidingDm(db, world);
    const beside = await hidingThread(db, world, besideTs);
    await putWords(db, world, mine, word, { threadTs: ts, besideTs });
    await putWords(db, world, dm, word);
    await putWords(db, world, beside, kept, {
      threadTs: besideTs,
      besideTs: thread(),
    });
    await db.execute(sql`
      UPDATE sessions SET title = ${word} WHERE id = ${copy}::uuid`);
    // The engine each of the threads and the DM left with a runtime.
    const engines = async () =>
      rowsOf<{ topic_id: string }>(
        await db.execute(sql`
          SELECT topic_id::text FROM conversation_topic_sessions
          WHERE topic_id IN (${mine.topicId}::uuid, ${dm.topicId}::uuid,
            ${beside.topicId}::uuid)`),
      ).map((row) => row.topic_id);
    await db.execute(sql`
      INSERT INTO conversation_topic_sessions (topic_id, turn_id, runtime_id,
        internal, basis, instructions_digest, instructions_sure, handed_out_at)
      SELECT DISTINCT ON (topic_id) topic_id, id, gen_random_uuid(), false,
        repeat('0', 64), '', true, now()
      FROM conversation_turns
      WHERE topic_id IN (${mine.topicId}::uuid, ${dm.topicId}::uuid,
        ${beside.topicId}::uuid)`);
    expect(await engines()).toHaveLength(3);
    // Why a revision of a memory file, which stays, was held.
    const file = `${randomUUID()}.md`;
    await db.execute(sql`
      INSERT INTO memory_documents (id, workspace_id, scope, agent_id, path,
        state)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid, 'agent',
        ${world.agentId}::uuid, ${file}, 'quarantined')`);
    await db.execute(sql`
      INSERT INTO memory_harvest_refusals (workspace_id, agent_id, path,
        body_sha256, reason, session_id)
      VALUES (${world.workspaceId}::uuid, ${world.agentId}::uuid, ${file},
        repeat('0', 64), 'size', ${mine.sessionId}::uuid)`);
    // One for a folder that has no file of that path: only another place has.
    await db.execute(sql`
      WITH folder AS (
        INSERT INTO memory_folders (workspace_id, agent_id, kind, key)
        VALUES (${world.workspaceId}::uuid, ${world.agentId}::uuid,
          'everyone', 'everyone')
        RETURNING id)
      INSERT INTO memory_harvest_refusals (workspace_id, agent_id, folder_id,
        path, body_sha256, reason, session_id)
      SELECT ${world.workspaceId}::uuid, ${world.agentId}::uuid, id, ${file},
        repeat('1', 64), 'size', ${mine.sessionId}::uuid FROM folder`);
    const refusals = () =>
      count(sql`memory_harvest_refusals WHERE path = ${file}`);
    expect(await refusals()).toBe(2);
    const before = await rowsHolding(db, kept);
    // Of what failed there: all but the two that are emptied, then those.
    const failures = async () =>
      rowsOf<{ rest: unknown; message: string; files: string[] | null }>(
        await db.execute(sql`
          SELECT to_jsonb(r) #- '{error,message}' #- '{result,files}' AS rest,
            r.error ->> 'message' AS message, r.result -> 'files' AS files
          FROM receipts r
          WHERE r.operation IN ('append_message', 'push')
            AND r.target_ref ->> 'session_id'
              IN (${mine.sessionId}, ${dm.sessionId})
          ORDER BY r.operation, r.id`),
      );
    const failed = await failures();
    // The scan finds a word in every column that is to hold none after.
    const words = await rowsHolding(db, word);
    expect(EMPTIED_WORDS.filter((column) => !(column in words))).toEqual([]);
    // The purge of the sessions takes the rows of these.
    expect(words).toMatchObject({
      "session_pushes.ref": 2,
      "session_pushes.reason": 2,
    });

    // The words above were written into turns already charged.
    await checkStorageCounter(db, { timeoutMs: 10_000 });
    const charged = await countedBytes(db);
    const ids = [await hidden(mine.sessionId), await hidden(dm.topicId)];
    for (const id of ids) expect(await book(id)).toEqual({ outcome: "done" });
    expect(await countedBytes(db)).toBe(charged);
    const held = await rowsHolding(db, word);
    await daysPass(6);
    expect(await pass()).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual(held);

    // The sessions' words go with the job that purges sessions.
    await daysPass(1);
    expect(await pass()).toEqual({ finished: 0, waiting: 2, failed: 0 });
    await purgeSessions();
    // Something may read why it failed until each of them has ended.
    expect(await failures()).toEqual(failed);
    expect(await pass()).toEqual({ finished: 2, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual(before);
    expect(await countedBytes(db)).toBeLessThan(charged);
    expect(await engines()).toEqual([beside.topicId]);
    expect(await Promise.all(ids.map((id) => stateOf(id)))).toEqual([
      "deleted",
      "deleted",
    ]);

    expect(failed.map(({ files }) => files?.length ?? null)).toEqual([
      null,
      null,
      1,
      1,
    ]);
    expect(await failures()).toEqual(
      failed.map(({ rest, files }) => ({
        rest,
        message: EMPTIED_BY_DELETION,
        files: files && [],
      })),
    );

    // That they were, and what they cost, stays.
    expect(
      await count(sql`sessions WHERE id IN (${mine.sessionId}::uuid,
        ${copy}::uuid, ${dm.sessionId}::uuid)`),
    ).toBe(3);
    expect(
      await count(sql`conversation_calls WHERE cost_usd = 0.5
        AND topic_id IN (${mine.topicId}::uuid, ${dm.topicId}::uuid)`),
    ).toBe(2);
    // A judgment of both threads' messages is the other's as well.
    expect(
      await count(sql`conversation_judgments WHERE ${ts} = ANY(refs)`),
    ).toBe(1);
    // A routine made there is its own, by what a person set it to do.
    expect(
      await count(sql`routines WHERE agent_id = ${world.agentId}::uuid`),
    ).toBe(2);
    expect(await refusals()).toBe(1);
    expect(await pass()).toEqual({ finished: 0, waiting: 0, failed: 0 });
  });

  test("what was proposed of a reply in the thread goes with it", async () => {
    const [word, ts, reply] = [randomUUID(), thread(), "1757000000.000100"];
    const mine = await hidingThread(db, world, ts);
    await putWords(db, world, mine, word, { threadTs: ts, besideTs: thread() });
    // Known to be of the thread by the message the agent took in alone.
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, body, buffer_expires_at)
      SELECT gen_random_uuid(), i.workspace_id, i.agent_id, i.topic_id, 77,
        i.slack_team_id, i.slack_channel_id, ${reply}, 'slack_user', 'U0A',
        ${word}, now() + interval '1 day'
      FROM conversation_inputs i
      WHERE i.topic_id = ${mine.topicId}::uuid AND i.slack_ts = ${ts}`);
    await db.execute(sql`
      UPDATE task_proposal_sources SET ts = ${reply}
      WHERE workspace_id = ${world.workspaceId}::uuid`);
    const hiddenId = await hidden(mine.topicId);
    await bookDue(hiddenId);
    await pass();
    await purgeSessions();
    expect(await pass()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual({});
  });

  test.each([
    ["forked", copyOf],
    ["carried on", carriedOn],
  ] as const)(
    "a session goes with the conversation whose words it holds, though the one between them, %s, was cleaned up",
    async (_, open) => {
      const word = randomUUID();
      const mine = await hidingThread(db, world, thread());
      const middle = await open(db, world, mine.sessionId, world.admin);
      const last = await carriedOn(
        db,
        world,
        middle,
        world.admin,
        undefined,
        word,
      );
      await db.execute(sql`UPDATE sessions SET admission_state = 'closed',
        status = 'stopped' WHERE id = ${middle}::uuid`);
      await db.execute(sql`
        DELETE FROM queue_messages WHERE session_id = ${middle}::uuid`);
      await db.execute(sql`UPDATE turns SET status = 'completed'
        WHERE session_id = ${middle}::uuid`);
      await seedSessionCleanup(db, {
        sessionId: middle,
        workspaceId: world.workspaceId,
        state: "deleted",
        purgeAfter: new Date(0),
      });
      await purgeSessions();
      expect(
        await count(sql`session_cleanups
          WHERE session_id = ${middle}::uuid AND state = 'purged'`),
      ).toBe(1);

      const id = await hidden(mine.sessionId);
      expect(await sessionHidingOf(db, last)).toBe(id);
      await hidingOf().restore({
        ...actIn(world, world.primaryOwner),
        hiddenId: id,
      });
      expect(await sessionHidingOf(db, last)).toBeNull();

      await bookDue(await hidden(mine.sessionId));
      await pass();
      await purgeSessions();
      expect(await pass()).toEqual({ finished: 1, waiting: 0, failed: 0 });
      expect(await rowsHolding(db, word)).toEqual({});
    },
  );

  test("[보안] every column a word could be put in is decided on, and none is that is gone", async () => {
    // Text of any kind, but for what a constraint keeps to a set of values.
    const columns = rowsOf<{ name: string; columns: string[] }>(
      await db.execute(sql`
        SELECT c.table_name AS name,
          array_agg(c.column_name::text ORDER BY c.column_name) AS columns
        FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.is_generated = 'NEVER' AND c.udt_name IN ('text', '_text',
            'varchar', '_varchar', 'bpchar', 'jsonb', '_jsonb', 'json', 'bytea')
          AND NOT EXISTS (
            SELECT 1 FROM pg_constraint k JOIN pg_attribute a
              ON a.attrelid = k.conrelid AND a.attname = c.column_name
            WHERE k.contype = 'c'
              AND k.conrelid = to_regclass(format('public.%I', c.table_name))
              AND k.conkey = ARRAY[a.attnum]
              AND pg_get_constraintdef(k.oid)
                ~ (${"CHECK \\(\\(\\(?"} || c.column_name || ${" = (ANY|'|\\()"}))
        GROUP BY 1`),
    );
    const purge: Record<string, string> = SESSION_TABLES_ON_PURGE;
    const decidedElsewhere = (name: string) =>
      !(name in WORDS_AT_DELETION) && purge[name] === "purge";
    expect(
      Object.fromEntries(
        columns
          .filter(({ name }) => !decidedElsewhere(name))
          .map((table) => [table.name, [...table.columns].sort()]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(WORDS_AT_DELETION).map(([name, listed]) => [
          name,
          listed
            .split(" ")
            .map((column) => column.replace(/^[-+]/, ""))
            .sort(),
        ]),
      ),
    );
  });

  test("why nothing went along to the next thread is no word of anyone's", async () => {
    const from = await hidingThread(db, world, thread());
    const next = await hidingThread(db, world, thread());
    const goesOn = async (notCarried: string) => {
      await db.execute(sql`
        INSERT INTO session_continuations
          (session_id, from_session_id, not_carried)
        VALUES (${next.sessionId}::uuid, ${from.sessionId}::uuid, ${notCarried})`);
    };
    await expect(goesOn("What someone said")).rejects.toMatchObject({
      cause: { constraint: "session_continuations_not_carried_check" },
    });
    await goesOn("audience");
  });

  test("a session kept for someone to look into is deleted with the rest, and the audit log says so without its words", async () => {
    const settled = await hidingThread(db, world, thread());
    const kept = await hidingThread(db, world, thread());
    await db.execute(sql`
      UPDATE sessions SET workspace_retained_until = now() + interval '14 days'
      WHERE id = ${kept.sessionId}::uuid`);
    const ids = [await hidden(settled.sessionId), await hidden(kept.sessionId)];
    for (const id of ids) expect(await book(id)).toEqual({ outcome: "done" });
    await daysPass(7);
    expect(await pass()).toEqual({ finished: 0, waiting: 2, failed: 0 });
    await purgeSessions();
    expect(await pass()).toEqual({ finished: 2, waiting: 0, failed: 0 });
    for (const operation of [
      "schedule_conversation_deletion",
      "delete_conversation",
    ]) {
      const told = rowsOf<{ id: string; unsettled: boolean }>(
        await db.execute(sql`
          SELECT result ->> 'hidden_id' AS id,
            (result -> 'unsettled_work')::boolean AS unsettled
          FROM receipts WHERE operation = ${operation}
            AND owner_id = ${world.workspaceId}`),
      );
      expect(new Map(told.map((row) => [row.id, row.unsettled]))).toEqual(
        new Map([
          [ids[0] as string, false],
          [ids[1] as string, true],
        ]),
      );
    }
  });

  test("the audit log says who booked it, when and why, and that it was carried out", async () => {
    const mine = await hidingThread(db, world, thread());
    const id = await hidden(mine.sessionId);
    await bookDue(id);
    await pass();
    await purgeSessions();
    await pass();
    const receipts = rowsOf<{
      operation: string;
      by: string | null;
      result: Record<string, unknown>;
    }>(
      await db.execute(sql`
        SELECT operation, actor ->> 'actor_user_id' AS by, result
        FROM receipts WHERE result ->> 'hidden_id' = ${id}
        ORDER BY created_at`),
    );
    const owner = idOf(world.primaryOwner);
    expect(receipts).toMatchObject([
      { operation: "hide_conversation", by: owner },
      {
        operation: "schedule_conversation_deletion",
        by: owner,
        result: { reason: "personal_data" },
      },
      {
        operation: "purge_inactive_session",
        by: null,
        result: { cause: "person_deleted" },
      },
      {
        operation: "delete_conversation",
        by: null,
        result: { reason: "personal_data", scheduled_by: owner, sessions: 1 },
      },
    ]);
  });

  test("[보안] whoever could see it is told it is being deleted, then that it was; who could not is told what anyone is of no conversation", async () => {
    const mine = await hidingThread(db, world, thread());
    const dm = await hidingDm(db, world);
    const toldOf = async (who: Caller, id: string) => {
      const { workspaceId, userId, viewer } = actIn(world, who);
      return createPostgresHideAsks(db).toldOf({
        workspaceId,
        userId,
        viewer,
        ref: { by: "id", id },
      });
    };
    const deletionOf = async (who: Caller, id: string) => {
      const { hidden } = await toldOf(who, id);
      return hidden && [hidden.deletion, hidden.inSlack];
    };
    for (const id of [mine.sessionId, dm.sessionId])
      await book(await hidden(id));
    const inDm = async () =>
      (
        await createPostgresDirectMessageReadStore(db).messages({
          workspaceId: world.workspaceId,
          conversationId: dm.conversationId,
          cursor: undefined,
          limit: 50,
        })
      ).hiddenTopics.map((topic) => [topic.deletion, topic.in_slack]);
    const nothing = await toldOf(world.admin, randomUUID());
    const expectAll = async (deletion: ConversationDeletion | null) => {
      expect(await deletionOf(world.member, mine.sessionId)).toEqual([
        deletion,
        true,
      ]);
      expect(await deletionOf(world.member, dm.sessionId)).toEqual([
        deletion,
        false,
      ]);
      expect(await inDm()).toEqual([[deletion, false]]);
      expect(await toldOf(world.admin, dm.sessionId)).toEqual(nothing);
    };
    // A booked one may still come back.
    await expectAll(null);
    await daysPass(7);
    await pass();
    await expectAll("deleting");
    await purgeSessions();
    await pass();
    await expectAll("deleted");
  });

  test("a session whose worker still runs is waited for, and goes once it is gone", async () => {
    const mine = await hidingThread(db, world, thread());
    const execution = randomUUID();
    await db.execute(sql`
      INSERT INTO worker_launches (execution_id, generation, backend, session_id)
      VALUES (${execution}, 1, 'docker', ${mine.sessionId}::uuid)`);
    const id = await hidden(mine.sessionId);
    await bookDue(id);
    const purging = () =>
      count(sql`session_cleanups WHERE session_id = ${mine.sessionId}::uuid`);
    for (const _again of [1, 2]) {
      expect(await pass()).toEqual({ finished: 0, waiting: 1, failed: 0 });
      expect(await purging()).toBe(0);
    }
    await db.execute(sql`
      UPDATE worker_launches SET slot_released_at = now()
      WHERE execution_id = ${execution}`);
    await pass();
    await purgeSessions();
    expect(await pass()).toEqual({ finished: 1, waiting: 0, failed: 0 });
  });

  test("without its record in the object store nothing begins, and the next pass tries again", async () => {
    const mine = await hidingThread(db, world, thread());
    const id = await hidden(mine.sessionId);
    await bookDue(id);
    const bucket = deletionBucket();
    bucket.state.down = true;
    const failures: unknown[] = [];
    const run = await createPostgresConversationDeletion(db, bucket.store).run(
      (error) => failures.push(error),
    );
    expect([run, failures.length]).toEqual([
      { finished: 0, waiting: 0, failed: 1 },
      1,
    ]);
    expect(await stateOf(id)).toBe("delete_scheduled");
    expect(
      await count(sql`conversation_turns WHERE id = ${mine.turnId}::uuid`),
    ).toBe(1);

    bucket.state.down = false;
    await pass(db, bucket.store);
    expect(await stateOf(id)).toBe("deleting");
    expect(bucket.records()).toMatchObject([
      { kind: "conversation_deleted", hidden_id: id },
    ]);
  });
});

describe("[보안] an owner books the deletion of what is in their list", () => {
  const bookAs = async (
    by: Caller,
    hiddenId: string,
    sessionCount: number,
  ): Promise<string> => {
    const { outcome } = await hidingOf().scheduleDeletion({
      ...actIn(world, by),
      hiddenId,
      reason: "personal_data",
      sessionCount,
      proof: await passwordProof(by),
    });
    return outcome;
  };

  test("one they may see, with a session of it they may not, which only the primary owner is told of", async () => {
    const mine = await hidingThread(db, world, thread());
    const theirs = await hidingDm(db, world);
    await copyOf(
      db,
      world,
      mine.sessionId,
      world.member,
      theirs.conversationId,
    );
    const id = await hidden(mine.sessionId);
    const listed = await hidingOf().find({
      ...actIn(world, world.admin),
      hiddenId: id,
    });
    expect(listed?.conversation?.sessions).toHaveLength(1);
    expect(await sessionsWith(id)).toBe(2);
    expect(await bookAs(world.admin, id, 2)).toBe("sessions_changed");
    expect(await bookAs(world.admin, id, 1)).toBe("done");
    expect(await stateOf(id)).toBe("delete_scheduled");
  });

  test("one they may see whose only session they may not: named by its topic, as one with none is", async () => {
    const { sessionId, topicId } = await hidingThread(db, world, thread());
    const alone = {
      sessionId,
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      scope: "private",
    } as const;
    await db
      .insert(schema.sessionShares)
      .values(alone)
      .onConflictDoUpdate({
        target: schema.sessionShares.sessionId,
        set: { scope: alone.scope },
      });
    const id = await hidden(sessionId);
    const listed = await hidingOf().find({
      ...actIn(world, world.admin),
      hiddenId: id,
    });
    expect(listed).toMatchObject({
      nameId: topicId,
      conversation: { sessionId: null, sessions: [], unsettled: false },
    });
    expect(JSON.stringify(listed)).not.toContain(sessionId);
    expect(await sessionsWith(id)).toBe(1);
    expect(await bookAs(world.admin, id, 0)).toBe("done");
  });

  test("one they hid without seeing it, by its id alone", async () => {
    const dm = await hidingDm(db, world);
    const done = await hidingOf().hide({
      ...actIn(world, world.admin),
      ref: { by: "id", id: dm.sessionId },
      reason: "sensitive",
      keep: [],
    });
    if (done.outcome !== "hidden") throw new Error(done.outcome);
    // How many sessions it has is theirs to know in no answer.
    expect(await bookAs(world.admin, done.hiddenId, 1)).toBe(
      "sessions_changed",
    );
    expect(await bookAs(world.admin, done.hiddenId, 0)).toBe("done");
  });

  test("one another owner hid that they may not see is as one that is not there", async () => {
    const id = await hidden((await hidingDm(db, world)).sessionId);
    for (const at of [id, randomUUID()]) {
      expect(await bookAs(world.admin, at, 1)).toBe("not_found");
    }
    expect(await stateOf(id)).toBe("hidden");
  });

  test("none by who is no owner at that moment", async () => {
    const id = await hidden(
      (await hidingThread(db, world, thread())).sessionId,
    );
    await db.execute(sql`
      UPDATE memberships SET role = 'member'
      WHERE user_id = ${idOf(world.admin)}::uuid`);
    expect(await bookAs(world.admin, id, 1)).toBe("owner_only");
    await db.execute(sql`
      UPDATE memberships SET role = 'owner', disabled_at = now()
      WHERE user_id = ${idOf(world.admin)}::uuid`);
    expect(await bookAs(world.admin, id, 1)).toBe("owner_only");
    expect(await stateOf(id)).toBe("hidden");
  });
});

test("[보안] a deletion is booked with the password the account has at that moment", async () => {
  const mine = await hidingThread(db, world, thread());
  const id = await hidden(mine.sessionId);
  expect(
    await hidingOf().scheduleDeletion({
      ...actIn(world, world.primaryOwner),
      hiddenId: id,
      reason: "personal_data",
      sessionCount: 1,
      proof: { kind: "password", passwordHash: "one changed since" },
    }),
  ).toEqual({ outcome: "sender_changed" });
  expect(await stateOf(id)).toBe("hidden");
});

test("[보안] one sign-in at the provider books one deletion", async () => {
  const userId = idOf(world.primaryOwner);
  const account = { issuer: "https://idp.example.invalid", subject: userId };
  const loginMethodId = randomUUID();
  const sessionId = randomUUID();
  await db
    .insert(schema.loginMethods)
    .values({ id: loginMethodId, userId, kind: "oidc", ...account });
  await db.insert(schema.webSessions).values({
    id: sessionId,
    userId,
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + DAY),
    loginMethodId,
  });
  const confirmationId = randomUUID();
  const bookWith = (hiddenId: string) =>
    hidingOf().scheduleDeletion({
      ...actIn(world, world.primaryOwner),
      hiddenId,
      reason: "personal_data",
      sessionCount: 1,
      proof: { kind: "provider", sessionId, ...account, confirmationId },
    });
  const [first, second, grown] = [
    await hidden((await hidingThread(db, world, thread())).sessionId),
    await hidden((await hidingThread(db, world, thread())).sessionId),
    await hidden((await hidingThread(db, world, thread())).sessionId),
  ];
  // A session joined it while they signed in.
  const joined = await hidingDm(db, world);
  await hideJoiningSession(db, joined.sessionId, grown);
  // One that books nothing leaves the sign-in to be used.
  expect(await bookWith(randomUUID())).toEqual({ outcome: "not_found" });
  expect(await bookWith(grown)).toEqual({ outcome: "sessions_changed" });
  expect(await stateOf(grown)).toBe("hidden");
  expect(await bookWith(first)).toEqual({ outcome: "done" });
  expect(await bookWith(second)).toEqual({ outcome: "already_used" });
  expect(await stateOf(second)).toBe("hidden");
});

describe("calling a deletion off", () => {
  const cancel = (hiddenId: string, by: Caller = world.primaryOwner) =>
    hidingOf().cancelDeletion({ ...actIn(world, by), hiddenId });
  const restore = (hiddenId: string) =>
    hidingOf().restore({ ...actIn(world, world.primaryOwner), hiddenId });

  test("within its days it stays hidden with every word, and can be restored", async () => {
    const mine = await hidingThread(db, world, thread());
    const carried = await carriedOn(db, world, mine.sessionId, world.admin);
    const id = await hidden(mine.sessionId);
    expect(await cancel(id)).toEqual({
      outcome: "wrong_state",
      state: "hidden",
    });
    await book(id);
    expect(await book(id)).toEqual({
      outcome: "wrong_state",
      state: "delete_scheduled",
    });
    expect(await restore(id)).toEqual({
      outcome: "wrong_state",
      state: "delete_scheduled",
    });
    expect(await cancel(id)).toEqual({ outcome: "done" });
    expect(await pass()).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(
      await count(sql`conversation_turns
        WHERE id = ${mine.turnId}::uuid AND answer_text = 'an answer'`),
    ).toBe(1);
    expect(await sessionHidingOf(db, carried)).toBe(id);
    expect(await restore(id)).toEqual({ outcome: "done" });
    expect(await sessionHidingOf(db, carried)).toBeNull();
    expect(
      await count(sql`session_carried_turns
        WHERE session_id = ${carried}::uuid AND asked IS NOT NULL`),
    ).toBe(2);
  });

  test("[보안] it is for the owner who booked it and the primary owner, and no other", async () => {
    const other = await person(db, world.workspaceId, "owner");
    const seen = await hidden(
      (await hidingThread(db, world, thread())).sessionId,
    );
    const cancelled = async (by: Caller) => {
      expect(await book(seen, world.admin)).toEqual({ outcome: "done" });
      expect(await cancel(seen, other)).toEqual({
        outcome: "scheduled_by_another",
      });
      expect(await cancel(seen, by)).toEqual({ outcome: "done" });
    };
    await cancelled(world.admin);
    await cancelled(world.primaryOwner);

    const unseen = await hidden((await hidingDm(db, world)).sessionId);
    await book(unseen);
    expect(await cancel(unseen, other)).toEqual({ outcome: "not_found" });
    await db.execute(sql`
      UPDATE memberships SET role = 'member'
      WHERE user_id = ${idOf(other)}::uuid`);
    expect(await cancel(unseen, other)).toEqual({ outcome: "owner_only" });
    expect(await stateOf(unseen)).toBe("delete_scheduled");
  });

  describe("[보안] booked by who is an owner no more", () => {
    const left = {
      "made a member": sql`UPDATE memberships SET role = 'member'`,
      "taken out of the workspace": sql`UPDATE memberships SET disabled_at = now()`,
    };
    const leaves = (how: keyof typeof left) =>
      db.execute(sql`${left[how]} WHERE user_id = ${idOf(world.admin)}::uuid
        AND workspace_id = ${world.workspaceId}::uuid`);
    /** Whether they see it is booked and that they may call it off. */
    const shown = async (hiddenId: string, by: Caller) => {
      const row = await hidingOf().find({ ...actIn(world, by), hiddenId });
      return row && [row.state, row.callableOff];
    };

    for (const how of Object.keys(left) as (keyof typeof left)[]) {
      test(`${how}: the primary owner and another owner who sees it may call it off in time`, async () => {
        const other = await person(db, world.workspaceId, "owner");
        const seen = await hidden(
          (await hidingThread(db, world, thread())).sessionId,
        );
        await book(seen, world.admin);
        expect(await shown(seen, other)).toEqual(["delete_scheduled", false]);
        await leaves(how);
        for (const by of [other, world.primaryOwner]) {
          expect(await shown(seen, by)).toEqual(["delete_scheduled", true]);
        }
        expect(await cancel(seen, world.admin)).toEqual({
          outcome: "owner_only",
        });
        expect(await cancel(seen, other)).toEqual({ outcome: "done" });
        expect(await stateOf(seen)).toBe("hidden");
        expect(await book(seen, world.admin)).toEqual({
          outcome: "owner_only",
        });
      });
    }

    test("it is carried out when nobody calls it off, and who may not see it is told of none", async () => {
      const other = await person(db, world.workspaceId, "owner");
      const unseen = await hidden((await hidingDm(db, world)).sessionId);
      await db.execute(sql`
        UPDATE hidden_conversations
        SET hidden_by_user_id = ${idOf(world.admin)}::uuid
        WHERE id = ${unseen}::uuid`);
      expect(
        await hidingOf().scheduleDeletion({
          ...actIn(world, world.admin),
          hiddenId: unseen,
          reason: "personal_data",
          sessionCount: 0,
          proof: await passwordProof(world.admin),
        }),
      ).toEqual({ outcome: "done" });
      await leaves("made a member");
      expect(await shown(unseen, other)).toBeNull();
      expect(await cancel(unseen, other)).toEqual({ outcome: "not_found" });
      await db.execute(sql`
        UPDATE hidden_conversations SET delete_after = now()
        WHERE id = ${unseen}::uuid`);
      await pass();
      expect(await stateOf(unseen)).toStartWith("delet");
      expect(await stateOf(unseen)).not.toBe("delete_scheduled");
    });
  });

  test("once its days are over, begun or not, it is refused", async () => {
    const mine = await hidingThread(db, world, thread());
    const id = await hidden(mine.sessionId);
    await book(id);
    await db.execute(sql`
      UPDATE hidden_conversations SET delete_after = now()
      WHERE id = ${id}::uuid`);
    expect(await cancel(id)).toEqual({
      outcome: "wrong_state",
      state: "delete_scheduled",
    });
    await pass();
    expect(await cancel(id)).toEqual({
      outcome: "wrong_state",
      state: "deleting",
    });
    expect(await restore(id)).toEqual({
      outcome: "wrong_state",
      state: "deleting",
    });
  });
});

test.each([
  [
    "a transfer",
    async (to: string) =>
      transferPrimaryOwner(db, {
        workspaceId: world.workspaceId,
        fromUserId: idOf(world.primaryOwner),
        toUserId: to,
        requestId: randomUUID(),
        proof: await passwordProof(world.primaryOwner),
      }),
  ],
  [
    "the server command",
    async (to: string) =>
      setPrimaryOwnerAsOperator(db, {
        email: `${to}@example.invalid`,
        receiptId: randomUUID(),
        link: {
          id: randomUUID(),
          tokenHash: randomBytes(32),
          ttlMs: 60_000,
          receiptId: randomUUID(),
        },
      }),
  ],
] as const)(
  "a primary owner named by %s has a day at least to call off what is booked, but for what is due, and is told when it begins",
  async (_name, give) => {
    const far = await hidingWorld(db);
    const ids: string[] = [];
    for (const _each of ["soon", "later", "due"])
      ids.push(
        await hidden((await hidingThread(db, world, thread())).sessionId),
      );
    for (const id of ids) expect(await book(id)).toEqual({ outcome: "done" });
    const [soon, later, due] = ids as [string, string, string];
    const theirs = await hidden(
      (await hidingThread(db, far, thread())).sessionId,
      "disabled",
      far,
    );
    const leftOf = async (id: string) =>
      rowsOf<{ hours: number }>(
        await db.execute(sql`
          SELECT round(extract(epoch FROM delete_after - now()) / 3600)::int
            AS hours FROM hidden_conversations WHERE id = ${id}::uuid`),
      )[0]?.hours;
    const booked = await bookedDeletions(db, world.workspaceId);
    expect(booked?.count).toBe(3);
    expect(await bookedDeletions(db, far.workspaceId)).toBeNull();
    for (const [id, hours] of [
      [soon, 1],
      [due, -1],
      [theirs, 1],
    ] as const)
      await db.execute(sql`
        UPDATE hidden_conversations SET state = 'delete_scheduled',
          delete_reason = 'other',
          delete_after = now() + make_interval(hours => ${hours})
        WHERE id = ${id}::uuid`);

    await give(idOf(world.admin));
    expect([
      await leftOf(soon),
      await leftOf(later),
      // It may have begun already, and its record be stored.
      await leftOf(due),
      await leftOf(theirs),
    ]).toEqual([24, 7 * 24, -1, 1]);
    const cancel = (hiddenId: string) =>
      hidingOf().cancelDeletion({ ...actIn(world, world.admin), hiddenId });
    expect(await cancel(due)).toEqual({
      outcome: "wrong_state",
      state: "delete_scheduled",
    });
    expect(await cancel(soon)).toEqual({ outcome: "done" });
    expect(await pass()).toEqual({ finished: 0, waiting: 1, failed: 0 });
    expect(await stateOf(due)).toBe("deleting");
  },
);

/** Hidden, and deleted for good. */
async function deleted(id: string, records?: Records) {
  const hiddenId = await hidden(id, records);
  await bookDue(hiddenId);
  await pass(db, records);
  await purgeSessions(db, records);
  await pass(db, records);
  expect(await stateOf(hiddenId)).toBe("deleted");
  return hiddenId;
}

describe("what an earlier release, which knows of no hiding, opened in a deleted thread", () => {
  const rowOf = (hiddenId: string) =>
    db
      .execute(sql`
        SELECT * FROM hidden_conversations WHERE id = ${hiddenId}::uuid`)
      .then(rowsOf);
  const receiptsOf = async (hiddenId: string) =>
    rowsOf<{ operation: string }>(
      await db.execute(sql`
        SELECT * FROM receipts WHERE result ->> 'hidden_id' = ${hiddenId}
        ORDER BY created_at, operation`),
    );

  test("stays until it is hidden and deleted like any other, and the deletion before keeps its own record", async () => {
    const [ts, word] = [thread(), randomUUID()];
    const old = await hidingThread(db, world, ts);
    const before = await deleted(old.sessionId);
    const [row, receipts] = [await rowOf(before), await receiptsOf(before)];
    const later = await hidingThread(db, world, ts);
    expect(later.topicId).toBe(old.topicId);
    await putWords(db, world, later, word, {
      threadTs: ts,
      besideTs: thread(),
    });

    const written = await rowsHolding(db, word);
    await pass();
    await purgeSessions();
    expect(await rowsHolding(db, word)).toEqual(written);
    const at = await hidingOf().preview({
      ...actIn(world, world.admin),
      ref: { by: "slack", channelId: HIDING_CHANNEL, ts, threadTs: null },
    });
    if (at.outcome !== "found") throw new Error(at.outcome);
    expect(at.conversation?.sessions.map((session) => session.id)).toEqual([
      later.sessionId,
    ]);

    const toldOf = async (id: string) => {
      const { workspaceId, userId, viewer } = actIn(world, world.member);
      const told = await createPostgresHideAsks(db).toldOf({
        workspaceId,
        userId,
        viewer,
        ref: { by: "id", id },
      });
      return [told.mayAsk, told.hidden && told.hidden.deletion];
    };
    expect(await toldOf(later.sessionId)).toEqual([true, null]);
    expect(await toldOf(old.sessionId)).toEqual([false, "deleted"]);
    const inThread = {
      installationId: world.installationId,
      channelId: HIDING_CHANNEL,
      threadTs: ts,
    };
    expect(await threadHidingOf(db, inThread)).toBe(before);

    const first = await hidden(later.sessionId);
    expect(await threadHidingOf(db, inThread)).toBe(first);
    expect(await toldOf(old.sessionId)).toEqual([false, "deleted"]);
    expect(
      await hidingOf().restore({
        ...actIn(world, world.primaryOwner),
        hiddenId: first,
      }),
    ).toEqual({ outcome: "done" });
    // The deleted one's session is not brought back with it.
    expect(await toldOf(later.sessionId)).toEqual([true, null]);
    expect(await toldOf(old.sessionId)).toEqual([false, "deleted"]);

    const again = await hidden(later.sessionId);
    expect(await sessionsWith(again)).toBe(1);
    await bookDue(again);
    await pass();
    await purgeSessions();
    expect(await pass()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowOf(before)).toEqual(row);
    expect(await receiptsOf(before)).toEqual(receipts);
    expect((await receiptsOf(again)).map((one) => one.operation)).toEqual([
      "hide_conversation",
      "schedule_conversation_deletion",
      "purge_inactive_session",
      "delete_conversation",
    ]);
    // Nothing is left there to hide.
    for (const id of [old.sessionId, later.sessionId])
      expect(
        await hidingOf().hide({
          ...actIn(world, world.primaryOwner),
          ref: { by: "id", id },
          reason: "other",
          keep: [],
        }),
      ).toEqual({ outcome: "already_hidden" });
  });

  test("a deletion that had begun takes the sessions it began with alone", async () => {
    const ts = thread();
    const old = await hidingThread(db, world, ts);
    const id = await hidden(old.sessionId);
    await bookDue(id);
    await pass();
    const later = await hidingThread(db, world, ts);
    const title = randomUUID();
    await db.execute(sql`
      UPDATE sessions SET title = ${title} WHERE id = ${later.sessionId}::uuid`);
    await purgeSessions();
    await pass();
    expect(await stateOf(id)).toBe("deleted");
    expect(await rowsHolding(db, title)).toEqual({ "sessions.title": 1 });
    await deleted(later.sessionId);
    expect(await rowsHolding(db, title)).toEqual({});
  });

  test("words in a DM's topic that opened no session are hidden and deleted too", async () => {
    const dm = await hidingDm(db, world);
    await deleted(dm.topicId);
    const word = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        input_text)
      VALUES (${randomUUID()}::uuid, ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${dm.conversationId}::uuid,
        ${dm.topicId}::uuid, 'web_input', 'received', 'user',
        ${idOf(world.member)}, ${word})`);
    // Sent with a file that no session took, another person's file beside it.
    const [inputId, file, another] = [randomUUID(), fileId(), fileId()];
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, requester_kind, requester_id, client_message_id, body,
        slack_mirror)
      VALUES (${inputId}::uuid, ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${dm.topicId}::uuid, 1, 'user',
        ${idOf(world.member)}, ${inputId}, ${word}, 'not_target')`);
    const files = createPostgresMessageFiles(db);
    for (const id of [file, another]) {
      await files.add({
        id,
        workspaceId: world.workspaceId,
        userId: idOf(world.member),
        name: "a.csv",
        bytes: 1,
        sha256: "a".repeat(64),
      });
    }
    await attachMessageFiles(db, [file], { inputId });
    const inDm = async () =>
      (
        await createPostgresDirectMessageReadStore(db).messages({
          workspaceId: world.workspaceId,
          conversationId: dm.conversationId,
          cursor: undefined,
          limit: 50,
        })
      ).hiddenTopics.map((topic) => topic.deletion);
    expect(await inDm()).toEqual(["deleted"]);
    const id = await hidden(dm.topicId);
    expect(await sessionsWith(id)).toBe(0);
    expect(await inDm()).toEqual([null]);
    await bookDue(id);
    await pass();
    expect(await stateOf(id)).toBe("deleted");
    expect(await rowsHolding(db, word)).toEqual({});
    // Its row gone, the next cleanup lets the upload go.
    expect(await files.waiting([file, another])).toEqual(new Set([another]));
  });

  test("is found by the thread's link when no topic is kept of it", async () => {
    const { workspaceId } = world;
    const linked = async () => {
      const releaseId = await makeFixtureRelease(db, { workspaceId });
      await releaseAgent(db, releaseId);
      const id = await openedSession(db, { releaseId }, world.member, null);
      await fixtureSessionThread(db, id);
      return id;
    };
    const old = await linked();
    await deleted(old);
    const later = await linked();
    const at = await hidingOf().preview({
      ...actIn(world, world.primaryOwner),
      ref: { by: "slack", channelId: "C1", ts: "100.1", threadTs: null },
    });
    const found = at.outcome === "found" ? at.conversation : null;
    expect(found?.nameId).toBe(later);
    // The deleted one's session is still linked there, and goes with neither.
    expect(found?.sessions.map(({ id }) => id)).toEqual([later]);
    expect(await sessionsWith(await hidden(later))).toBe(1);
    const told = await createPostgresHideAsks(db).toldOf({
      ...actIn(world, world.member),
      ref: { by: "id", id: old },
    });
    expect(told.hidden?.deletion).toBe("deleted");
  });
});

describe("a database restored from a backup", () => {
  test.each([
    ["before either deletion", "deleting", true],
    ["before either deletion, the first one's record lost", "deleting", false],
    ["after the first deletion", "deleted", true],
  ] as const)(
    "taken %s holds both of a thread deleted twice apart",
    async (_name, first, stored) => {
      const bucket = deletionBucket();
      const ts = thread();
      const old = await hidingThread(db, world, ts);
      let backup = await client.dumpDataDir("none");
      const before = await deleted(old.sessionId, bucket.store);
      const later = await hidingThread(db, world, ts);
      if (first === "deleted") backup = await client.dumpDataDir("none");
      const after = await hidden(later.sessionId, bucket.store);
      if (!stored)
        for (const [key, body] of bucket.objects) {
          const { kind, hidden_id } = JSON.parse(body);
          if (kind === "conversation_deleted" && hidden_id === before)
            bucket.objects.delete(key);
          if (kind === "session_purged") bucket.objects.delete(key);
        }

      const older = await PGlite.create({ loadDataDir: backup });
      try {
        const back = drizzle(older, { schema }) as unknown as Database;
        const start = async () =>
          applyDeletionRecords(
            back,
            bucket.store,
            await bucket.store.list(),
            (key, why) => {
              throw new Error(`cannot apply ${key}: ${why}`);
            },
          );
        await start();
        const states = async () => [
          await stateOf(before, back),
          await stateOf(after, back),
        ];
        expect(await states()).toEqual([first, "hidden"]);
        await pass(back, bucket.store);
        await purgeSessions(back, bucket.store);
        await pass(back, bucket.store);
        expect(await states()).toEqual(["deleted", "hidden"]);

        await bookDue(after);
        await pass(db, bucket.store);
        await start();
        expect(await states()).toEqual(["deleted", "deleting"]);
      } finally {
        await older.close();
      }
    },
    60_000,
  );

  test("[보안] hides and deletes nothing by a record that names another workspace than its row, and tells it", async () => {
    const bucket = deletionBucket();
    const mine = await hidingThread(db, world, thread());
    const backup = await client.dumpDataDir("none");
    await bookDue(await hidden(mine.sessionId, bucket.store));
    await pass(db, bucket.store);
    const records = bucket.records();
    expect(records.map((record) => record.kind).sort()).toEqual([
      "conversation_deleted",
      "conversation_hidden",
    ]);
    bucket.objects.clear();
    for (const record of records) {
      const foreign = { ...record, workspace_id: randomUUID() };
      bucket.objects.set(
        deletionRecordKey(foreign as DeletionRecord),
        JSON.stringify(foreign),
      );
    }

    const older = await PGlite.create({ loadDataDir: backup });
    try {
      const back = drizzle(older, { schema }) as unknown as Database;
      const told: string[] = [];
      expect(
        await applyDeletionRecords(
          back,
          bucket.store,
          await bucket.store.list(),
          (_key, why) => void told.push(why),
        ),
      ).toBe(0);
      expect(told).toEqual(["other_workspace", "other_workspace"]);
      expect(
        rowsOf(await back.execute(sql`SELECT 1 FROM hidden_conversations`)),
      ).toEqual([]);
    } finally {
      await older.close();
    }
  }, 60_000);

  test.each(["stored", "missing", "unreadable"] as const)(
    "keeps what was hidden or deleted again after a restore whose record is %s",
    async (how) => {
      const bucket = deletionBucket();
      const [mine, dm, gone] = [
        await hidingThread(db, world, thread()),
        await hidingDm(db, world),
        await hidingThread(db, world, thread()),
      ];
      const places = [
        mine.sessionId,
        dm.topicId,
        await openedSession(db, world, world.member, null),
        gone.sessionId,
      ];
      const backup = await client.dumpDataDir("none");
      const first: string[] = [];
      const again: string[] = [];
      for (const place of places) {
        const id = await hidden(place, bucket.store);
        first.push(id);
        expect(
          await hidingOf(bucket.store).restore({
            ...actIn(world, world.primaryOwner),
            hiddenId: id,
          }),
        ).toEqual({ outcome: "done" });
        again.push(await hidden(place, bucket.store));
      }
      await bookDue(again[3] as string);
      await pass(db, bucket.store);
      const kinds = bucket.records().map((record) => record.kind);
      expect([...new Set(kinds)].sort()).toEqual([
        "conversation_deleted",
        "conversation_hidden",
        "conversation_restored",
      ]);
      expect(kinds.length).toBe(13);
      for (const [key, body] of bucket.objects) {
        if (JSON.parse(body).kind !== "conversation_restored") continue;
        if (how === "missing") bucket.objects.delete(key);
        if (how === "unreadable") bucket.objects.set(key, "{}");
      }

      const older = await PGlite.create({ loadDataDir: backup });
      try {
        const back = drizzle(older, { schema }) as unknown as Database;
        const told: string[] = [];
        await applyDeletionRecords(
          back,
          bucket.store,
          await bucket.store.list(),
          (_key, why) => void told.push(why),
        );
        expect(told).toEqual(
          how === "unreadable" ? places.map(() => "unreadable") : [],
        );
        const states = (ids: string[]) =>
          Promise.all(ids.map((id) => stateOf(id, back)));
        expect(await states(first)).toEqual(places.map(() => undefined));
        expect(await states(again)).toEqual([
          "hidden",
          "hidden",
          "hidden",
          "deleting",
        ]);
      } finally {
        await older.close();
      }
    },
    60_000,
  );

  test("a record that is read only once the conversation was hidden again leaves that hiding and its deletion booked, and is told", async () => {
    const bucket = deletionBucket();
    const mine = await hidingThread(db, world, thread());
    const backup = await client.dumpDataDir("none");
    await bookDue(await hidden(mine.sessionId, bucket.store));
    await pass(db, bucket.store);
    const stored = [...bucket.objects];
    expect(stored.length).toBe(2);
    for (const [key] of stored) bucket.objects.set(key, "{}");

    const older = await PGlite.create({ loadDataDir: backup });
    try {
      const back = drizzle(older, { schema }) as unknown as Database;
      const start = async () => {
        const told: string[] = [];
        await applyDeletionRecords(
          back,
          bucket.store,
          await bucket.store.list(),
          (_key, why) => void told.push(why),
        );
        return told;
      };
      expect(await start()).toEqual(["unreadable", "unreadable"]);
      const store = createPostgresConversationHiding(back, "disabled");
      const act = actIn(world, world.primaryOwner);
      const again = await store.hide({
        ...act,
        ref: { by: "id", id: mine.sessionId },
        reason: "sensitive",
        keep: [],
      });
      if (again.outcome !== "hidden") throw new Error(again.outcome);
      expect(
        await store.scheduleDeletion({
          ...actIn(world, world.primaryOwner),
          hiddenId: again.hiddenId,
          reason: "personal_data",
          sessionCount: 1,
          proof: await passwordProof(world.primaryOwner),
        }),
      ).toEqual({ outcome: "done" });
      const rows = async () =>
        rowsOf(await back.execute(sql`SELECT * FROM hidden_conversations`));
      const before = await rows();

      for (const [key, body] of stored) bucket.objects.set(key, body);
      expect(await start()).toEqual(["hidden_since", "hidden_since"]);
      expect(await rows()).toEqual(before);
    } finally {
      await older.close();
    }
  }, 60_000);

  test("[보안] a record of another hiding of a deleted conversation's place changes nothing there, and is told", async () => {
    const mine = await hidingThread(db, world, thread());
    const beside = await hidingThread(db, world, thread());
    const bucket = deletionBucket();
    const id = await hidden(mine.sessionId, bucket.store);
    await bookDue(id);
    await pass(db, bucket.store);
    const records = bucket.records();
    bucket.objects.clear();
    const other = randomUUID();
    for (const record of records) {
      const later = {
        ...record,
        id: randomUUID(),
        at: new Date().toISOString(),
        hidden_id: other,
        sessions: [{ session_id: beside.sessionId, relation: "own" }],
      } as DeletionRecord;
      bucket.objects.set(deletionRecordKey(later), JSON.stringify(later));
    }
    for (const state of ["deleting", "deleted"]) {
      const told: string[] = [];
      expect(
        await applyDeletionRecords(
          db,
          bucket.store,
          await bucket.store.list(),
          (_key, why) => void told.push(why),
        ),
      ).toBe(0);
      expect(told).toEqual(["place_deleted", "place_deleted"]);
      expect(await stateOf(id)).toBe(state);
      await purgeSessions();
      await pass();
    }
    expect(await stateOf(other)).toBeUndefined();
    expect(
      await count(
        sql`hidden_sessions WHERE session_id = ${beside.sessionId}::uuid`,
      ),
    ).toBe(0);
  });

  test.each([
    ["taken before the conversation was hidden", false],
    ["taken while its deletion was booked", true],
  ])(
    "%s has a deleted conversation hidden before a request is taken, then deleted again",
    async (_name, booked) => {
      const bucket = deletionBucket();
      const word = randomUUID();
      const [ts, besideTs] = [thread(), thread()];
      const mine = await hidingThread(db, world, ts);
      await hidingThread(db, world, besideTs);
      await putWords(db, world, mine, word, { threadTs: ts, besideTs });
      // The same thread, hidden by another workspace in it.
      const far = await hidingWorld(db);
      const theirs = await hidden(
        (await hidingThread(db, far, ts)).sessionId,
        "disabled",
        far,
      );
      let backup = await client.dumpDataDir("none");
      const id = await hidden(mine.sessionId, bucket.store);
      await book(id);
      if (booked) backup = await client.dumpDataDir("none");
      await daysPass(7);
      await pass(db, bucket.store);
      await purgeSessions(db, bucket.store);
      await pass(db, bucket.store);
      expect(await stateOf(id)).toBe("deleted");

      const older = await PGlite.create({ loadDataDir: backup });
      try {
        const back = drizzle(older, { schema }) as unknown as Database;
        const start = async () =>
          applyDeletionRecords(
            back,
            bucket.store,
            await bucket.store.list(),
            (key) => {
              throw new Error(`cannot apply ${key}`);
            },
          );
        expect(await start()).toBeGreaterThan(0);
        expect(await stateOf(id, back)).toBe("deleting");
        await pass(back, bucket.store);
        await purgeSessions(back, bucket.store);
        expect(await pass(back, bucket.store)).toMatchObject({
          finished: 1,
        });
        expect(await rowsHolding(back, word)).toEqual({});
        expect(await stateOf(theirs, back)).toBe("hidden");
        expect(await start()).toBe(0);
      } finally {
        await older.close();
      }
    },
    60_000,
  );
});
