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
import type { ConversationTurnId } from "@werft-ai/contracts";
import {
  type Caller,
  dataBlock,
  type FollowUpRecord,
  HELD_REPLY_REFERENCE_LINE,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader, forgetRestartedNotes } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresToldFollowUps } from "../surface/follow-up-notices.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import {
  FOLLOW_UP_CHANNEL,
  type FollowUpWorld,
  followUpDueSince,
  followUpSession,
  followUpThread,
  followUpTurn,
} from "../testing/follow-ups.ts";
import type { Running } from "../testing/session-at-work.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  AT_HOLD,
  HELD,
  REMINDER_NOTE as NOTE,
  RESTS,
  stoppedThreadOwner,
  stoppedThreads,
  STOPPED_THREAD_TS as THREAD_TS,
} from "../testing/stopped-threads.ts";

/**
 * While the work of a thread is stopped or a call of it was refused, what the
 * agent set there to look at again waits for the person's next words.
 */

const MINUTE = 60_000;
const TOLD = "A reminder you set yourself in this thread";

let client: PGlite;
let db: Database;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  ({ owner, gateway } = await stoppedThreadOwner(db));
});

const { work, rests, inThread, decides, sets, wake, listed, stateOf } =
  stoppedThreads(() => ({ db, gateway, owner }));

/** Wakes the follow-up's own turn, which it answers. */
async function wokenBy(followUp: Pick<FollowUpRecord, "id">) {
  const woke = await wake(followUp);
  if (woke.outcome !== "issued") throw new Error(woke.outcome);
  return woke.turnId;
}

const turnState = async (turnId: ConversationTurnId) =>
  rowsOf<{ state: string }>(
    await db.execute(
      sql`SELECT state FROM conversation_turns WHERE id = ${turnId}::uuid`,
    ),
  )[0]?.state;

const postsWaiting = async () =>
  rowsOf(await db.execute(sql`SELECT 1 FROM slack_outbox`)).length;

/** The person's next words, as the agent has them. */
async function says(worker: Running, message = "go on") {
  await sendInput(db, owner, worker.sessionId, message);
  await work.ends(worker);
  return work.takesTurn(worker);
}

describe.each([...RESTS])("work a person %s", (how) => {
  test("a follow-up whose time comes wakes no turn, says nothing, and goes with the next words, once", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests(worker, how);
    const before = await postsWaiting();

    expect(await wake(followUp)).toEqual(HELD);
    expect(await postsWaiting()).toBe(before);
    expect(await stateOf(followUp)).toEqual(AT_HOLD);
    // Its time is past, and the next pass finds nothing of it to wake.
    expect(await wake(followUp)).toEqual({ outcome: "gone" });

    const turn = await says(worker);
    const { createdAt, dueAt } = await listed(followUp);
    expect(turn.message).toContain("go on");
    expect(turn.message).toContain(TOLD);
    expect(turn.message).toContain(NOTE);
    expect(turn.message).toContain(new Date(createdAt).toISOString());
    expect(turn.message).toContain(new Date(dueAt).toISOString());
    expect(await stateOf(followUp)).toEqual({
      state: "woken",
      endReason: null,
      workStopped: false,
    });

    const next = await says(turn, "and then");
    expect(next.message).toContain("and then");
    expect(next.message).not.toContain(TOLD);
  });

  test("one not due yet keeps its time where the person writes before it", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world, { agoMs: -60 * MINUTE });
    await rests(worker, how);
    expect(await stateOf(followUp)).toEqual({
      state: "pending",
      endReason: null,
      workStopped: true,
    });

    const turn = await says(worker);
    expect(turn.message).not.toContain(TOLD);
    expect(await stateOf(followUp)).toMatchObject({
      state: "pending",
      workStopped: false,
    });
    await followUpDueSince(db, followUp.id, MINUTE);
    expect((await wake(followUp)).outcome).toBe("issued");
  });

  test("the follow-up of a thread it is not the work of wakes as ever", async () => {
    const { worker, world } = await inThread();
    const alone = await sets(world, { threadTs: "1700000001.000100" });
    const threadTs = "1700000002.000100";
    await followUpSession(db, world, threadTs);
    const others = await sets(world, { threadTs });
    await rests(worker, how);
    for (const followUp of [alone, others]) {
      expect((await stateOf(followUp)).workStopped).toBe(false);
      expect((await wake(followUp)).outcome).toBe("issued");
    }
  });

  test("a turn it woke that is at work is ended, and it is held", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    const turnId = await wokenBy(followUp);
    await rests(worker, how);
    expect(await turnState(turnId)).toBe("no_decision");
    expect(await stateOf(followUp)).toEqual(AT_HOLD);
    expect((await says(worker)).message).toContain(NOTE);
  });

  test("a turn of the thread that no follow-up woke is left at work", async () => {
    const { worker, world } = await inThread();
    const topicId = await followUpThread(db, world, THREAD_TS);
    const turnId = await followUpTurn(db, world, topicId);
    for (const requester of ["agent", "slack_user"]) {
      await db.execute(sql`
        UPDATE conversation_turns SET requester_kind = ${requester}
        WHERE id = ${turnId}::uuid`);
      if (requester === "agent") await rests(worker, how);
      expect(await turnState(turnId)).toBe("running");
    }
  });

  test("what its turn decided and has not said is never said, and it is held", async () => {
    const { worker, world, installationId } = await inThread();
    const followUp = await sets(world);
    const turnId = await wokenBy(followUp);
    await decides(turnId, "reply");
    const post = await posts(world, installationId, turnId);
    expect(await createPostgresToldFollowUps(db).tryOf(followUp.id)).toBeNull();
    await rests(worker, how);
    expect(await statusOf(post)).toBe("failed");
    expect(await stateOf(followUp)).toEqual(AT_HOLD);
  });

  test("what its turn said already stands", async () => {
    const { worker, world, installationId } = await inThread();
    const followUp = await sets(world);
    const turnId = await wokenBy(followUp);
    await decides(turnId, "reply");
    const post = await posts(world, installationId, turnId);
    await db.execute(
      sql`UPDATE slack_outbox SET status = 'sent' WHERE id = ${post}::uuid`,
    );
    await rests(worker, how);
    expect(await statusOf(post)).toBe("sent");
    expect((await listed(followUp)).state).toBe("pending");
  });

  test("one held is turned off as ever, and is told no more", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests(worker, how);
    expect(await wake(followUp)).toEqual(HELD);
    const off = await createPostgresToldFollowUps(db).cancelAtomic({
      workspaceId: owner.ownerId,
      target: { id: followUp.id },
      by: { kind: "person", userId: owner.actor?.userId as never },
    });
    expect(off?.followUp.state).toBe("cancelled");
    expect((await says(worker)).message).not.toContain(TOLD);
  });

  test("one told in vain goes with the turn after, and its note stays until a turn has had it", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    const keptNote = async () => {
      await forgetRestartedNotes(db);
      return (await listed(followUp)).note;
    };
    await rests(worker, how);
    expect(await wake(followUp)).toEqual(HELD);
    const lost = await says(worker);
    expect(lost.message).toContain(NOTE);
    expect(await keptNote()).toBe(NOTE);

    await sendInput(db, owner, worker.sessionId, "once more");
    await work.ends(lost, "interrupted_before_input");
    const had = await work.takesTurn(worker);
    expect(had.message).toContain(NOTE);
    await work.ends(had);
    expect(await keptNote()).toBeNull();
  });
});

/** A post of the turn's answer, still to go. */
async function posts(
  world: FollowUpWorld,
  installationId: string,
  turnId: ConversationTurnId,
): Promise<string> {
  const [app] = rowsOf<{ id: string }>(
    await db.execute(
      sql`SELECT id FROM slack_apps WHERE agent_id = ${world.agentId}::uuid`,
    ),
  );
  if (app === undefined) throw new Error("no app");
  const dedupeKey = `reply:${turnId}`;
  await createPostgresSlackOutboxStore(db).enqueue({
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    appId: app.id,
    installationId,
    kind: "conversation_reply",
    channelId: FOLLOW_UP_CHANNEL,
    threadTs: THREAD_TS,
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    body: { text: "still open" },
    dedupeKey,
    conversationTurnId: turnId,
  });
  const [row] = rowsOf<{ id: string }>(
    await db.execute(
      sql`SELECT id FROM slack_outbox WHERE dedupe_key = ${dedupeKey}`,
    ),
  );
  if (row === undefined) throw new Error("no post");
  return row.id;
}

const statusOf = async (post: string) =>
  rowsOf<{ status: string }>(
    await db.execute(
      sql`SELECT status FROM slack_outbox WHERE id = ${post}::uuid`,
    ),
  )[0]?.status;

test("the replies held while the work was stopped go to the agent, and whoever reads the turn sees what its person wrote", async () => {
  const { worker } = await inThread();
  await rests(worker, "stopped in Slack");
  const held = `${HELD_REPLY_REFERENCE_LINE}\n${dataBlock("[message] <@U1>: lunch?")}`;
  const turn = await says(worker, `go on\n\n${held}`);
  expect(turn.message).toContain(held);
  const page = await createPostgresSessionReader(db).listTurns(
    owner.ownerId,
    worker.sessionId,
    { limit: 10 },
  );
  expect(page?.items.map(({ message }) => message)).toContain("go on");
});

test("a turn alone stopped holds what was set for its own message, and nothing else of the thread", async () => {
  const { worker, world } = await inThread();
  const ts = "1700000000.000300";
  await db
    .update(schema.turns)
    .set({ slackMessage: { ts } as never })
    .where(eq(schema.turns.sessionId, worker.sessionId));
  await db.insert(schema.sessionStops).values({
    sessionId: worker.sessionId,
    idempotencyKey: randomUUID(),
    kind: "stop",
    cancelled: 0,
    runningTurnId: worker.turnId,
    ownInputOf: randomUUID(),
  });
  const others = await sets(world, { sourceTs: "1700000000.000400" });
  expect((await stateOf(others)).workStopped).toBe(false);
  expect((await wake(others, { dryRun: true })).outcome).toBe("would_wake");

  // Set in its place, as one is open in a thread.
  const its = await sets(world, { sourceTs: ts });
  expect(await wake(its)).toEqual(HELD);
  expect((await says(worker)).message).toContain(NOTE);
});
