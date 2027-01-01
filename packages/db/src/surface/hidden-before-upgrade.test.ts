import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  insertHiddenConversation,
  setHiddenDeletion,
} from "../conversations/index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { putAway, sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  actIn,
  copyOf,
  deletedBy,
  type HidingTopic,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

/*
 * What a release before a person hid their own 1:1 left behind: the primary
 * owner hid it for them, with every session carried on from it, for a reason.
 */

const DAY = 24 * 60 * 60_000;

let client: PGlite;
let db: Database;
let world: HidingWorld;
let store: ReturnType<typeof createPostgresConversationHiding>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresConversationHiding(db, "disabled");
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  world = await hidingWorld(db);
});

/** The member's 1:1 and an owner's session forked from it, both hidden. */
async function hiddenThen(deleteAfter?: Date) {
  const dm = await hidingDm(db, world);
  const apart = await copyOf(db, world, dm.sessionId, world.admin);
  const id = randomUUID();
  const by = idOf(world.primaryOwner);
  await insertHiddenConversation(db, {
    id,
    workspaceId: world.workspaceId,
    sessionId: dm.sessionId,
    topicId: dm.topicId,
    thread: null,
    reason: "sensitive",
    userId: by,
    saw: false,
    at: new Date(Date.now() - DAY),
  });
  await putAway(db, {
    cause: "person_hid",
    hiddenId: id,
    sessions: [
      { sessionId: dm.sessionId, relation: "own" },
      { sessionId: apart, relation: "copy" },
    ],
  });
  if (deleteAfter) {
    await setHiddenDeletion(db, id, {
      state: "delete_scheduled",
      reason: "requested",
      userId: by,
      after: deleteAfter,
    });
  }
  return { ...dm, id, apart };
}

const hidden = async (...ids: string[]) =>
  (await Promise.all(ids.map((id) => sessionHidingOf(db, id)))).map(
    (one) => one !== null,
  );
const act = (by: Caller, hiddenId: string) => ({
  ...actIn(world, by),
  hiddenId,
});
const turnsLeft = async ({ turnId }: HidingTopic) =>
  rowsOf(
    await db.execute(
      sql`SELECT 1 FROM conversation_turns WHERE id = ${turnId}::uuid`,
    ),
  ).length;

test("a person brings back the 1:1 an owner had hidden, and what others carried on from it waits for them", async () => {
  const { id, sessionId, apart } = await hiddenThen();
  expect((await store.restore(act(world.admin, id))).outcome).toBe("refused");
  expect(await store.restore(act(world.member, id))).toEqual({
    outcome: "done",
  });
  expect(await hidden(sessionId, apart)).toEqual([false, true]);
});

test("a deletion booked before keeps its day, and is called off by an owner who may delete it", async () => {
  const at = new Date(Date.now() + 3 * DAY);
  const [due, off] = [await hiddenThen(at), await hiddenThen(at)];
  expect(await store.find(act(world.primaryOwner, due.id))).toMatchObject({
    state: "delete_scheduled",
    deleteAfter: at,
    callableOff: true,
    conversation: null,
  });
  expect(await store.cancelDeletion(act(world.member, off.id))).toMatchObject({
    outcome: "refused",
  });
  expect(await store.cancelDeletion(act(world.admin, off.id))).toEqual({
    outcome: "done",
  });

  const pass = () =>
    createPostgresConversationDeletion(db, "disabled").run((error) => {
      throw error;
    });
  await pass();
  expect(await turnsLeft(due)).toBe(1);
  await db.execute(sql`UPDATE hidden_conversations SET delete_after = now()
    WHERE state = 'delete_scheduled'`);
  await pass();
  expect([await turnsLeft(due), await turnsLeft(off)]).toEqual([0, 1]);
  expect(await hidden(due.sessionId, due.apart, off.sessionId)).toEqual([
    true,
    true,
    true,
  ]);
});

/** As the release before left a booking: nothing in its rows says what it hid. */
const bookedThen = async (hiddenId: string) => {
  await db.execute(sql`
    UPDATE hidden_conversations SET deletion_hid = NULL
    WHERE id = ${hiddenId}::uuid`);
  await db.execute(sql`UPDATE hidden_sessions SET by_deletion = false`);
};
const off = async (by: Caller, hiddenId: string) =>
  (await store.cancelDeletion(act(by, hiddenId))).outcome;

test("a deletion booked before of what was in sight is called off to that, as its receipt says", async () => {
  const dm = await hidingDm(db, world);
  const apart = await copyOf(db, world, dm.sessionId, world.admin);
  const booked = await deletedBy(db, world, world.admin, dm.sessionId);
  await bookedThen(booked);
  expect(await store.find(act(world.admin, booked))).toMatchObject({
    returnsWhenCalledOff: true,
  });
  expect(await off(world.admin, booked)).toBe("done");
  expect(await hidden(dm.sessionId, apart)).toEqual([false, false]);
});

/** As the release before writes what it does to a booking. */
const calledOffThen = (hiddenId: string) =>
  db.execute(sql`
    UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
      delete_by_user_id = NULL, delete_after = NULL
    WHERE id = ${hiddenId}::uuid`);
const bookedAgainThen = async (hiddenId: string) => {
  const at = new Date(Date.now() + 60_000);
  const due = new Date(at.getTime() + 7 * 86_400_000).toISOString();
  await db.execute(sql`
    UPDATE hidden_conversations SET state = 'delete_scheduled',
      delete_reason = 'personal_data', delete_after = ${due}::timestamptz,
      delete_by_user_id = ${idOf(world.admin)}::uuid
    WHERE id = ${hiddenId}::uuid`);
  await db.execute(sql`
    INSERT INTO receipts (id, owner_id, operation, target_ref, actor, result,
      created_at, status)
    SELECT gen_random_uuid(), r.owner_id, r.operation, r.target_ref, r.actor,
      r.result || jsonb_build_object('delete_after', ${due}::text,
        'scheduled_at', ${at.toISOString()}::text), now(), r.status
    FROM receipts r WHERE r.result ->> 'hidden_id' = ${hiddenId}
      AND r.operation = 'schedule_conversation_deletion'`);
};

test.each(["booked now", "booked then"] as const)(
  "a deletion %s, called off and booked again by the release before, is called off to hidden",
  async (first) => {
    const dm = await hidingDm(db, world);
    const booked = await deletedBy(db, world, world.admin, dm.sessionId);
    if (first === "booked then") await bookedThen(booked);
    await calledOffThen(booked);
    await bookedAgainThen(booked);
    expect(await store.find(act(world.admin, booked))).toMatchObject({
      returnsWhenCalledOff: false,
    });
    expect(await off(world.admin, booked)).toBe("done");
    expect(await hidden(dm.sessionId)).toEqual([true]);
  },
);

test("a session a deletion took along stays hidden once the release before called that off", async () => {
  const dm = await hidingDm(db, world);
  const hiddenId = await hiddenBy(db, world, world.member, dm.sessionId);
  const apart = await copyOf(db, world, dm.sessionId, world.member);
  expect(await deletedBy(db, world, world.admin, dm.sessionId)).toBe(hiddenId);
  await calledOffThen(hiddenId);
  expect(await hidden(dm.sessionId, apart)).toEqual([true, true]);
  await bookedAgainThen(hiddenId);
  expect(await off(world.admin, hiddenId)).toBe("done");
  expect(await hidden(dm.sessionId, apart)).toEqual([true, true]);
});

test.each(["hidden before", "no receipt"] as const)(
  "a deletion booked before stays hidden once called off where it was hidden, or nothing says: %s",
  async (how) => {
    const dm = await hidingDm(db, world);
    const apart = await copyOf(db, world, dm.sessionId, world.admin);
    if (how === "hidden before") {
      await hiddenBy(db, world, world.member, dm.sessionId);
    }
    const booked = await deletedBy(db, world, world.admin, dm.sessionId);
    await bookedThen(booked);
    if (how === "hidden before") {
      // One of another conversation says nothing of this one.
      await db.execute(sql`
        INSERT INTO receipts (id, owner_id, operation, target_ref, actor,
          result, created_at)
        SELECT gen_random_uuid(), r.owner_id, r.operation, r.target_ref,
          r.actor, r.result || jsonb_build_object(
            'hidden_id', gen_random_uuid(), 'scheduled_at', hc.hidden_at),
          hc.hidden_at
        FROM receipts r, hidden_conversations hc
        WHERE hc.id = ${booked}::uuid AND r.owner_id = ${world.workspaceId}
          AND r.operation = 'schedule_conversation_deletion'`);
    }
    if (how === "no receipt") {
      await db.execute(sql`
        UPDATE receipts SET result = result - 'scheduled_at'
        WHERE owner_id = ${world.workspaceId}
          AND operation = 'schedule_conversation_deletion'`);
    }
    const mine = () => store.find(act(world.member, booked));
    expect(await mine()).toMatchObject({ returnsWhenCalledOff: false });
    expect(await off(world.admin, booked)).toBe("done");
    expect(await hidden(dm.sessionId, apart)).toEqual([true, true]);
    // Each is in the list of whoever may bring it back.
    expect(await mine()).toMatchObject({
      state: "hidden",
      rights: { hide: null },
    });
    const { items } = await store.list({
      ...actIn(world, world.admin),
      cursor: undefined,
      limit: 10,
    });
    expect(items).toMatchObject([{ nameId: apart, rights: { hide: null } }]);
  },
);

test("a request to hide that was still waiting hides nothing, and its conversation can be hidden", async () => {
  const dm = await hidingDm(db, world);
  await db.execute(sql`
    INSERT INTO conversation_hide_requests (id, workspace_id, session_id,
      topic_id, state, requested_by_user_id, requested_at)
    VALUES (${randomUUID()}::uuid, ${world.workspaceId}::uuid,
      ${dm.sessionId}::uuid, ${dm.topicId}::uuid, 'waiting',
      ${idOf(world.member)}::uuid, now())`);
  expect(await hidden(dm.sessionId)).toEqual([false]);
  await hiddenBy(db, world, world.member, dm.sessionId);
  expect(await hidden(dm.sessionId)).toEqual([true]);
});
