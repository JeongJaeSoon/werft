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
import {
  type ConversationTurnId,
  conversationCallKeySchema,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  dataBlock,
  type FollowUpRecord,
  type FollowUpWakeInput,
  HELD_REPLY_REFERENCE_LINE,
  hashConversationCallToken,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
  forgetRestartedNotes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresToldFollowUps } from "../surface/follow-up-notices.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpLink,
  followUpPlace,
  followUpSession,
  followUpThread,
  followUpTurn,
} from "../testing/follow-ups.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { newWorkspaceAdmin } from "../testing/people.ts";
import { type Running, sessionAtWork } from "../testing/session-at-work.ts";
import { sendInput } from "../testing/sessions.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";

/**
 * While the work of a thread is stopped or a call of it was refused, what the
 * agent set there to look at again waits for the person's next words.
 */

const THREAD_TS = "1700000000.000100";
const MINUTE = 60_000;
const NOTE = "check whether the pull request merged";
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
  // One install and one channel, whichever workspace has them.
  await db.execute(
    sql`UPDATE slack_installations SET app_id = app_id || id, team_id = id::text`,
  );
  await db.execute(sql`UPDATE slack_apps SET app_id = app_id || id`);
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

const work = sessionAtWork(() => ({ db, gateway, owner }));

const interrupts = async (worker: Running, idempotencyKey: string) => {
  const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: owner,
    sessionId: worker.sessionId,
    idempotencyKey,
    payloadHash: idempotencyKey,
    targetTurnId: worker.turnId,
  });
  expect(outcome).toBe("accepted");
};

/** The ways a person has the work rest. */
const rests = {
  "stopped on the web": (worker: Running) => interrupts(worker, randomUUID()),
  "stopped in Slack": async (worker: Running) => {
    const idempotencyKey = randomUUID();
    const { outcome } = await createPostgresSessionStops(db).cancelQueued({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey,
    });
    expect(outcome).toBe("cancelled");
    await interrupts(worker, idempotencyKey);
  },
  "refused a call of": async (worker: Running) => {
    await work.denies(worker, await work.asks(worker));
  },
};
const RESTS = Object.keys(rests) as (keyof typeof rests)[];

/** A session at work in a thread of the agent's channel. */
async function inThread() {
  const worker = await work.running();
  const [found] = (
    await client.query<{ id: string }>(
      `SELECT r.agent_id AS id FROM sessions s
       JOIN agent_releases r ON r.id = s.agent_release_id WHERE s.id = $1`,
      [worker.sessionId],
    )
  ).rows;
  if (found === undefined) throw new Error("no agent");
  const { id: conversationId } = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "channel",
    workspaceId: owner.ownerId,
    agentId: found.id,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
  });
  const world: FollowUpWorld = {
    workspaceId: owner.ownerId,
    agentId: found.id,
    conversationId,
  };
  const { installationId } = await followUpPlace(db, world, {
    unpublished: true,
  });
  await followUpLink(db, world, THREAD_TS, worker.sessionId);
  return { worker, world, installationId };
}

/** A follow-up of the thread, due `agoMs` ago. */
async function sets(
  world: FollowUpWorld,
  {
    threadTs = THREAD_TS,
    agoMs = MINUTE,
    ...input
  }: { threadTs?: string; agoMs?: number; sourceTs?: string } = {},
): Promise<FollowUpRecord> {
  const topicId = await followUpThread(db, world, threadTs);
  const turnId = await followUpTurn(db, world, topicId);
  const armed = await followUpArm(
    db,
    followUpArmInput(world, turnId, { note: NOTE, ...input }),
  );
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  await decides(turnId, "no_reply");
  await followUpDueSince(db, armed.followUp.id, agoMs);
  return armed.followUp;
}

const decides = (turnId: ConversationTurnId, decision: "no_reply" | "reply") =>
  endedConversationTurn(db, {
    turnId,
    end: {
      state: "decided",
      decision,
      reason: null,
      answer: decision === "reply" ? "still open" : null,
    },
  });

const wake = (
  followUp: Pick<FollowUpRecord, "id">,
  overrides: Partial<FollowUpWakeInput> = {},
) => {
  const turnId = randomUUID() as ConversationTurnId;
  return createPostgresToldFollowUps(db).wakeAtomic({
    id: followUp.id,
    workspaceId: owner.ownerId,
    attempt: 1,
    block: null,
    asker: null,
    sharing: "internal",
    late: false,
    dryRun: false,
    turn: {
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    },
    claimMs: MINUTE,
    ...overrides,
  });
};

/** Wakes the follow-up's own turn, which it answers. */
async function wokenBy(followUp: Pick<FollowUpRecord, "id">) {
  const woke = await wake(followUp);
  if (woke.outcome !== "issued") throw new Error(woke.outcome);
  return woke.turnId;
}

const HELD = { outcome: "held", reason: "work_stopped", line: null } as const;

const listed = async (followUp: Pick<FollowUpRecord, "id">) => {
  const found = await createPostgresToldFollowUps(db).find(
    owner.ownerId,
    followUp.id,
  );
  if (found === null) throw new Error("not listed");
  return found;
};
const stateOf = async (followUp: Pick<FollowUpRecord, "id">) => {
  const { state, endReason, workStopped } = await listed(followUp);
  return { state, endReason, workStopped };
};
const AT_HOLD = {
  state: "held",
  endReason: "work_stopped",
  workStopped: true,
} as const;

const postsWaiting = async () =>
  rowsOf(await db.execute(sql`SELECT 1 FROM slack_outbox`)).length;

/** The person's next words, as the agent has them. */
async function says(worker: Running, message = "go on") {
  await sendInput(db, owner, worker.sessionId, message);
  await work.ends(worker);
  return work.takesTurn(worker);
}

describe.each(RESTS)("work a person %s", (how) => {
  test("a follow-up whose time comes wakes no turn, says nothing, and goes with the next words, once", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests[how](worker);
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
    await rests[how](worker);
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
    await rests[how](worker);
    for (const followUp of [alone, others]) {
      expect((await stateOf(followUp)).workStopped).toBe(false);
      expect((await wake(followUp)).outcome).toBe("issued");
    }
  });

  test("a turn it woke that is at work is ended, and it is held", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    const turnId = await wokenBy(followUp);
    await rests[how](worker);
    const [turn] = rowsOf<{ state: string }>(
      await db.execute(
        sql`SELECT state FROM conversation_turns WHERE id = ${turnId}::uuid`,
      ),
    );
    expect(turn?.state).toBe("no_decision");
    expect(await stateOf(followUp)).toEqual(AT_HOLD);
    expect((await says(worker)).message).toContain(NOTE);
  });

  test("what its turn decided and has not said is never said, and it is held", async () => {
    const { worker, world, installationId } = await inThread();
    const followUp = await sets(world);
    const turnId = await wokenBy(followUp);
    await decides(turnId, "reply");
    const post = await posts(world, installationId, turnId);
    expect(await createPostgresToldFollowUps(db).tryOf(followUp.id)).toBeNull();
    await rests[how](worker);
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
    await rests[how](worker);
    expect(await statusOf(post)).toBe("sent");
    expect((await listed(followUp)).state).toBe("pending");
  });

  test("one held is turned off as ever, and is told no more", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests[how](worker);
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
    await rests[how](worker);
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
  await rests["stopped in Slack"](worker);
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
