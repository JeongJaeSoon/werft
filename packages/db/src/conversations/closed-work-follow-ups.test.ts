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
  type AuthorizationDecision,
  type ConversationId,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import { listFollowUpsResponseSchema } from "@werft-ai/contracts/follow-ups-api";
import {
  type AuthorizationPolicy,
  type Caller,
  createConversationFollowUpService,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionShareStore,
  createPostgresSessionStops,
  forgetRestartedNotes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresTaskCloses } from "../sessions/task-close.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresToldFollowUps } from "../surface/follow-up-notices.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpLink,
  followUpThread,
  followUpTurn,
} from "../testing/follow-ups.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import type { Running } from "../testing/session-at-work.ts";
import { queuedSession, sendInput } from "../testing/sessions.ts";
import {
  AT_HOLD,
  HELD,
  REMINDER_NOTE as NOTE,
  RESTS,
  STOPPED_THREAD_TS,
  stoppedThreadOwner,
  stoppedThreads,
} from "../testing/stopped-threads.ts";
import { dropFollowUpsOfSource } from "./follow-up-wake.ts";

/**
 * What the agent set to look at again waits for a person's words only while
 * the stopped work can have them: as it closes what its stop held ends, and a
 * session that left the thread or was hidden holds nothing there.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TOLD = "A reminder you set yourself in this thread";
const ENDED = {
  state: "dropped",
  endReason: "work_closed",
  workStopped: false,
} as const;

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

const { work, rests, hides, inThread, sets, wake, listed, stateOf } =
  stoppedThreads(() => ({ db, gateway, owner }));

const rowOf = async (sessionId: string) => {
  const [row] = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  if (row === undefined) throw new Error("no session");
  return row;
};

const acts = async (sessionId: string) => ({
  principal: owner,
  sessionId,
  idempotencyKey: randomUUID(),
  payloadHash: randomUUID(),
  expectedRevision: (await rowOf(sessionId)).revision,
  reason: null,
  now: new Date(),
});

const personCloses = async (sessionId: string) => {
  const { outcome } = await createPostgresSessionControl(db).closeAtomic(
    await acts(sessionId),
  );
  expect(outcome).toBe("accepted");
};

const nowClosed = async (sessionId: string) =>
  expect((await rowOf(sessionId)).admissionState).toBe("closed");

/** The person closes it, and its idle worker drains. */
async function closes(worker: Running) {
  await work.ends(worker);
  await personCloses(worker.sessionId);
  await confirmExecutionGone(db, worker.executionId);
  await nowClosed(worker.sessionId);
}

/** The ways the stopped work of a thread closes. */
const CLOSES: [string, (worker: Running) => Promise<void>][] = [
  ["by a person, its worker draining", closes],
  [
    "by a person, with no worker",
    async (worker) => {
      await work.ends(worker);
      await confirmExecutionGone(db, worker.executionId);
      await personCloses(worker.sessionId);
    },
  ],
  [
    "by a person, its worker gone before its turn ended",
    async (worker) => {
      await personCloses(worker.sessionId);
      await confirmExecutionGone(db, worker.executionId);
    },
  ],
  [
    "by a person who ends it at once",
    async (worker) => {
      const { outcome } = await createPostgresSessionControl(
        db,
      ).terminateAtomic(await acts(worker.sessionId));
      expect(outcome).toBe("accepted");
      await confirmExecutionGone(db, worker.executionId);
    },
  ],
  [
    "by a person who decides so of what waits for recovery",
    async (worker) => {
      await work.ends(worker);
      await confirmExecutionGone(db, worker.executionId);
      await db
        .update(schema.sessions)
        .set({ admissionState: "recovery_required" })
        .where(eq(schema.sessions.id, worker.sessionId));
      const {
        reason: _,
        expectedRevision,
        ...by
      } = await acts(worker.sessionId);
      const { outcome } = await createPostgresSessionControl(
        db,
      ).decideRecoveryAtomic({
        ...by,
        decision: {
          decision: "close",
          expected_revision: expectedRevision,
          reason: "done",
        },
      });
      expect(outcome).toBe("accepted");
    },
  ],
  ["by its own rule, no one there", ruleCloses],
];

async function ruleCloses(worker: Running) {
  await work.ends(worker);
  await confirmExecutionGone(db, worker.executionId);
  await db.execute(sql`
        UPDATE sessions SET task_closing = ${JSON.stringify(TASK_CLOSING_DEFAULT)}::jsonb,
          created_at = now() - interval '400 days',
          last_turn_at = now() - interval '400 days',
          admission_state = 'recovery_required'
        WHERE id = ${worker.sessionId}::uuid`);
  await db.execute(sql`
        UPDATE turns SET created_at = created_at - interval '400 days',
          started_at = started_at - interval '400 days',
          ended_at = ended_at - interval '400 days'
        WHERE session_id = ${worker.sessionId}::uuid`);
  await createPostgresTaskCloses(
    db,
    slackSessionCloseParticipation,
  ).applyTimeRules(50);
}

describe.each(CLOSES)("stopped work closed %s", (_, close) => {
  test("ends what the stop held, due or not, and says what was to be looked at and when", async () => {
    for (const agoMs of [MINUTE, -HOUR]) {
      const { worker, world } = await inThread();
      const followUp = await sets(world, { agoMs });
      await rests(worker, "stopped in Slack");
      if (agoMs > 0) expect(await wake(followUp)).toEqual(HELD);
      // No rule closes work that is still to be looked at.
      else if (close === ruleCloses) continue;
      const { dueAt } = await listed(followUp);

      await close(worker);
      await nowClosed(worker.sessionId);
      expect(await stateOf(followUp)).toEqual(ENDED);
      expect(await listed(followUp)).toMatchObject({ note: NOTE, dueAt });
      expect(
        rowsOf(
          await db.execute(
            sql`SELECT 1 FROM slack_outbox WHERE conversation_turn_id IS NOT NULL`,
          ),
        ),
      ).toEqual([]);

      await followUpDueSince(db, followUp.id, MINUTE);
      expect(await wake(followUp)).toEqual({ outcome: "gone" });
      await forgetRestartedNotes(db);
      expect((await listed(followUp)).note).toBe(NOTE);
      ({ owner, gateway } = await stoppedThreadOwner(db));
    }
  });
});

describe.each([...RESTS])("work a person %s, then closed", (how) => {
  test("one asked for since the stop waits for no words, whether the work has closed yet or not", async () => {
    const { worker, world } = await inThread();
    await rests(worker, how);
    const followUp = await sets(world);
    expect((await stateOf(followUp)).workStopped).toBe(false);
    await closes(worker);
    expect(await stateOf(followUp)).toEqual({
      state: "pending",
      endReason: null,
      workStopped: false,
    });
    expect((await wake(followUp)).outcome).toBe("issued");
  });

  test("one asked for after it closed wakes at its time, whoever set the one before", async () => {
    const { worker, world } = await inThread();
    const before = await sets(world, { agoMs: -HOUR });
    await rests(worker, how);
    await closes(worker);
    expect(await stateOf(before)).toEqual(ENDED);
    const topicId = await followUpThread(db, world, STOPPED_THREAD_TS);
    const armed = await followUpArm(
      db,
      followUpArmInput(world, await followUpTurn(db, world, topicId), {
        askedBy: { kind: "slack_user", id: "U0OTHER" },
      }),
    );
    expect(armed.outcome).toBe("armed");
    const own = await sets(await anotherThread(world), { threadTs: LATER_TS });
    expect((await wake(own)).outcome).toBe("issued");
  });

  test("one of work that closed before is as any other", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests(worker, how);
    await work.ends(worker);
    // As a release before this one closed it.
    await db
      .update(schema.sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(schema.sessions.id, worker.sessionId));
    expect((await stateOf(followUp)).workStopped).toBe(false);
    expect((await wake(followUp)).outcome).toBe("issued");
  });

  test("what a turn was told in vain ends with it too", async () => {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests(worker, how);
    expect(await wake(followUp)).toEqual(HELD);
    await sendInput(db, owner, worker.sessionId, "go on");
    await work.ends(worker);
    const told = await work.takesTurn(worker);
    expect(told.message).toContain(NOTE);
    await work.ends(told, "interrupted_before_input");
    await personCloses(worker.sessionId);
    await confirmExecutionGone(db, worker.executionId);
    await nowClosed(worker.sessionId);
    expect(await stateOf(followUp)).toEqual(ENDED);
    expect((await listed(followUp)).note).toBe(NOTE);
  });

  test("the kept note goes with the post it rests on, and with the thread as it is hidden", async () => {
    for (const gone of ["deleted", "hidden"] as const) {
      const { worker, world } = await inThread();
      const followUp = await sets(world);
      await rests(worker, how);
      await closes(worker);
      expect((await listed(followUp)).note).toBe(NOTE);
      if (gone === "hidden") await hides(worker.sessionId);
      else {
        await dropFollowUpsOfSource(db, {
          workspaceId: world.workspaceId,
          teamId: FOLLOW_UP_TEAM,
          channelId: FOLLOW_UP_CHANNEL,
          ts: followUp.sourceTs,
        });
      }
      const [kept] = rowsOf<{ note: string | null }>(
        await db.execute(sql`
          SELECT note FROM conversation_follow_ups
          WHERE id = ${followUp.id}::uuid`),
      );
      expect(kept?.note).toBeNull();
      ({ owner, gateway } = await stoppedThreadOwner(db));
    }
  });
});

describe("the console's answer of a reminder that ended as its stopped work closed", () => {
  type World = Awaited<ReturnType<typeof inThread>>["world"];

  /** The agent's list as `caller` has it, who is in `presentIn`. */
  async function answered({ agentId }: World, presentIn: ConversationId[]) {
    const authorization: AuthorizationPolicy = {
      authorize: async () =>
        ({ outcome: "allow", reason_code: "ok" }) as AuthorizationDecision,
      conversationViewerOf: async ({ principal }, _, agentIds) => ({
        userId: principal?.id ?? "",
        agentIds,
        presentIn,
      }),
    };
    const { items } = listFollowUpsResponseSchema.parse(
      await createConversationFollowUpService({
        authorization,
        agents: { get: async () => ({}) as never },
        store: createPostgresToldFollowUps(db),
      }).list(owner, agentId, { limit: 50 }),
    );
    return items.map(({ id, end_reason, note }) => ({ id, end_reason, note }));
  }

  async function ended(prepare?: (id: string) => Promise<unknown>) {
    const at = await inThread();
    const followUp = await sets(at.world);
    await prepare?.(followUp.id);
    await rests(at.worker, "stopped in Slack");
    await closes(at.worker);
    const here = at.world.conversationId as ConversationId;
    // Only who is in the channel is asked for where it is private.
    await db.execute(sql`
      UPDATE surface_bindings SET surface_kind = 'private_channel'
      WHERE workspace_id = ${at.world.workspaceId}::uuid
        AND external_surface_id = ${FOLLOW_UP_CHANNEL}`);
    return { ...at, followUp, here };
  }

  test("has its note for who may view the conversation, and no line for who may not", async () => {
    const { world, followUp, here } = await ended();
    expect(await answered(world, [here])).toEqual([
      { id: followUp.id, end_reason: "work_closed", note: NOTE },
    ]);
    expect(await answered(world, [])).toEqual([]);
  });

  test("has no note once the post it rests on is deleted", async () => {
    const { world, followUp, here } = await ended();
    await dropFollowUpsOfSource(db, {
      workspaceId: world.workspaceId,
      teamId: FOLLOW_UP_TEAM,
      channelId: FOLLOW_UP_CHANNEL,
      ts: followUp.sourceTs,
    });
    expect(await answered(world, [here])).toEqual([
      { id: followUp.id, end_reason: "work_closed", note: null },
    ]);
  });

  test("has no line once the conversation is hidden", async () => {
    const { world, worker, here } = await ended();
    await hides(worker.sessionId, [here]);
    expect(await answered(world, [here])).toEqual([]);
  });

  test("has no note where the turn that set it read another channel", async () => {
    const { world, here } = await ended((id) =>
      db.execute(sql`
        INSERT INTO agent_work_reads (turn_id, work_id, channel_ids)
        SELECT armed_turn_id, gen_random_uuid(), ARRAY['C0ELSEWHERE']
        FROM conversation_follow_ups WHERE id = ${id}::uuid`),
    );
    expect(await answered(world, [here])).toMatchObject([{ note: null }]);
  });
});

const LATER_TS = "1700000009.000100";

/** Another thread of the channel, whose work is a session at rest nowhere. */
async function anotherThread(
  world: Awaited<ReturnType<typeof inThread>>["world"],
) {
  await followUpThread(db, world, LATER_TS);
  return world;
}

test("a reminder set for another's message stands as only a turn alone was stopped and the session closes", async () => {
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
  await closes(worker);
  expect((await stateOf(others)).state).toBe("pending");
  expect((await wake(others)).outcome).toBe("issued");
});

test("work never stopped ends none as it closes", async () => {
  const { worker, world } = await inThread();
  const followUp = await sets(world);
  await closes(worker);
  expect((await stateOf(followUp)).state).toBe("pending");
  expect((await wake(followUp)).outcome).toBe("issued");
});

test("a task stopped before its first turn closes with it: what was set before ends, what is asked for after wakes", async () => {
  const { world } = await inThread();
  const [release] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT active_release_id AS id FROM agents WHERE id = ${world.agentId}::uuid`),
  );
  if (release === undefined) throw new Error("no release");
  const sessionId = await queuedSession(db, {
    principal: owner,
    agentReleaseId: release.id,
  });
  await db.execute(sql`
    UPDATE sessions SET task_closing = ${JSON.stringify(TASK_CLOSING_DEFAULT)}::jsonb
    WHERE id = ${sessionId}::uuid`);
  await followUpThread(db, world, LATER_TS);
  await followUpLink(db, world, LATER_TS, sessionId);
  const before = await sets(world, { threadTs: LATER_TS, agoMs: -HOUR });
  const { outcome } = await createPostgresSessionStops(db).cancelQueued({
    principal: owner,
    sessionId,
    idempotencyKey: randomUUID(),
  });
  expect(outcome).toBe("cancelled");
  await nowClosed(sessionId);
  expect(await stateOf(before)).toEqual(ENDED);
  const after = await sets(world, { threadTs: LATER_TS });
  expect((await stateOf(after)).workStopped).toBe(false);
  expect((await wake(after)).outcome).toBe("issued");
});

describe("as a session closes, another's reminder stands", () => {
  const kept = async (followUp: { id: string }) => {
    const [row] = rowsOf(
      await db.execute(sql`
        SELECT * FROM conversation_follow_ups WHERE id = ${followUp.id}::uuid`),
    );
    return row;
  };

  /** A session at work in its thread, and the reminder its stop held. */
  async function heldThere() {
    const { worker, world } = await inThread();
    const followUp = await sets(world);
    await rests(worker, "stopped on the web");
    expect(await wake(followUp)).toEqual(HELD);
    return { worker, world, followUp };
  }

  async function ownCloses({
    worker,
    followUp,
  }: Awaited<ReturnType<typeof heldThere>>) {
    await closes(worker);
    expect(await stateOf(followUp)).toEqual(ENDED);
  }

  test("held in another workspace", async () => {
    const { followUp } = await heldThere();
    const before = await kept(followUp);
    expect(before).toMatchObject({ state: "held", note: NOTE });
    ({ owner, gateway } = await stoppedThreadOwner(db));
    await ownCloses(await heldThere());
    expect(await kept(followUp)).toEqual(before);
  });

  test("told in vain in another workspace", async () => {
    const { worker, followUp } = await heldThere();
    await sendInput(db, owner, worker.sessionId, "go on");
    await work.ends(worker);
    const told = await work.takesTurn(worker);
    expect(told.message).toContain(NOTE);
    await work.ends(told, "interrupted_before_input");
    const before = await kept(followUp);
    expect(before).toMatchObject({ state: "woken", note: NOTE });
    ({ owner, gateway } = await stoppedThreadOwner(db));
    await ownCloses(await heldThere());
    expect(await kept(followUp)).toEqual(before);
  });

  test("held in another thread of the channel", async () => {
    const own = await heldThere();
    const [release] = rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT active_release_id AS id FROM agents
        WHERE id = ${own.world.agentId}::uuid`),
    );
    if (release === undefined) throw new Error("no release");
    const sessionId = await queuedSession(db, {
      principal: owner,
      agentReleaseId: release.id,
    });
    await followUpThread(db, own.world, LATER_TS);
    await followUpLink(db, own.world, LATER_TS, sessionId);
    const followUp = await sets(own.world, { threadTs: LATER_TS });
    await createPostgresSessionStops(db).cancelQueued({
      principal: owner,
      sessionId,
      idempotencyKey: randomUUID(),
    });
    expect(await wake(followUp)).toEqual(HELD);
    const before = await kept(followUp);
    await ownCloses(own);
    expect(await kept(followUp)).toEqual(before);
  });
});

describe("a session that left its thread", () => {
  /** Its person keeps it to themselves, which takes it out of the channel. */
  const leaves = async (sessionId: string) => {
    const { outcome } = await createPostgresSessionShareStore(db).set({
      principal: owner,
      ownerId: owner.ownerId,
      workspaceId: owner.ownerId,
      sessionId,
      scope: "private",
      userIds: [],
      teamIds: [],
      updatedBy: owner.actor?.userId as string,
      receiptId: randomUUID(),
    });
    expect(outcome).toBe("changed");
  };

  async function inPrivateChannel() {
    const at = await inThread();
    await db.execute(sql`
      UPDATE surface_bindings SET surface_kind = 'private_channel'
      WHERE agent_id = ${at.world.agentId}::uuid`);
    await db.execute(sql`
      UPDATE session_links SET closed_at = NULL, closed_reason = NULL
      WHERE session_id = ${at.worker.sessionId}::uuid`);
    await db
      .update(schema.sessions)
      .set({ parentConversationId: at.world.conversationId as never })
      .where(eq(schema.sessions.id, at.worker.sessionId));
    return at;
  }

  const says = async (worker: Running) => {
    await sendInput(db, owner, worker.sessionId, "go on");
    await work.ends(worker);
    return work.takesTurn(worker);
  };

  test.each(["before", "after"])(
    "its person, out of the channel, is told nothing of what was set there %s it left",
    async (when) => {
      const { worker, world } = await inPrivateChannel();
      const early = when === "before" ? await sets(world) : null;
      await rests(worker, "stopped on the web");
      if (early !== null) {
        expect(await wake(early, { asker: "member" })).toEqual(HELD);
      }
      await leaves(worker.sessionId);
      // What `sets` arms is as if from an hour ago.
      if (early === null) {
        await db.execute(sql`
          UPDATE session_links SET revoked_at = now() - interval '5 hours'
          WHERE session_id = ${worker.sessionId}::uuid`);
      }
      const followUp = early ?? (await sets(world));
      const turn = await says(worker);
      expect(turn.message).toContain("go on");
      expect(turn.message).not.toContain(NOTE);
      expect(turn.message).not.toContain(TOLD);

      // It is the thread's own again, judged there.
      const due = await createPostgresToldFollowUps(db).due(50);
      expect(due.map((one) => one.followUp.id)).toContain(followUp.id);
      const woke = await wake(followUp, { asker: "member" });
      if (early === null) expect(woke.outcome).toBe("issued");
      else {
        expect(woke).toMatchObject({
          outcome: "dropped",
          reason: "thread_left",
        });
        expect((await listed(followUp)).note).toBeNull();
      }
    },
  );

  test("one held for it is neither ended nor told as it closes", async () => {
    const { worker, world } = await inPrivateChannel();
    await rests(worker, "stopped on the web");
    await leaves(worker.sessionId);
    const followUp = await sets(world);
    await closes(worker);
    expect(await stateOf(followUp)).toEqual({
      state: "pending",
      endReason: null,
      workStopped: false,
    });
  });

  test("a note goes only where those who read the session read its channel", async () => {
    for (const reads of [true, false]) {
      const { worker, world } = await inPrivateChannel();
      const followUp = await sets(world);
      if (!reads) {
        await db
          .update(schema.sessions)
          .set({ parentConversationId: null })
          .where(eq(schema.sessions.id, worker.sessionId));
      }
      await rests(worker, "stopped on the web");
      expect(await wake(followUp, { asker: "member" })).toEqual(HELD);
      const { message } = await says(worker);
      expect(message).toContain(TOLD);
      expect(message.includes(NOTE)).toBe(reads);
      ({ owner, gateway } = await stoppedThreadOwner(db));
    }
  });
});

test("a session the cleanup took away holds nothing of the thread's", async () => {
  const { worker, world } = await inThread();
  const followUp = await sets(world);
  await rests(worker, "stopped on the web");
  expect((await stateOf(followUp)).workStopped).toBe(true);
  await work.ends(worker);
  await db.execute(sql`
    INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
      last_used_at, notified_at, slack_notice, notice_settled_at,
      delete_after, deleted_at, purge_after)
    VALUES (${worker.sessionId}::uuid, 'deleted', ${randomUUID()}::uuid, 30,
      now(), now(), 'sent', now(), now(), now(), now() + interval '7 days')`);
  expect((await stateOf(followUp)).workStopped).toBe(false);
  expect((await wake(followUp)).outcome).not.toBe("held");
});

test("a hidden session holds nothing of the thread's, and what it held is over", async () => {
  const { worker, world } = await inThread();
  const followUp = await sets(world);
  await rests(worker, "stopped on the web");
  expect(await wake(followUp)).toEqual(HELD);
  expect(await stateOf(followUp)).toEqual(AT_HOLD);
  await hides(worker.sessionId);
  const [row] = rowsOf(
    await db.execute(sql`
      SELECT state, note FROM conversation_follow_ups
      WHERE id = ${followUp.id}::uuid`),
  );
  expect(row).toEqual({ state: "cancelled", note: null });
});
