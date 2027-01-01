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
