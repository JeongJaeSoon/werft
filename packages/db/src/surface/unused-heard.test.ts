// A session long unused is deleted only while somebody hears of it: its thread
// is told, or an active person has it in their list and calls it off.
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionCleanup,
  createPostgresSessionPurge,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  actIn,
  HIDING_CHANNEL,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { unusedHeard } from "./unused-heard.ts";

const DAY = 86_400_000;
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
const left = (world: HidingWorld, who: Caller) =>
  db.execute(sql`UPDATE memberships SET disabled_at = now()
    WHERE workspace_id = ${world.workspaceId}::uuid
      AND user_id = ${idOf(who)}::uuid`);
/** Its thread in the world's channel, as a mention that opened it leaves it. */
const linked = (world: HidingWorld, sessionId: string) =>
  db.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id,
      installation_id, surface_binding_id, surface_ref, channel_id, thread_id,
      opened_by_ts, agent_id, release_id)
    SELECT gen_random_uuid(), ${world.workspaceId}::uuid, s.owner_id, s.id,
      ${world.installationId}::uuid, ${world.bindingId}::uuid,
      ${`${HIDING_CHANNEL}:100.1`}, ${HIDING_CHANNEL}, '100.1', '100.1',
      ${world.agentId}::uuid, ${world.releaseId}
    FROM sessions s WHERE s.id = ${sessionId}::uuid`);
const unlinked = (sessionId: string) =>
  db.execute(sql`UPDATE session_links SET revoked_at = now()
    WHERE session_id = ${sessionId}::uuid`);
const ended = async (sessionId: string, daysAgo: number) => {
  const at = sql`now() - make_interval(days => ${daysAgo}::int)`;
  await db.execute(sql`UPDATE turns SET status = 'completed', created_at = ${at},
    started_at = ${at}, ended_at = ${at} WHERE session_id = ${sessionId}::uuid`);
  await db.execute(sql`UPDATE sessions SET admission_state = 'closed',
    status = 'stopped', created_at = ${at}, last_turn_at = ${at}
    WHERE id = ${sessionId}::uuid`);
};
const stateOf = async (sessionId: string) =>
  rowsOf<{ state: string }>(
    await db.execute(sql`SELECT state FROM session_cleanups
      WHERE session_id = ${sessionId}::uuid`),
  )[0]?.state;

const people = async (world: HidingWorld) => {
  const sessionId = await openedSession(db, world, world.member, null);
  await shareWith(db, sessionId, { people: [world.member] });
  return sessionId;
};

test("who hears of it: its thread, the owners who see it, or the person whose talk it is", async () => {
  const world = await hidingWorld(db);
  const closed = await hidingWorld(db, "private_channel");
  const ofThread = (at: HidingWorld, ts: string) =>
    hidingThread(db, at, ts).then(({ sessionId }) => sessionId);
  const at = {
    public: await ofThread(world, "1710000001.000100"),
    dm: (await hidingDm(db, world)).sessionId,
    shared: await people(world),
    private: await ofThread(closed, "1710000002.000100"),
    told: await ofThread(closed, "1710000003.000100"),
  };
  await linked(closed, at.told);
  const heard = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(at).map(
          async ([name, id]) => [name, await unusedHeard(db, id)] as const,
        ),
      ),
    );
  const all = { public: true, dm: true, shared: false, private: false };
  expect(await heard()).toEqual({ ...all, told: true });
  // The thread is closed to Werft, and the person has left.
  await unlinked(at.told);
  await left(world, world.member);
  expect(await heard()).toEqual({ ...all, dm: false, told: false });
});

test("one nobody hears of is not booked, stays as it was, and is not among those a period would delete", async () => {
  const world = await hidingWorld(db);
  const { sessionId: heard } = await hidingDm(db, world);
  const unheard = await people(world);
  for (const id of [heard, unheard]) await ended(id, 60);
  const cleanup = createPostgresSessionCleanup(db);
  const asked = { workspaceId: world.workspaceId, periodDays: 30, atMost: 10 };
  expect(await cleanup.unused(asked)).toMatchObject({ due: 1, more: false });
  const run = await cleanup.apply(30, onFailure);
  expect(run).toMatchObject({ booked: 1, held: 1 });
  expect([await stateOf(heard), await stateOf(unheard)]).toEqual([
    "deleted",
    undefined,
  ]);
  // Given a thread, it is told there and booked.
  await linked(world, unheard);
  expect(await cleanup.unused(asked)).toMatchObject({ due: 1 });
});

test.each([
  ["a day before its days are over", 20 / 24],
  ["once its days are over", -1],
])(
  "one nobody hears of any more is let go of %s, and one still heard of is not",
  async (_, days) => {
    const world = await hidingWorld(db);
    const gone = (await hidingDm(db, world)).sessionId;
    const kept = (await hidingThread(db, world, "1710000001.000100")).sessionId;
    for (const sessionId of [gone, kept]) {
      await ended(sessionId, 60);
      await seedSessionCleanup(db, {
        sessionId,
        workspaceId: world.workspaceId,
        state: "deleted",
        purgeAfter: new Date(Date.now() + days * DAY),
      });
    }
    await left(world, world.member);
    // The purge takes none of it, whichever of the two comes first.
    const purge = createPostgresSessionPurge(db, "disabled");
    const due = days < 0;
    expect(await purge.claim(onFailure)).toEqual({
      claimed: due ? [{ sessionId: kept, takenOver: false }] : [],
      waiting: due ? 1 : 0,
    });
    const run = await createPostgresSessionCleanup(db).closeDue(onFailure);
    expect(run).toMatchObject({ released: 1 });
    expect([await stateOf(gone), await stateOf(kept)]).toEqual([
      "restored",
      due ? "purging" : "deleted",
    ]);
    expect(
      rowsOf(
        await db.execute(sql`SELECT only_session_id::text AS id
          FROM hidden_conversations WHERE only_session_id IS NOT NULL`),
      ),
    ).toEqual([{ id: kept }]);
    const receipts = rowsOf<{ reason: string }>(
      await db.execute(sql`SELECT result ->> 'reason' AS reason FROM receipts
        WHERE operation = 'defer_inactive_session'`),
    );
    expect(receipts).toEqual([{ reason: "nobody_hears" }]);
  },
);

test("one its days are long before over is not looked at yet", async () => {
  const world = await hidingWorld(db);
  const { sessionId } = await hidingDm(db, world);
  await ended(sessionId, 60);
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "deleted",
    purgeAfter: new Date(Date.now() + 3 * DAY),
  });
  await left(world, world.member);
  const run = await createPostgresSessionCleanup(db).closeDue(onFailure);
  expect(run).toMatchObject({ released: 0 });
  expect(await stateOf(sessionId)).toBe("deleted");
});

test("one hidden once its days are over is deleted, though nobody hears of it any more", async () => {
  const world = await hidingWorld(db);
  const { sessionId, topicId } = await hidingDm(db, world);
  await ended(sessionId, 60);
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "deleted",
    purgeAfter: new Date(Date.now() - DAY),
  });
  await hiddenBy(db, world, world.member, topicId);
  await left(world, world.member);
  expect(await unusedHeard(db, sessionId)).toBe(false);
  const run = await createPostgresSessionCleanup(db).closeDue(onFailure);
  expect(run).toMatchObject({ released: 0 });
  const purge = createPostgresSessionPurge(db, "disabled");
  expect((await purge.claim(onFailure)).claimed).toEqual([
    { sessionId, takenOver: false },
  ]);
});

test("what a person deletes is deleted, though nobody hears of it", async () => {
  const world = await hidingWorld(db);
  const { sessionId, topicId } = await hidingDm(db, world);
  await left(world, world.member);
  const booked = await createPostgresConversationHiding(
    db,
    "disabled",
  ).scheduleDeletion({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id: topicId },
    reason: null,
    reasonWritten: true,
  });
  expect(booked).toMatchObject({ outcome: "hidden" });
  expect(await unusedHeard(db, sessionId)).toBe(false);
  await ended(sessionId, 8);
  await db.execute(sql`UPDATE hidden_conversations
    SET delete_after = now() - interval '1 minute'`);
  await createPostgresConversationDeletion(db, "disabled").run(onFailure);
  const { claimed } = await createPostgresSessionPurge(db, "disabled").claim(
    onFailure,
  );
  expect(claimed.map((one) => one.sessionId)).toEqual([sessionId]);
});
