import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { releasedDeletions } from "../conversations/hidden-conversations.ts";
import { storePendingRecords } from "../deletion-records.ts";
import {
  databaseSinceReplay,
  markDeletionsReplayed,
  servedBy,
} from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSessionPurge } from "../sessions/cleanup-purge.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  actIn,
  copyOf,
  deletedBy,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingTeamTalk,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  daysCounted,
  restartBookedDeletions,
  startDaysOver,
} from "./booked-deletions.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { slackSessionCloseParticipation } from "./session-close-participation.ts";
import { slackSessionPurgeParticipation } from "./session-purge-participation.ts";

const HOUR = 60 * 60_000;

let client: PGlite;
let db: Database;
let world: HidingWorld;
let tick = 0;

const thread = () => {
  tick += 1;
  return `17200000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  await db.execute(sql`DELETE FROM hidden_conversations`);
  world = await hidingWorld(db);
  await markDeletionsReplayed(db, await servedBy(db));
});

type Records = Parameters<typeof createPostgresConversationHiding>[1];

const storeOf = (records: Records) =>
  createPostgresConversationHiding(db, records);
const act = (hiddenId: string) => ({
  ...actIn(world, world.primaryOwner),
  hiddenId,
});

const book = (sessionId: string, records: Records) =>
  deletedBy(db, world, world.primaryOwner, sessionId, records);

async function booked(records: Records, hiddenBefore = false) {
  const topic = await hidingThread(db, world, thread());
  if (hiddenBefore) {
    await hiddenBy(db, world, world.primaryOwner, topic.sessionId, records);
  }
  return { ...topic, id: await book(topic.sessionId, records) };
}

/** The hours each booked deletion has left. */
const hoursLeftIn = async (of: Database) =>
  Object.fromEntries(
    rowsOf<{ id: string; hours: number }>(
      await of.execute(sql`
        SELECT id::text AS id,
          round(extract(epoch FROM delete_after - now()) / 3600)::int AS hours
        FROM hidden_conversations WHERE state = 'delete_scheduled'
          AND only_session_id IS NULL`),
    ).map(({ id, hours }) => [id, hours]),
  );
/** As if all but an hour of the days had gone by. */
const nearlyOver = (of: Database) =>
  of.execute(sql`
    UPDATE hidden_conversations SET delete_after = now() + interval '1 hour'
    WHERE state = 'delete_scheduled' AND only_session_id IS NULL`);
const WEEK = 7 * 24;

/** What the API does before it takes a request. */
async function start(of: Database, records: Records): Promise<number> {
  const since = await servedBy(of);
  const keys = records === "disabled" ? [] : await records.list();
  if (records !== "disabled") {
    await applyDeletionRecords(of, records, keys, (key, why) => {
      throw new Error(`${key}: ${why}`);
    });
  }
  const restarted = await restartBookedDeletions(of, keys);
  await markDeletionsReplayed(of, since);
  return restarted;
}

const bookingsIn = async (of: Database) =>
  Object.fromEntries(
    rowsOf<{ id: string; state: string }>(
      await of.execute(
        sql`SELECT id::text AS id, state FROM hidden_conversations`,
      ),
    ).map(({ id, state }) => [id, state]),
  );

describe("a deletion called off after the backup", () => {
  test.each([
    ["in sight", true, undefined],
    ["hidden", true, "hidden"],
    ["in sight", false, undefined],
    ["hidden", false, "hidden"],
  ] as const)(
    "of what was %s before, with an object store: %p, is not carried out in the restored database before it can be called off again",
    async (how, stored, state) => {
      const bucket = deletionBucket();
      const records = stored ? bucket.store : "disabled";
      const mine = await booked(records, how === "hidden");
      const beside = await booked(records);
      const backup = await client.dumpDataDir("none");
      expect(await storeOf(records).cancelDeletion(act(mine.id))).toEqual({
        outcome: "done",
      });

      const older = await PGlite.create({ loadDataDir: backup });
      try {
        const back = drizzle(older, { schema }) as unknown as Database;
        await nearlyOver(back);
        // The bucket says which was called off, so the other goes on. Without
        // one nothing does, and there is a week to call it off again.
        expect(await start(back, records)).toBe(stored ? 0 : 2);
        const bookings = await bookingsIn(back);
        expect(bookings[mine.id]).toBe(
          stored ? (state as string) : "delete_scheduled",
        );
        expect(await hoursLeftIn(back)).toEqual(
          stored ? { [beside.id]: 1 } : { [mine.id]: WEEK, [beside.id]: WEEK },
        );
        await back.execute(sql`
          UPDATE hidden_conversations
          SET delete_after = delete_after - interval '2 hours'
          WHERE state = 'delete_scheduled'`);
        await createPostgresConversationDeletion(back, records).run((error) => {
          throw error;
        });
        const left = rowsOf<{ id: string }>(
          await back.execute(sql`
            SELECT id::text AS id FROM conversation_turns
            WHERE id IN (${mine.turnId}::uuid, ${beside.turnId}::uuid)`),
        ).map(({ id }) => id);
        expect(left.sort()).toEqual(
          (stored ? [mine.turnId] : [mine.turnId, beside.turnId]).sort(),
        );
      } finally {
        await older.close();
      }
    },
    60_000,
  );

  test("leaves a closed team's talk as it was before in the restored database too", async () => {
    const { store } = deletionBucket();
    const team = randomUUID();
    await db.execute(sql`
      INSERT INTO member_teams (id, workspace_id, name)
      VALUES (${team}::uuid, ${world.workspaceId}::uuid, 'former team')`);
    const talk = await hidingTeamTalk(db, world, { teamId: team });
    const id = await book(talk.topicId, store);
    const backup = await client.dumpDataDir("none");
    expect(await storeOf(store).cancelDeletion(act(id))).toEqual({
      outcome: "done",
    });
    expect(await bookingsIn(db)).toEqual({});

    const older = await PGlite.create({ loadDataDir: backup });
    try {
      const back = drizzle(older, { schema }) as unknown as Database;
      expect(await bookingsIn(back)).toEqual({ [id]: "delete_scheduled" });
      await start(back, store);
      expect(await bookingsIn(back)).toEqual({});
    } finally {
      await older.close();
    }
  }, 60_000);

  test.each([
    ["in sight", "counted anew at the start", false, true],
    ["hidden", "counted anew at the start", true, true],
    ["in sight", "as the bucket says", false, false],
    ["hidden", "as the bucket says", true, false],
  ] as const)(
    "is as it was once called off in a database restored from before its booking: %s, %s",
    async (_what, _how, before, loaded) => {
      const { store } = deletionBucket();
      const dm = await hidingDm(db, world);
      const theirs = await copyOf(db, world, dm.sessionId, world.admin);
      const backup = await client.dumpDataDir("none");
      if (before) {
        await hiddenBy(db, world, world.member, dm.sessionId, store);
      }
      const id = await book(dm.sessionId, store);

      const older = await PGlite.create({ loadDataDir: backup });
      try {
        const back = drizzle(older, { schema }) as unknown as Database;
        const there = createPostgresConversationHiding(back, store);
        if (loaded) await back.execute(markedBy({ loaded }));
        expect(await start(back, store)).toBe(loaded ? 1 : 0);
        expect(await bookingsIn(back)).toEqual({ [id]: "delete_scheduled" });
        expect(await there.cancelDeletion(act(id))).toEqual({
          outcome: "done",
        });
        expect(await bookingsIn(back)).toEqual(
          before ? { [id]: "hidden" } : {},
        );
        expect(await sessionHidingOf(back, theirs)).toBeNull();
        expect((await sessionHidingOf(back, dm.sessionId)) !== null).toBe(
          before,
        );
        const at = new Date(Date.now() - HOUR);
        const released = await releasedDeletions(back, world.workspaceId, at);
        expect(released?.count).toBe(loaded ? 1 : undefined);
      } finally {
        await older.close();
      }
    },
    60_000,
  );

  test("is recorded once the object store is back", async () => {
    const bucket = deletionBucket();
    const { id } = await booked(bucket.store, true);
    bucket.state.down = true;
    expect(await storeOf(bucket.store).cancelDeletion(act(id))).toEqual({
      outcome: "done",
    });
    const waiting = () =>
      db.execute(sql`SELECT body FROM pending_deletion_records`);
    const bodies = async () =>
      rowsOf<{ body: string }>(await waiting()).map(
        ({ body }) => JSON.parse(body).kind,
      );
    expect(await bodies()).toEqual(["conversation_deletion_cancelled"]);

    bucket.state.down = false;
    await storePendingRecords(db, bucket.store);
    expect(await bodies()).toEqual([]);
    expect(
      [...bucket.objects.values()].map((body) => JSON.parse(body).kind),
    ).toContain("conversation_deletion_cancelled");
  });
});

/** As if another server process had marked it; `loaded` from a dump. */
const markedBy = (how: { loaded?: boolean; unusedFor?: string } = {}) => sql`
  UPDATE deletion_replay SET
    served_by = 'before/' || split_part(served_by, '/', 2),
    written_in = ${how.loaded ? sql`'0'` : sql`pg_current_xact_id()::xid::text`},
    replayed_at = now() - ${how.unusedFor ?? "1 hour"}::interval`;

describe("a booked deletion when the database server is another", () => {
  test.each([
    ["is kept where the bucket has the record of its hiding", {}, true, 0],
    ["starts over where the bucket lost it", {}, "lost", 2],
    ["starts over without an object store", {}, false, 2],
    ["starts over in a database loaded from a dump", { loaded: true }, true, 2],
    [
      "starts over in one unused for more than a day",
      { unusedFor: "25 hours" },
      true,
      2,
    ],
  ] as const)("%s", async (_name, how, stored, count) => {
    const bucket = deletionBucket();
    const records = stored === false ? "disabled" : bucket.store;
    const shown = (await booked(records)).id;
    const before = (await booked(records, true)).id;
    const ids = [shown, before];
    if (stored === "lost") bucket.objects.clear();
    await nearlyOver(db);
    await db.execute(markedBy(how));
    expect(await start(db, records)).toBe(count);
    expect(await start(db, records)).toBe(0);
    expect(await bookingsIn(db)).toEqual({
      [shown]: "delete_scheduled",
      [before]: "delete_scheduled",
    });
    const hours = count === 0 ? 1 : WEEK;
    expect(await hoursLeftIn(db)).toEqual({
      [shown]: hours,
      [before]: hours,
    });
    const receipts = rowsOf<{ result: unknown }>(
      await db.execute(sql`
        SELECT result FROM receipts
        WHERE owner_id = ${world.workspaceId}
          AND operation = 'release_conversation_deletions'`),
    );
    const at = new Date(Date.now() - HOUR);
    const released = await releasedDeletions(db, world.workspaceId, at);
    if (count === 0) {
      expect([receipts, released]).toEqual([[], null]);
      return;
    }
    expect(receipts).toEqual([
      {
        result: {
          count,
          hidden_ids: ids.sort(),
          released_at: expect.any(String),
        },
      },
    ]);
    expect(released?.count).toBe(count);
    const other = await hidingWorld(db);
    expect(await releasedDeletions(db, other.workspaceId, at)).toBeNull();
    const later = new Date(Date.now() + HOUR);
    expect(await releasedDeletions(db, world.workspaceId, later)).toBeNull();
  });

  test("does not begin until the recorded deletions are applied there", async () => {
    const bucket = deletionBucket();
    const { id } = await booked(bucket.store);
    await db.execute(sql`
      UPDATE hidden_conversations SET delete_after = now()
      WHERE id = ${id}::uuid`);
    const pass = () =>
      createPostgresConversationDeletion(db, bucket.store).run((error) => {
        throw error;
      });
    await db.execute(markedBy());
    expect(await pass()).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await bookingsIn(db)).toEqual({ [id]: "delete_scheduled" });
    await start(db, bucket.store);
    expect(await pass()).toEqual({ finished: 0, waiting: 1, failed: 0 });
    expect(await bookingsIn(db)).toEqual({ [id]: "deleting" });
  });

  test("is left as it is by a start on the same server, however long unused", async () => {
    const { id } = await booked("disabled");
    await db.execute(sql`
      UPDATE deletion_replay SET written_in = pg_current_xact_id()::xid::text,
        replayed_at = now() - interval '3 days'`);
    expect(await databaseSinceReplay(db)).toBe("same");
    expect(await start(db, "disabled")).toBe(0);
    expect(await bookingsIn(db)).toEqual({ [id]: "delete_scheduled" });
  });

  test("has a day left from then, once; one whose days are over is not put off", async () => {
    const bucket = deletionBucket();
    const [soon, over] = [
      (await booked(bucket.store)).id,
      (await booked(bucket.store)).id,
    ];
    const dueIn = async (id: string) => {
      const [row] = rowsOf<{ hours: number }>(
        await db.execute(sql`
          SELECT round(extract(epoch FROM delete_after - now()) / 3600)::int
            AS hours
          FROM hidden_conversations WHERE id = ${id}::uuid`),
      );
      return row?.hours;
    };
    // The days since it was booked go by, for the audit log as well.
    const pass = async (id: string, hoursLeft: number) => {
      const after = new Date(Date.now() + hoursLeft * HOUR).toISOString();
      await db.execute(sql`
        UPDATE hidden_conversations SET delete_after = ${after}::timestamptz
        WHERE id = ${id}::uuid`);
      await db.execute(sql`
        UPDATE receipts SET result
          = result || jsonb_build_object('delete_after', ${after}::text)
        WHERE operation = 'schedule_conversation_deletion'
          AND result ->> 'hidden_id' = ${id}`);
    };
    await pass(soon, 3);
    await pass(over, -2);
    await db.execute(markedBy());
    expect(await start(db, bucket.store)).toBe(0);
    expect([await dueIn(soon), await dueIn(over)]).toEqual([24, -2]);

    await db.execute(sql`
      UPDATE hidden_conversations
      SET delete_after = delete_after - interval '20 hours'
      WHERE id = ${soon}::uuid`);
    await db.execute(markedBy());
    expect(await start(db, bucket.store)).toBe(0);
    expect(await dueIn(soon)).toBe(4);
  });
});

describe("the days the unused session cleanup counts", () => {
  test.each([
    ["start over in a database loaded from a dump", { loaded: true }, true],
    [
      "start over in one unused for more than a day",
      { unusedFor: "25 hours" },
      true,
    ],
    ["go on where the server was started again", {}, false],
    ["go on where it was not", null, false],
  ] as const)("%s", async (_name, how, anew) => {
    await db.execute(sql`DELETE FROM session_cleanups`);
    const { sessionId } = await hidingThread(db, world, thread());
    const told = (await hidingThread(db, world, thread())).sessionId;
    const workspaceId = world.workspaceId;
    await seedSessionCleanup(db, { sessionId, workspaceId, state: "deleted" });
    await seedSessionCleanup(db, {
      sessionId: told,
      workspaceId,
      state: "notified",
    });
    // Its days are over, and a closed session is taken to be deleted then.
    await db.execute(sql`
      UPDATE session_cleanups SET purge_after = now() - interval '1 hour'
      WHERE session_id = ${sessionId}::uuid`);
    await db.execute(sql`
      UPDATE sessions SET admission_state = 'closed', status = 'stopped'
      WHERE id = ${sessionId}::uuid`);
    await db.execute(sql`
      UPDATE turns SET status = 'completed'
      WHERE session_id = ${sessionId}::uuid`);
    // The cleanup ran an hour ago, so nothing but the restore tells.
    await db.execute(sql`
      INSERT INTO session_cleanup_sweep (id, last_run_at)
      VALUES (true, now() - interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET last_run_at = EXCLUDED.last_run_at`);
    if (how) await db.execute(markedBy(how));
    // The primary owner is told of it with the conversations'.
    expect(await start(db, "disabled")).toBe(anew ? 1 : 0);

    const { claimed } = await createPostgresSessionPurge(
      db,
      "disabled",
      slackSessionCloseParticipation,
      slackSessionPurgeParticipation,
    ).claim((error) => {
      throw error;
    });
    expect(claimed.some((claim) => claim.sessionId === sessionId)).toBe(!anew);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT state, purge_after > now() + interval '167 hours' AS anew
          FROM session_cleanups
          WHERE session_id IN (${sessionId}::uuid, ${told}::uuid)
          ORDER BY state`),
      ),
    ).toMatchObject(
      anew
        ? [{ state: "deleted", anew: true }, { state: "notified" }]
        : [{ state: "notified" }, { state: "purging", anew: false }],
    );
  });
});

describe("a copy of the disk put back", () => {
  test.each([
    ["whose operator says so", true],
    ["taken for a restart", false],
  ] as const)(
    "%s: what the days of the cleanup and of booked deletions do",
    async (_what, said) => {
      // A server of its own, so that what it counts is all there is.
      const { store } = deletionBucket();
      const { workspaceId } = world;
      await db.execute(sql`DELETE FROM session_cleanups`);
      const sessionId = async () =>
        (await hidingThread(db, world, thread())).sessionId;
      const told = { sessionId: await sessionId(), workspaceId };
      const hidden = { sessionId: await sessionId(), workspaceId };
      await seedSessionCleanup(db, { ...told, state: "notified" });
      await seedSessionCleanup(db, { ...hidden, state: "deleted" });
      const inSight = await booked(store);
      const before = await booked(store, true);
      const later = await sessionId();
      const backup = await client.dumpDataDir("none");
      const since = { sessionId: later, id: await book(later, store) };

      const older = await PGlite.create({ loadDataDir: backup });
      try {
        const back = drizzle(older, { schema }) as unknown as Database;
        const counted = { unused_sessions: 1, booked_deletions: 2 };
        await nearlyOver(back);
        expect(await daysCounted(back)).toEqual(counted);
        if (said) {
          // Before the API starts, as no service runs.
          expect(await startDaysOver(back)).toEqual(counted);
          expect(await hoursLeftIn(back)).toEqual({
            [inSight.id]: WEEK,
            [before.id]: WEEK,
          });
        }
        // What was booked since the backup is brought back by its record.
        expect(await start(back, store)).toBe(said ? 4 : 0);
        expect(await daysCounted(back)).toEqual({
          ...counted,
          booked_deletions: 3,
        });
        expect(await hoursLeftIn(back)).toEqual(
          said
            ? { [inSight.id]: WEEK, [before.id]: WEEK, [since.id]: WEEK }
            : { [inSight.id]: 1, [before.id]: 1, [since.id]: WEEK },
        );
        expect(await sessionHidingOf(back, inSight.sessionId)).toBe(inSight.id);
        expect(await sessionHidingOf(back, since.sessionId)).toBe(since.id);
        expect(await start(back, store)).toBe(0);
      } finally {
        await older.close();
      }
    },
    60_000,
  );
});
