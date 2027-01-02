// The booked deletion of a session alone, unused for long: who calls it off,
// what its conversation's hiding does to it, and what is said of it where its
// row and its cleanup differ.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { matchUnusedDeletions } from "../conversations/index.ts";
import {
  createPostgresSessionCleanup,
  createPostgresSessionPurge,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionCleanedUp } from "../sessions/cleanup-hidden.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  actIn,
  deletedBy,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import {
  type CleanupState,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { releaseUnusedOfTopic } from "./unused-deletions.ts";

const HOUR = 3_600_000;
let client: PGlite;
let db: Database;
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 60_000);
afterEach(() => client.close());

const onFailure = (error: unknown) => {
  throw error;
};
const store = () =>
  createPostgresConversationHiding(db, "disabled", async () => "none");
let threads = 0;
const thread = (world: HidingWorld) => {
  threads += 1;
  return hidingThread(db, world, `1710000001.${threads}00100`);
};

/** Booked as unused, its days over an hour ago or in `hours`. */
const unused = (world: HidingWorld, sessionId: string, hours = -1) =>
  seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "deleted",
    purgeAfter: new Date(Date.now() + hours * HOUR),
  });

/** What every read of sessions asks: whether it is out of sight. */
const outOfSight = async (sessionId: string) =>
  rowsOf<{ gone: boolean }>(
    await db.execute(
      sql`SELECT ${sessionCleanedUp(sql`${sessionId}::uuid`)} AS gone`,
    ),
  )[0]?.gone;

const stateOf = async (sessionId: string) =>
  rowsOf<{ state: string }>(
    await db.execute(sql`SELECT state FROM session_cleanups
      WHERE session_id = ${sessionId}::uuid`),
  )[0]?.state;

const rowOf = async (sessionId: string) =>
  rowsOf<{ id: string; state: string }>(
    await db.execute(sql`SELECT id::text AS id, state FROM hidden_conversations
      WHERE only_session_id = ${sessionId}::uuid`),
  )[0];

const workEnded = async (sessionId: string) => {
  await db.execute(sql`UPDATE turns SET status = 'completed', ended_at = now()
    WHERE session_id = ${sessionId}::uuid`);
  await db.execute(sql`UPDATE sessions SET admission_state = 'paused',
    status = 'idle' WHERE id = ${sessionId}::uuid`);
};

test("[보안] only who has it in their list of hidden conversations calls it off", async () => {
  const seen: Record<string, unknown> = {};
  for (const kind of ["thread", "dm", "private", "shared"] as const) {
    const world = await hidingWorld(
      db,
      kind === "private" ? "private_channel" : "public_channel",
    );
    const reader = await person(db, world.workspaceId, "member");
    let sessionId: string;
    if (kind === "dm") ({ sessionId } = await hidingDm(db, world));
    else if (kind === "shared") {
      sessionId = await openedSession(db, world, world.member, null);
      await shareWith(db, sessionId, { people: [reader] });
    } else ({ sessionId } = await thread(world));
    for (const [who, caller] of Object.entries({
      member: world.member,
      reader,
      owner: world.admin,
      primary: world.primaryOwner,
    })) {
      await unused(world, sessionId, 24);
      const hiddenId = (await rowOf(sessionId))?.id;
      if (hiddenId === undefined) throw new Error("not booked");
      const act = actIn(world, caller);
      const { items } = await store().list({
        ...act,
        cursor: undefined,
        limit: 50,
      });
      const { outcome } = await store().cancelDeletion({ ...act, hiddenId });
      seen[`${kind} ${who}`] = [items.length, outcome];
    }
  }
  const its = [1, "done"];
  const not = [0, "refused"];
  expect(seen).toEqual({
    "thread member": not,
    "thread reader": not,
    "thread owner": its,
    "thread primary": its,
    "dm member": its,
    "dm reader": not,
    "dm owner": not,
    "dm primary": not,
    "private member": not,
    "private reader": not,
    "private owner": not,
    "private primary": not,
    "shared member": not,
    "shared reader": not,
    "shared owner": not,
    "shared primary": not,
  });
});

test.each(["the hourly run", "the daily job"] as const)(
  "with the period turned off, %s lets go of what was booked for being unused, and of no deletion a person asked for",
  async (by) => {
    const world = await hidingWorld(db);
    const [running, over, asked, begun] = [
      await thread(world),
      await thread(world),
      await thread(world),
      await thread(world),
    ];
    await unused(world, running.sessionId, 24);
    for (const { sessionId } of [over, asked, begun]) {
      await unused(world, sessionId);
    }
    const askedId = await deletedBy(db, world, world.admin, asked.topicId);
    await db.execute(sql`UPDATE session_cleanups
      SET state = 'purging', purge_claimed_at = now()
      WHERE session_id = ${begun.sessionId}::uuid`);

    const cleanup = createPostgresSessionCleanup(db);
    expect(
      await (by === "the daily job"
        ? cleanup.closeDue(0, onFailure)
        : cleanup.apply(0, onFailure)),
    ).toMatchObject({ released: 3, closed: 0, failed: 0 });

    for (const { sessionId } of [running, over]) {
      expect(await stateOf(sessionId)).toBe("restored");
      expect(await rowOf(sessionId)).toBeUndefined();
      expect(await outOfSight(sessionId)).toBe(false);
    }
    expect(await outOfSight(asked.sessionId)).toBe(true);
    const [deletion] = rowsOf<{ state: string }>(
      await db.execute(sql`SELECT state FROM hidden_conversations
        WHERE id = ${askedId}::uuid`),
    );
    expect(deletion?.state).toBe("delete_scheduled");
    expect(await stateOf(begun.sessionId)).toBe("purging");
  },
);

describe("one whose days are over does not come back", () => {
  test.each([
    [
      "hidden and shown again",
      async (world: HidingWorld, topicId: string) => {
        const hiddenId = await hiddenBy(db, world, world.admin, topicId);
        return () =>
          store().restore({ ...actIn(world, world.admin), hiddenId });
      },
    ],
    [
      "booked for deletion and called off",
      async (world: HidingWorld, topicId: string) => {
        const hiddenId = await deletedBy(db, world, world.admin, topicId);
        return () =>
          store().cancelDeletion({ ...actIn(world, world.admin), hiddenId });
      },
    ],
    [
      "hidden, booked, and called off and shown again",
      async (world: HidingWorld, topicId: string) => {
        const act = actIn(world, world.admin);
        const hiddenId = await hiddenBy(db, world, world.admin, topicId);
        await deletedBy(db, world, world.admin, topicId);
        return async () => {
          await store().cancelDeletion({ ...act, hiddenId });
          return store().restore({
            ...act,
            receiptId: randomUUID(),
            hiddenId,
          });
        };
      },
    ],
  ])(
    "with its conversation %s, and is deleted meanwhile too",
    async (_, hide) => {
      const world = await hidingWorld(db);
      const [over, going] = [await thread(world), await thread(world)];
      await unused(world, over.sessionId);
      await unused(world, going.sessionId, 24);
      const [backOver, backGoing] = [
        await hide(world, over.topicId),
        await hide(world, going.topicId),
      ];
      for (const { sessionId } of [over, going]) await workEnded(sessionId);

      // The daily job goes on while it is hidden: it is closed, then purged.
      const closed = await createPostgresSessionCleanup(db).closeDue(
        30,
        onFailure,
      );
      expect(closed).toMatchObject({ closed: 1, released: 0 });
      expect(await backOver()).toEqual({ outcome: "done" });
      expect(await outOfSight(over.sessionId)).toBe(true);
      expect(await stateOf(over.sessionId)).toBe("deleted");
      expect((await rowOf(over.sessionId))?.state).toBe("delete_scheduled");
      const purge = createPostgresSessionPurge(db, "disabled");
      expect((await purge.claim(onFailure)).claimed).toEqual([
        { sessionId: over.sessionId, takenOver: false },
      ]);

      // One whose days still ran is in use again.
      expect(await backGoing()).toEqual({ outcome: "done" });
      expect(await outOfSight(going.sessionId)).toBe(false);
    },
  );

  test("and is purged while its conversation is hidden", async () => {
    const world = await hidingWorld(db);
    const { sessionId, topicId } = await thread(world);
    await unused(world, sessionId);
    await hiddenBy(db, world, world.admin, topicId);
    await workEnded(sessionId);
    await createPostgresSessionCleanup(db).closeDue(30, onFailure);
    const { claimed } = await createPostgresSessionPurge(db, "disabled").claim(
      onFailure,
    );
    expect(claimed).toEqual([{ sessionId, takenOver: false }]);
  });

  test("nor is it given its days again once the daily job was away for two", async () => {
    const world = await hidingWorld(db);
    const { sessionId, topicId } = await thread(world);
    await unused(world, sessionId);
    const hiddenId = await hiddenBy(db, world, world.admin, topicId);
    await workEnded(sessionId);
    const cleanup = createPostgresSessionCleanup(db);
    await cleanup.apply(30, onFailure);
    await db.execute(sql`UPDATE session_cleanup_sweep
      SET last_run_at = now() - interval '2 days'`);
    await cleanup.apply(30, onFailure);
    await store().restore({ ...actIn(world, world.admin), hiddenId });
    expect(await stateOf(sessionId)).toBe("deleted");
    expect(await outOfSight(sessionId)).toBe(true);
  });

  test("but one hidden before they were over does, however late it is shown again", async () => {
    const world = await hidingWorld(db);
    const { sessionId, topicId } = await thread(world);
    await unused(world, sessionId, 24);
    const hiddenId = await hiddenBy(db, world, world.admin, topicId);
    // As the releases before this one leave it: hidden, and booked still.
    await db.execute(sql`UPDATE session_cleanups
      SET state = 'deleted', purge_after = now() - interval '1 hour'
      WHERE session_id = ${sessionId}::uuid`);
    await db.execute(sql`UPDATE hidden_conversations
      SET hidden_at = now() - interval '2 hours'
      WHERE id = ${hiddenId}::uuid`);
    await workEnded(sessionId);
    await createPostgresSessionCleanup(db).closeDue(30, onFailure);
    const { claimed } = await createPostgresSessionPurge(db, "disabled").claim(
      onFailure,
    );
    expect(claimed).toEqual([]);
    const act = actIn(world, world.admin);
    expect(await store().restore({ ...act, hiddenId })).toEqual({
      outcome: "done",
    });
    expect(await outOfSight(sessionId)).toBe(false);
  });
});

/** Its cleanup moves on with no word to its row, as an older image does. */
const movedAlone = (sessionId: string, state: CleanupState) =>
  db.execute(sql`
    UPDATE session_cleanups SET state = ${state},
      restored_at = CASE WHEN ${state} = 'restored' THEN now() END,
      purge_claimed_at = CASE WHEN ${state} IN ('purging', 'purged') THEN now() END,
      purged_at = CASE WHEN ${state} = 'purged' THEN now() END
    WHERE session_id = ${sessionId}::uuid`);

const withoutRows = () =>
  db.execute(sql`DELETE FROM hidden_conversations
    WHERE only_session_id IS NOT NULL`);

describe("where its row and its cleanup differ", () => {
  const saidTo = async (world: HidingWorld, who: Caller, sessionId: string) => {
    const act = actIn(world, who);
    const { hidden, mayHide } = await store().toldOf({
      ...act,
      ref: { by: "id", id: sessionId },
    });
    const { items } = await store().list({
      ...act,
      cursor: undefined,
      limit: 50,
    });
    return {
      hidden: hidden && {
        unused: hidden.unused,
        booked: hidden.deleteAfter !== null,
        deletion: hidden.deletion,
      },
      mayHide,
      listed: items.length,
    };
  };

  test.each([
    ["restored", null],
    ["purging", "deleting"],
    ["purged", "deleted"],
  ] as const)(
    "one %s is said to be what its cleanup says, before its row is matched and after",
    async (state, deletion) => {
      const world = await hidingWorld(db);
      const [dm, team] = [await hidingDm(db, world), await thread(world)];
      for (const { sessionId } of [dm, team]) {
        await unused(world, sessionId, 24);
        await movedAlone(sessionId, state);
        expect((await rowOf(sessionId))?.state).toBe("delete_scheduled");
      }
      const said = async () => [
        await saidTo(world, world.member, dm.sessionId),
        await saidTo(world, world.member, team.sessionId),
        await saidTo(world, world.primaryOwner, team.sessionId),
      ];
      const before = await said();
      const hidden =
        deletion === null ? null : { unused: true, booked: false, deletion };
      for (const one of before) {
        expect(one).toMatchObject({ hidden, listed: 0 });
      }
      expect(before.map(({ mayHide }) => mayHide)).toEqual(
        deletion === null ? [true, false, true] : [false, false, false],
      );

      await matchUnusedDeletions(db);
      expect(await said()).toEqual(before);
      for (const { sessionId } of [dm, team]) {
        expect((await rowOf(sessionId))?.state).toBe(
          (
            {
              restored: undefined,
              purging: "delete_scheduled",
              purged: "deleted",
            } as const
          )[state],
        );
      }
    },
  );

  test("one booked with no row is said to be booked, comes back by a post in its thread, and has a row once matched", async () => {
    const world = await hidingWorld(db);
    const [told, posted] = [await thread(world), await thread(world)];
    for (const { sessionId } of [told, posted]) {
      await unused(world, sessionId, 24);
    }
    await withoutRows();
    const one = await store().toldOf({
      ...actIn(world, world.primaryOwner),
      ref: { by: "id", id: told.sessionId },
    });
    expect(one.hidden).toMatchObject({
      id: null,
      unused: true,
      deletion: null,
      deleteAfter: expect.any(Date),
      returnsWhenCalledOff: true,
    });
    await releaseUnusedOfTopic(db, {
      workspaceId: world.workspaceId,
      conversationId: posted.conversationId,
      topicId: posted.topicId,
      userId: idOf(world.member),
    });
    expect([
      await outOfSight(told.sessionId),
      await outOfSight(posted.sessionId),
    ]).toEqual([true, false]);

    await matchUnusedDeletions(db);
    expect(await rowOf(told.sessionId)).toMatchObject({
      state: "delete_scheduled",
    });
    expect(await rowOf(posted.sessionId)).toBeUndefined();
  });
});
