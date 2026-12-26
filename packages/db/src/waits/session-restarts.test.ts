import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  RearmBlock,
  SessionId,
  WaitId,
  WebSessionId,
} from "@werft-ai/contracts";
import { TASK_CLOSING_DEFAULT } from "@werft-ai/contracts";
import type { Caller, RearmOutcome } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { dropFollowUpsOfSource } from "../conversations/index.ts";
import {
  createPostgresSessionRestartStore,
  createPostgresSessionStops,
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  forgetRestartedNotes,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentWaits,
  conversationFollowUps,
  memberships,
  sessionOutcomes,
  sessionStops,
  sessions,
  turns,
} from "../schema.ts";
import {
  followUpArm,
  followUpArmInput,
  followUpTurn,
} from "../testing/follow-ups.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  armedWait,
  askedPush,
  checksSeen,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitWorld,
} from "../testing/waits.ts";
import { moveWait } from "./wait-store.ts";

/**
 * Starting a session over ends what it waited for with its context, in one
 * step, and a person may arm each of those again as their own, once.
 */

const THREAD = { teamId: "T1", channelId: "C1", threadTs: "100.1" };

let client: PGlite;
let db: Database;
let world: WaitWorld;
let presser: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  const caller = await person(db, world.workspaceId, "admin");
  if (caller.actor === undefined) throw new Error("the presser has no actor");
  const webSessionId = randomUUID() as WebSessionId;
  presser = { ...caller, actor: { ...caller.actor, webSessionId } };
}, 60_000);

afterEach(async () => {
  await client.close();
});

const restart = (by: Caller = world.asker, key: string = randomUUID()) =>
  createPostgresSessionStops(db).cancelQueued({
    principal: by,
    sessionId: world.sessionId,
    idempotencyKey: key,
    restart: true,
  });

const rearm = (
  id: string,
  by: Caller = presser,
  type: "wait" | "follow_up" = "wait",
): Promise<RearmOutcome> =>
  createPostgresSessionRestartStore(db).rearm({
    principal: by,
    sessionId: world.sessionId,
    type,
    id,
    receiptId: randomUUID(),
  });

const restarts = () =>
  createPostgresSessionRestartStore(db).list(
    world.workspaceId,
    world.sessionId,
  );

async function waitRow(id: string) {
  const [row] = await db
    .select()
    .from(agentWaits)
    .where(eq(agentWaits.id, id as WaitId));
  if (row === undefined) throw new Error("no such wait");
  return row;
}

async function followUpRow(id: string) {
  const [row] = await db
    .select()
    .from(conversationFollowUps)
    .where(eq(conversationFollowUps.id, id));
  if (row === undefined) throw new Error("no such follow-up");
  return row;
}

const armedId = (outcome: RearmOutcome): string => {
  if (outcome.outcome !== "armed") throw new Error(outcome.outcome);
  return outcome.id;
};

const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

const claim = async (id: string) =>
  (
    await createPostgresWaitReadStore(db).claimDue({
      limit: 10,
      leaseMs: 120_000,
    })
  ).find((due) => due.id === id);

/** The checks of the wait's pull request are read as finished. */
async function checksFinished(id: string) {
  const due = await claim(id);
  if (due === undefined) throw new Error("the wait is not due");
  await createPostgresWaitReadStore(db).record(due, checksSeen(["lint"]));
}

/** Gives the session a thread, and a follow-up a turn there set. */
async function threadFollowUp() {
  await fixtureSessionThread(db, world.sessionId);
  await db.execute(sql`UPDATE session_links SET surface_ref = 'C1:100.1'`);
  const store = createPostgresConversationStore(db);
  const { workspaceId, agentId } = world;
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: THREAD.teamId,
    channelId: THREAD.channelId,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, THREAD);
  const place = { workspaceId, agentId, conversationId: conversation.id };
  const turnId = await followUpTurn(db, place, topic.id);
  const armed = await followUpArm(db, followUpArmInput(place, turnId));
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  return { id: armed.followUp.id, workspaceId, topicId: topic.id, turnId };
}

describe("a restart", () => {
  test("ends every open wait of the session and its thread's follow-up at its own time, their notes kept", async () => {
    const waiting = await armedWait(db, world);
    await checksFinished(waiting);
    const held = await armedWait(db, world, {
      target: {
        kind: "pr_review",
        repositoryId: "acme/api",
        pullRequestNumber: 412,
      },
    });
    await moveWait(db, world.workspaceId, held, {
      to: "held",
      reason: "work_stopped",
      now: new Date(),
      nextCheckAt: null,
    });
    const followUp = await threadFollowUp();

    expect(await restart(presser)).toMatchObject({ outcome: "cancelled" });

    const [stop] = await db.select().from(sessionStops);
    const ended = {
      endReason: "restarted",
      endedAt: stop?.createdAt,
      note: "fix what the checks say",
    };
    expect(await waitRow(waiting)).toMatchObject({ state: "ended", ...ended });
    expect(await waitRow(held)).toMatchObject({ state: "ended", ...ended });
    expect(await followUpRow(followUp.id)).toMatchObject({
      state: "dropped",
      endReason: "restarted",
      endedAt: stop?.createdAt,
      note: "check whether the pull request merged",
    });
    const events = await db.select().from(schema.inboundEvents);
    expect(events.map(({ state, reason }) => [state, reason])).toEqual([
      ["dropped", "target_ended"],
    ]);
    expect(await restarts()).toMatchObject([
      {
        at: stop?.createdAt,
        by: { userId: idOf(presser), name: "admin" },
        throughTurn: 1,
        stoppedTurn: false,
        requestsCancelled: 0,
        items: [
          { type: "wait", id: waiting, block: null },
          { type: "wait", id: held, block: null },
          { type: "follow_up", id: followUp.id, block: null },
        ],
      },
    ]);
  });

  describe("of a task that had not begun", () => {
    /** The task, one input waiting, its thread waiting for two things. */
    async function unbegun() {
      const followUp = await threadFollowUp();
      const place = {
        topicId: followUp.topicId,
        armedTurnId: followUp.turnId,
        sourceTs: THREAD.threadTs,
      };
      const waiting = await armedWait(db, world, { place });
      await db
        .update(sessions)
        .set({ taskClosing: TASK_CLOSING_DEFAULT })
        .where(eq(sessions.id, world.sessionId));
      await sendInput(db, world.asker, world.sessionId, "do it");
      return { followUp: followUp.id, waiting, place };
    }

    test("closes it and ends what its thread waited for, each to arm again; one armed after stays", async () => {
      const { followUp, waiting, place } = await unbegun();
      expect(await restart(presser)).toMatchObject({
        outcome: "cancelled",
        closed: true,
      });
      expect(await waitRow(waiting)).toMatchObject({
        state: "ended",
        endReason: "restarted",
      });
      expect(await followUpRow(followUp)).toMatchObject({
        state: "dropped",
        endReason: "restarted",
      });
      expect(await forgetRestartedNotes(db)).toBe(0);
      const after = await armedWait(db, world, {
        place,
        target: {
          kind: "pr_review",
          repositoryId: "acme/api",
          pullRequestNumber: 413,
        },
      });
      expect(await restarts()).toMatchObject([
        {
          closed: true,
          items: [
            { type: "wait", id: waiting, block: null },
            { type: "follow_up", id: followUp, block: null },
          ],
        },
      ]);
      const again = armedId(await rearm(waiting));
      expect(await waitRow(again)).toMatchObject({
        state: "waiting",
        askedById: idOf(presser),
      });
      armedId(await rearm(followUp, presser, "follow_up"));
      expect((await waitRow(after)).state).toBe("waiting");
    });

    test("one a turn had run in is closed for good: nothing of it is armed again", async () => {
      const { waiting } = await unbegun();
      await restart(presser);
      await db
        .update(turns)
        .set({ startedAt: new Date() })
        .where(
          and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)),
        );
      expect(await restarts()).toMatchObject([{ closed: false }]);
      expect(await rearm(waiting)).toEqual({ outcome: "closed" });
      expect(await forgetRestartedNotes(db)).toBe(2);
    });
  });

  test("that fails partway leaves the context and all it waited for as they were", async () => {
    const id = await armedWait(db, world);
    const followUp = await threadFollowUp();
    await client.exec(`
      CREATE FUNCTION refuse_drop() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'no'; END $$;
      CREATE TRIGGER refuse_drop BEFORE UPDATE ON conversation_follow_ups
        FOR EACH ROW EXECUTE FUNCTION refuse_drop();`);
    await expect(restart()).rejects.toThrow();
    expect((await waitRow(id)).state).toBe("waiting");
    expect((await followUpRow(followUp.id)).state).toBe("pending");
    expect(await db.select().from(sessionStops)).toEqual([]);
    const [session] = await db
      .select({ asked: sessions.contextRestartRequestedAt })
      .from(sessions)
      .where(eq(sessions.id, world.sessionId));
    expect(session?.asked).toBeNull();
  });

  test("leaves a result read before it and recorded after it to no one", async () => {
    const id = await armedWait(db, world);
    const due = await claim(id);
    if (due === undefined) throw new Error("the wait is not due");
    await restart();
    await createPostgresWaitReadStore(db).record(due, checksSeen());
    expect((await wake()).woken).toBe(0);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
  });

  test("lets the turn it stopped arm nothing more, and ends what that turn armed before", async () => {
    await sendInput(db, world.asker, world.sessionId, "watch the build");
    const attemptId = randomUUID();
    await db
      .update(turns)
      .set({ status: "running", attemptId })
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 2)));
    const arm = (pullRequestNumber: number) =>
      createPostgresWaitArmStore(db).arm(
        { sessionId: world.sessionId, attemptId },
        {
          id: randomUUID() as WaitId,
          target: {
            kind: "pr_checks",
            repositoryId: "acme/api",
            pullRequestNumber,
          },
          reading: { againInMs: 60_000, baseline: {} },
          note: "fix it",
          until: null,
        },
      );
    expect(await arm(1)).toMatchObject({ outcome: "armed" });
    await restart();
    expect(await arm(2)).toEqual({ outcome: "refused", reason: "restarted" });
    const states = await db
      .select({ reason: agentWaits.endReason })
      .from(agentWaits);
    expect(states).toEqual([{ reason: "restarted" }]);
    expect(await restarts()).toMatchObject([
      { throughTurn: 2, stoppedTurn: true },
    ]);
  });
});

test("a person's stop takes the session's waits back with what they had read, none of it to arm again", async () => {
  const waiting = await armedWait(db, world);
  await checksFinished(waiting);
  const stopped = await createPostgresSessionStops(db).cancelQueued({
    principal: world.asker,
    sessionId: world.sessionId,
    idempotencyKey: randomUUID(),
  });
  expect(stopped).toMatchObject({ waits: 1 });
  expect(await waitRow(waiting)).toMatchObject({
    state: "ended",
    endReason: "cancelled_by_person",
  });
  const events = await db.select().from(schema.inboundEvents);
  expect(events.map(({ state, reason }) => [state, reason])).toEqual([
    ["dropped", "target_ended"],
  ]);
  expect((await wake()).woken).toBe(0);
  expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
});

describe("armed again", () => {
  test("a wait is the presser's, with its first baseline and end date, and wakes at once for what happened meanwhile", async () => {
    const id = await armedWait(db, world, { baseline: { last_review: 7 } });
    await sendInput(db, world.asker, world.sessionId, "and the docs");
    await restart();
    const before = await waitRow(id);
    // Who asked first is no part of it any more.
    await db
      .delete(memberships)
      .where(eq(memberships.userId, idOf(world.asker)));

    const again = armedId(await rearm(id));
    expect(await waitRow(again)).toMatchObject({
      state: "waiting",
      rearmedFrom: id,
      askedById: idOf(presser),
      baseline: { last_review: 7 },
      note: "fix what the checks say",
      expiresAt: before.expiresAt,
    });
    expect((await waitRow(id)).note).toBeNull();
    expect(await restarts()).toMatchObject([
      { items: [{ id, block: "rearmed" }] },
    ]);

    await checksFinished(again);
    // The input the restart cancelled is no stop of what goes on after it.
    expect(await wake()).toMatchObject({ woken: 1, held: 0 });
    const woken = (await turnsOf(db, world.sessionId)).at(-1);
    expect(woken?.requesterAuth).toMatchObject({
      wait_id: again,
      root: { requester_kind: "user", requester_id: idOf(presser) },
    });
  });

  test("a wait on a commit with no pull request is listed by it, and waits for that commit again", async () => {
    const commitSha = randomBytes(20).toString("hex");
    const id = await armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: null,
        commitSha,
      },
    });
    await restart();
    expect(await restarts()).toMatchObject([
      { items: [{ id, target: { pullRequestNumber: null, commitSha } }] },
    ]);
    const again = armedId(await rearm(id));
    expect(await waitRow(again)).toMatchObject({
      commitSha,
      pullRequestNumber: 0,
    });
    expect((await claim(again))?.look).toMatchObject({
      at: "github",
      target: { commitSha },
    });
  });

  test("a wait an earlier version left on a push goes on with that push", async () => {
    const push = await askedPush(db, world.sessionId);
    const id = await armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: null,
        push,
      },
    });
    await restart();
    const again = armedId(await rearm(id));
    expect(await waitRow(again)).toMatchObject({
      pullRequestNumber: null,
      pushIntentId: push.intentId,
      pushBranch: push.branch,
    });
  });

  test("a wait whose presser lost their access ends", async () => {
    const id = await armedWait(db, world);
    await restart();
    const again = armedId(await rearm(id));
    await db.delete(memberships).where(eq(memberships.userId, idOf(presser)));
    expect(await claim(again)).toBeUndefined();
    expect((await waitRow(again)).endReason).toBe("asker_gone");
  });

  test("pressed twice at once, one is armed", async () => {
    const id = await armedWait(db, world);
    const followUp = await threadFollowUp();
    await restart();
    const pressed = await Promise.all([
      rearm(id),
      rearm(id, world.asker),
      rearm(followUp.id, presser, "follow_up"),
      rearm(followUp.id, world.asker, "follow_up"),
    ]);
    expect(pressed.map(({ outcome }) => outcome).sort()).toEqual([
      "armed",
      "armed",
      "blocked",
      "blocked",
    ]);
    const open = await db
      .select()
      .from(agentWaits)
      .where(eq(agentWaits.state, "waiting"));
    expect(open).toHaveLength(1);
    const pending = await db
      .select()
      .from(conversationFollowUps)
      .where(eq(conversationFollowUps.state, "pending"));
    expect(pending).toHaveLength(1);
  });

  test("a follow-up keeps its time and note, for the presser", async () => {
    const { id } = await threadFollowUp();
    await restart();
    const before = await followUpRow(id);
    const again = armedId(await rearm(id, presser, "follow_up"));
    expect(await followUpRow(again)).toMatchObject({
      state: "pending",
      rearmedFrom: id,
      askedByKind: "user",
      askedById: idOf(presser),
      dueAt: before.dueAt,
      note: before.note,
    });
    expect((await followUpRow(id)).note).toBeNull();
  });

  test("a thread's wait for a reply waits for one posted from then on, and is one with the same armed since", async () => {
    const { topicId, turnId } = await threadFollowUp();
    const reply = {
      place: { topicId, armedTurnId: turnId, sourceTs: THREAD.threadTs },
      target: { kind: "slack_reply", slackThreadKey: "app:C1:100.1" },
      baseline: { since: 1 },
    } as const;
    const id = await armedWait(db, world, reply);
    await restart();
    const item = (await restarts())[0]?.items.find((each) => each.id === id);
    expect(item).toMatchObject({
      block: null,
      target: {
        kind: "slack_reply",
        repository: null,
        pullRequestNumber: null,
      },
    });
    const since = await armedWait(db, world, reply);
    expect(await rearm(id)).toEqual({ outcome: "blocked", block: "taken" });
    await moveWait(db, world.workspaceId, since, {
      to: "ended",
      reason: "cancelled_by_agent",
      now: new Date(),
    });
    const from = Date.now();
    const again = await waitRow(armedId(await rearm(id)));
    expect(again.state).toBe("waiting");
    expect(again.baseline.since).toBeGreaterThan(from - 60_000);
  });

  test("someone who may not write in the session arms none", async () => {
    const id = await armedWait(db, world);
    await restart();
    const member = await person(db, world.workspaceId, "member");
    const elsewhere = await waitWorld(db);
    for (const by of [member, elsewhere.asker]) {
      expect((await rearm(id, by)).outcome).not.toBe("armed");
    }
    expect(await db.select().from(agentWaits)).toHaveLength(1);
  });

  test("one of another session is not found", async () => {
    const other = await waitWorld(db);
    const id = await armedWait(db, other);
    expect(await rearm(id)).toEqual({ outcome: "not_found" });
  });

  test("one of a hidden session is not found", async () => {
    const id = await armedWait(db, world);
    await restart();
    await db.execute(sql`
      INSERT INTO hidden_sessions (session_id, hidden_id, relation)
      VALUES (${world.sessionId}::uuid, ${randomUUID()}::uuid, 'own')`);
    expect(await rearm(id)).toEqual({ outcome: "not_found" });
  });

  test("one that ended any other way is not found", async () => {
    const id = await armedWait(db, world);
    await moveWait(db, world.workspaceId, id, {
      to: "ended",
      reason: "cancelled_by_person",
      now: new Date(),
    });
    expect(await rearm(id)).toEqual({ outcome: "not_found" });
  });
});

describe("what may not be armed again says why", () => {
  const blocked = (block: RearmBlock) =>
    ({ outcome: "blocked", block }) as const;
  const outcomeOf = (state: "closed" | "merged") =>
    db.insert(sessionOutcomes).values({
      id: randomUUID(),
      ownerId: world.asker.ownerId,
      sessionId: world.sessionId as SessionId,
      type: "github_pull_request",
      url: "https://example.invalid/acme/api/pull/412",
      repositoryId: "acme/api",
      externalId: "412",
      state,
      stateChangedAt: new Date(),
    });

  test("a wait past its end date, and a follow-up past its time", async () => {
    const id = await armedWait(db, world);
    const followUp = await threadFollowUp();
    await restart();
    await db.execute(sql`
      UPDATE agent_waits SET created_at = now() - interval '2 days',
        expires_at = now() - interval '1 second'`);
    await db.execute(sql`
      UPDATE conversation_follow_ups SET created_at = now() - interval '2 days',
        due_at = now() - interval '1 second'`);
    expect(await rearm(id)).toEqual(blocked("past"));
    expect(await rearm(followUp.id, presser, "follow_up")).toEqual(
      blocked("past"),
    );
  });

  test("a wait on a closed pull request; one for a merge that happened may be", async () => {
    const checks = await armedWait(db, world);
    const merge = await armedWait(db, world, {
      target: {
        kind: "pr_merged",
        repositoryId: "acme/api",
        pullRequestNumber: 412,
      },
    });
    await restart();
    await outcomeOf("merged");
    expect(await rearm(checks)).toEqual(blocked("pull_request_closed"));
    expect((await rearm(merge)).outcome).toBe("armed");
    await restart();
    await db.update(sessionOutcomes).set({ state: "closed" });
    const [item] = (await restarts())[0]?.items ?? [];
    expect(item?.block).toBe("pull_request_closed");
  });

  test("a wait on what the session waits for already", async () => {
    const id = await armedWait(db, world);
    await restart();
    await armedWait(db, world);
    expect(await rearm(id)).toEqual(blocked("taken"));
  });

  test("a follow-up whose message was deleted, its note deleted with it", async () => {
    const { id, workspaceId } = await threadFollowUp();
    await restart();
    await dropFollowUpsOfSource(db, {
      workspaceId,
      teamId: THREAD.teamId,
      channelId: THREAD.channelId,
      ts: (await followUpRow(id)).sourceTs,
    });
    expect((await followUpRow(id)).note).toBeNull();
    expect(await rearm(id, presser, "follow_up")).toEqual(
      blocked("note_deleted"),
    );
  });
});

describe("the notes a restart left", () => {
  test("stay until their wait's end date, or until the session closes", async () => {
    const past = await armedWait(db, world);
    const kept = await armedWait(db, world, {
      target: {
        kind: "pr_review",
        repositoryId: "acme/api",
        pullRequestNumber: 412,
      },
    });
    await restart();
    await db.execute(sql`
      UPDATE agent_waits SET created_at = now() - interval '2 days',
        expires_at = now() - interval '1 second'
      WHERE id = ${past}::uuid`);
    expect(await forgetRestartedNotes(db)).toBe(1);
    expect((await waitRow(past)).note).toBeNull();
    expect((await waitRow(kept)).note).not.toBeNull();
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, world.sessionId));
    expect(await forgetRestartedNotes(db)).toBe(1);
    expect((await waitRow(kept)).note).toBeNull();
    expect(await rearm(kept)).toEqual({ outcome: "closed" });
  });

  test("a follow-up's stays until its time", async () => {
    const { id } = await threadFollowUp();
    await restart();
    expect(await forgetRestartedNotes(db)).toBe(0);
    await db.execute(sql`
      UPDATE conversation_follow_ups SET created_at = now() - interval '2 days',
        due_at = now() - interval '1 second'`);
    expect(await forgetRestartedNotes(db)).toBe(1);
    expect((await followUpRow(id)).note).toBeNull();
  });
});

test("a wait armed again is not read before it is due again", async () => {
  const id = await armedWait(db, world);
  await restart();
  expect(await claim(id)).toBeUndefined();
  await waitDue(db, id);
  expect(await claim(id)).toBeUndefined();
});
