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
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { createPostgresDirectMessageReadStore } from "../conversations/direct-message-reads.ts";
import { createPostgresSessionPurge } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { putWords, rowsHolding } from "../testing/conversation-words.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  actIn,
  copyOf,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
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

const thread = () => {
  tick += 1;
  return `17100000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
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
async function hidden(id: string, records?: Records) {
  const done = await hidingOf(records).hide({
    ...actIn(world, world.primaryOwner),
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

/** Booked by a person who just gave the password their account has. */
async function book(hiddenId: string, by = world.primaryOwner) {
  const [user] = rowsOf<{ hash: string }>(
    await db.execute(sql`
      SELECT password_hash AS hash FROM users WHERE id = ${idOf(by)}::uuid`),
  );
  return hidingOf().scheduleDeletion({
    ...actIn(world, by),
    hiddenId,
    reason: "personal_data",
    sessionCount: await sessionsWith(hiddenId),
    proof: { kind: "password", passwordHash: user?.hash ?? "" },
  });
}

const inDays = (days: number) => new Date(Date.now() + days * DAY);

/** One pass of the reconciler's step. */
const pass = (days = 8, of = db, records: Records = "disabled") =>
  createPostgresConversationDeletion(of, records).run(inDays(days), (error) => {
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
    const before = await rowsHolding(db, kept);
    // Enough places for the scan to mean something.
    expect(Object.keys(before).length).toBeGreaterThan(8);

    const ids = [await hidden(mine.sessionId), await hidden(dm.topicId)];
    for (const id of ids) expect(await book(id)).toEqual({ outcome: "done" });
    const held = await rowsHolding(db, word);
    expect(await pass(6)).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual(held);

    // The sessions' words go with the job that purges sessions.
    expect(await pass()).toEqual({ finished: 0, waiting: 2, failed: 0 });
    await purgeSessions();
    expect(await pass()).toEqual({ finished: 2, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual(before);
    expect(await Promise.all(ids.map((id) => stateOf(id)))).toEqual([
      "deleted",
      "deleted",
    ]);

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
    expect(await pass()).toEqual({ finished: 0, waiting: 0, failed: 0 });
  });

  test("the audit log says who booked it, when and why, and that it was carried out", async () => {
    const mine = await hidingThread(db, world, thread());
    const id = await hidden(mine.sessionId);
    await book(id);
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
    await book(id);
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
    await book(id);
    const bucket = deletionBucket();
    bucket.state.down = true;
    const failures: unknown[] = [];
    const run = await createPostgresConversationDeletion(db, bucket.store).run(
      inDays(8),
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
    await pass(8, db, bucket.store);
    expect(await stateOf(id)).toBe("deleting");
    expect(bucket.records()).toMatchObject([
      { kind: "conversation_deleted", hidden_id: id },
    ]);
  });
});

test("[보안] a deletion is booked for the primary owner of that moment alone, with the password their account has then", async () => {
  const mine = await hidingThread(db, world, thread());
  const id = await hidden(mine.sessionId);
  expect(await book(id, world.admin)).toEqual({
    outcome: "primary_owner_only",
  });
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
    expect(await restore(id)).toEqual({ outcome: "done" });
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

describe("a database restored from a backup", () => {
  test("[보안] hides and deletes nothing by a record that names another workspace than its row, and tells it", async () => {
    const bucket = deletionBucket();
    const mine = await hidingThread(db, world, thread());
    const backup = await client.dumpDataDir("none");
    await book(await hidden(mine.sessionId, bucket.store));
    await pass(8, db, bucket.store);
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
      let backup = await client.dumpDataDir("none");
      const id = await hidden(mine.sessionId, bucket.store);
      await book(id);
      if (booked) backup = await client.dumpDataDir("none");
      await pass(8, db, bucket.store);
      await purgeSessions(db, bucket.store);
      await pass(8, db, bucket.store);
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
        await pass(0, back, bucket.store);
        await purgeSessions(back, bucket.store);
        expect(await pass(0, back, bucket.store)).toMatchObject({
          finished: 1,
        });
        expect(await rowsHolding(back, word)).toEqual({});
        expect(await start()).toBe(0);
      } finally {
        await older.close();
      }
    },
    60_000,
  );
});
