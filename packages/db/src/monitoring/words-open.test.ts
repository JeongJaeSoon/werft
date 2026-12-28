import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import {
  actIn,
  besideAgent,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { wordsOpenIn } from "./words-open.ts";

// Which sessions are open is in access-control's session-door.test.ts.

let client: PGlite;
let db: Database;
let world: HidingWorld;
let tick = 0;

const thread = () => {
  tick += 1;
  return `17300000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  world = await hidingWorld(db);
});

/** Whether the words of each turn may leave Werft. */
async function open(...turnIds: string[]) {
  const ids = await wordsOpenIn(
    db,
    turnIds.map((id) => ({ kind: "turn", id })),
  );
  return turnIds.map((id) => ids.has(id));
}

async function hide(id: string) {
  const done = await createPostgresConversationHiding(db, "disabled").hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id },
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  return done.hiddenId;
}

describe("[보안] the words of a conversation's turn may leave Werft", () => {
  test("in a public channel, and not in a DM, a private channel or one not known", async () => {
    const { turnId } = await hidingThread(db, world, thread());
    const dm = await hidingDm(db, world);
    const closed = await hidingWorld(db, "private_channel");
    const inPrivate = await hidingThread(db, closed, thread());
    expect(
      await open(turnId, dm.turnId, inPrivate.turnId, randomUUID(), "t1"),
    ).toEqual([true, false, false, false, false]);
    for (const change of [
      sql`UPDATE surface_bindings SET surface_kind = 'private_channel'
        WHERE id = ${world.bindingId}::uuid`,
      sql`DELETE FROM surface_bindings WHERE id = ${world.bindingId}::uuid`,
    ]) {
      await db.execute(change);
      expect(await open(turnId)).toEqual([false]);
    }
  });

  test("not once its thread is hidden, by whichever agent it was, to the end of its deletion", async () => {
    const ts = thread();
    const mine = await hidingThread(db, world, ts);
    const theirs = await hidingThread(db, await besideAgent(db, world), ts);
    const another = await hidingThread(db, world, thread());
    const now = () => open(mine.turnId, theirs.turnId, another.turnId);
    expect(await now()).toEqual([true, true, true]);
    const hiddenId = await hide(mine.sessionId);
    expect(await now()).toEqual([false, false, true]);
    const states: SQL[] = [
      sql`state = 'delete_scheduled', delete_reason = 'personal_data',
        delete_after = now() + interval '7 days'`,
      sql`state = 'deleting'`,
      sql`state = 'deleted', deleted_at = now()`,
    ];
    for (const state of states) {
      await db.execute(sql`UPDATE hidden_conversations SET ${state}
        WHERE id = ${hiddenId}::uuid`);
      expect(await now()).toEqual([false, false, true]);
    }
  });

  test("not in a code channel the hidden work was moved to", async () => {
    await allowCodeChannels(db, world);
    const work = await begunWork(db, world, thread());
    await moveWork(db, world, work, "C0CODE1");
    const inCode = await hidingThread(
      db,
      await besideAgent(db, world),
      thread(),
      world.member,
      "C0CODE1",
    );
    await db.execute(sql`
      UPDATE surface_bindings SET surface_kind = 'public_channel'
      WHERE external_surface_id = 'C0CODE1'
        AND workspace_id = ${world.workspaceId}::uuid`);
    const another = await hidingThread(db, world, thread());
    const now = () => open(work.turnId, inCode.turnId, another.turnId);
    expect(await now()).toEqual([true, true, true]);
    await hide(work.sessionId);
    expect(await now()).toEqual([false, false, true]);
  });
});
