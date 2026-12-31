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
import type {
  AgentId,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  type Caller,
  WAIT_TIME_GRACE_MS,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import {
  createPostgresRoutineStore,
  createPostgresSessionControl,
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, sessionStops, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  emergencyStopOf,
  STOP_REACHES,
  type StopReachName,
} from "../testing/emergency-stops.ts";
import { type FollowUpWorld, followUpThread } from "../testing/follow-ups.ts";
import { idOf, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import {
  BY_ROUTINE,
  type Running,
  type Worker,
} from "../testing/session-at-work.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  RESTS,
  STOPPED_THREAD_TS,
  stoppedThreadOwner,
  stoppedThreads,
} from "../testing/stopped-threads.ts";
import {
  armedWait,
  checksSeen,
  setWaitBudget,
  WAIT_SESSION_BUDGET,
} from "../testing/waits.ts";
import { cancelTimeOfThread } from "./thread-time.ts";
import { endWaitsOfHandedWork, endWaitsOfPerson } from "./wait-ends.ts";
import { cancelWait, moveWait } from "./wait-store.ts";

/**
 * While the work of a session is stopped or a call of it was refused, the time
 * it set to look again waits for the person's next words.
 */

const NOTE = "check whether the pull request merged";
/** How what is told of a time that came as the work was stopped begins. */
const REMINDER = "A reminder you set yourself";
const HOUR = 3_600_000;
const STOPPED = { state: "held", heldReason: "work_stopped" } as const;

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

const { work, rests, inThread } = stoppedThreads(() => ({
  db,
  gateway,
  owner,
}));

/** A session at work in a thread, whose agent may work by itself. */
async function atWork() {
  const placed = await inThread();
  await setWaitBudget(db, waitWorldOf(placed.worker, placed.world), 10);
  return placed;
}

const waitWorldOf = (worker: Running, world: FollowUpWorld) => ({
  workspaceId: world.workspaceId as WorkspaceId,
  agentId: world.agentId as AgentId,
  releaseId: "",
  asker: owner,
  sessionId: worker.sessionId as SessionId,
});

/** The turn at work sets a time to look again, an hour from now. */
async function setsTime(worker: Running, world: FollowUpWorld) {
  const dueAt = new Date((await dbNow(db)).getTime() + HOUR);
  return armedWait(db, waitWorldOf(worker, world), {
    place: {
      sessionId: worker.sessionId as SessionId,
      armedTurnSequence: Number(worker.turnId),
    },
    target: { kind: "time", dueAt },
    note: NOTE,
    expiresAt: new Date(dueAt.getTime() + WAIT_TIME_GRACE_MS),
    nextCheckAt: dueAt,
  });
}

/** The turn at work waits for the checks of a pull request. */
const setsChecks = (worker: Running, world: FollowUpWorld) =>
  armedWait(db, waitWorldOf(worker, world), {
    place: {
      sessionId: worker.sessionId as SessionId,
      armedTurnSequence: Number(worker.turnId),
    },
  });

const timeCame = (id: WaitId) =>
  db.execute(sql`
    UPDATE agent_waits SET created_at = now() - interval '2 hours',
      due_at = now() - interval '1 second',
      due_check_at = now() - interval '1 second',
      expires_at = now() + interval '1 hour',
      next_check_at = now() + interval '1 hour'
    WHERE id = ${id}::uuid`);

/** The server's passes over what is due, and over what came. */
async function passes() {
  const store = createPostgresWaitReadStore(db);
  for (const due of await store.claimDue({ limit: 10, leaseMs: 120_000 })) {
    await store.record(
      due,
      due.look.at === "github" ? checksSeen() : due.look.reading,
    );
  }
  return runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
}

const posts = async () =>
  rowsOf(await db.execute(sql`SELECT 1 FROM slack_outbox`)).length;

async function listed(id: WaitId) {
  const wait = await createPostgresWaitListStore(db).find(
    owner.ownerId as WorkspaceId,
    id,
  );
  if (wait === null) throw new Error("not listed");
  return wait;
}
const stateOf = async (id: WaitId) => {
  const { state, heldReason, endReason } = await listed(id);
  return { state, heldReason, endReason };
};

/** The person's next words, as the agent has them. */
async function says(worker: Running, message = "go on") {
  await sendInput(db, owner, worker.sessionId, message);
  await work.ends(worker);
  return work.takesTurn(worker);
}

/** A turn sent as `by` says, handed out and done. */
async function ran(
  worker: Running,
  by: Partial<typeof turns.$inferInsert>,
): Promise<Running> {
  // PGlite's clock counts milliseconds: one of the stop's is not since it.
  await Bun.sleep(2);
  const sequence = (await work.turnsOf(worker.sessionId)).length + 1;
  await db.insert(turns).values({
    sessionId: worker.sessionId,
    sequence,
    message: "something else",
    status: "completed",
    deliveryStartedAt: await dbNow(db),
    ...by,
  });
  return { ...worker, turnId: String(sequence) };
}

/** A run of a routine in the session, as it is stored. */
async function routineOf(at: Awaited<ReturnType<typeof atWork>>) {
  const { workspaceId, agentId } = at.world;
  const { sessionId } = at.worker;
  const { id } = await createPostgresRoutineStore(db).create(
    routineInput(
      { workspaceId, agentId, installationId: at.installationId, sessionId },
      { createdByUserId: idOf(owner) },
    ),
  );
  return {
    ...BY_ROUTINE,
    requesterId: id,
    requesterAuth: { method: "routine", slack_user_kind: "member" },
  } as const;
}

const closes = (worker: Running) =>
  db
    .update(sessions)
    .set({ admissionState: "closed" })
    .where(eq(sessions.id, worker.sessionId));

describe.each([...RESTS])("the time of a session's work a person %s", (how) => {
  test("coming, it starts no turn, says nothing, and goes with the next words, once", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, how);
    expect(await stateOf(id)).toMatchObject(STOPPED);
    const before = await posts();

    await timeCame(id);
    for (let pass = 0; pass < 2; pass += 1) {
      await passes();
      expect(await work.queued(worker.sessionId)).toEqual([]);
      expect(await posts()).toBe(before);
      const row = await listed(id);
      expect(row).toMatchObject(STOPPED);
      expect(row.events).toMatchObject([{ state: "received", turn: null }]);
    }

    const turn = await says(worker);
    expect(turn.message).toContain("go on");
    expect(turn.message).toContain(NOTE);
    // Due, and the person's to have done: not what the time's own turn is told.
    const { due_at } = rowsOf<{ due_at: Date | string }>(
      await db.execute(
        sql`SELECT due_at FROM agent_waits WHERE id = ${id}::uuid`,
      ),
    )[0] as { due_at: Date | string };
    expect(turn.message).toContain(
      "A reminder you set yourself in this session",
    );
    expect(turn.message).toContain(new Date(due_at).toISOString());
    expect(turn.message).toContain("Each is due, not cancelled");
    expect(turn.message).not.toContain("do what your note says");
    const next = await says(turn, "and then");
    expect(next.message).not.toContain(NOTE);
    await passes();
    expect(await stateOf(id)).toMatchObject({
      state: "ended",
      endReason: "done",
    });
    expect(await work.queued(worker.sessionId)).toEqual([]);
  });

  test("not come yet as the person writes, it is looked at then", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, how);
    const turn = await says(worker);
    expect(turn.message).not.toContain(NOTE);
    expect(await stateOf(id)).toMatchObject({ state: "waiting" });

    await work.ends(turn, "completed");
    await db.execute(sql`UPDATE turns SET status = 'completed'
      WHERE session_id = ${worker.sessionId}::uuid AND sequence = ${turn.turnId}::int`);
    await timeCame(id);
    expect(await passes()).toMatchObject({ woken: 1 });
    expect(await work.queued(worker.sessionId)).toMatchObject([
      expect.stringContaining(NOTE),
    ]);
  });

  test.each(["come", "not come"])(
    "%s, it ends with a session that closes with no word, its reason on its row alone",
    async (when) => {
      const { worker, world } = await atWork();
      const id = await setsTime(worker, world);
      await rests(worker, how);
      const before = await posts();
      if (when === "come") await timeCame(id);
      await passes();
      await closes(worker);
      await passes();
      expect(await stateOf(id)).toMatchObject({
        state: "ended",
        endReason: "place_gone",
      });
      expect(await posts()).toBe(before);
      expect(await work.queued(worker.sessionId)).toEqual([]);
    },
  );

  test("with no budget left, it waits for the words still and says nothing", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, how);
    const before = await posts();
    await setWaitBudget(db, waitWorldOf(worker, world), 0);
    await timeCame(id);
    await passes();
    expect(await stateOf(id)).toMatchObject(STOPPED);
    expect(await posts()).toBe(before);
  });

  test("who asked gone, it ends and says nothing", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, how);
    const before = await posts();
    // Their turn set it, and they are no member now.
    const asker = idOf(await person(db, owner.ownerId, "member"));
    await db
      .update(turns)
      .set({ requesterId: asker })
      .where(eq(turns.sessionId, worker.sessionId));
    await db.delete(memberships).where(eq(memberships.userId, asker));
    await timeCame(id);
    await passes();
    expect((await stateOf(id)).endReason).toBe("asker_gone");
    expect(await posts()).toBe(before);
  });

  test.each(["before the next words", "with those in line"])(
    "turned off meanwhile, it is told no more: %s",
    async (when) => {
      const { worker, world } = await atWork();
      const id = await setsTime(worker, world);
      await rests(worker, how);
      await timeCame(id);
      await passes();
      const inLine = when === "with those in line";
      if (inLine) await sendInput(db, owner, worker.sessionId, "go on");
      await cancelWait(
        db,
        owner.ownerId as WorkspaceId,
        id,
        "person",
        await dbNow(db),
      );
      if (!inLine) await sendInput(db, owner, worker.sessionId, "go on");
      await work.ends(worker);
      const { message } = await work.takesTurn(worker);
      expect(message).toContain("go on");
      expect(message).not.toContain(REMINDER);
    },
  );

  test("told in vain, it goes with the turn after", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, how);
    await timeCame(id);
    await passes();
    const lost = await says(worker);
    expect(lost.message).toContain(NOTE);
    await sendInput(db, owner, worker.sessionId, "once more");
    await work.ends(lost, "interrupted_before_input");
    expect((await work.takesTurn(worker)).message).toContain(NOTE);
  });
});

describe("over while the next words are in line, it is told no more", () => {
  type At = { id: WaitId; worker: Running; world: FollowUpWorld };
  const workspaceId = () => owner.ownerId as WorkspaceId;
  test.each<[string, (at: At) => Promise<unknown>]>([
    [
      "turned off in its thread",
      async ({ world }) => {
        const { agentId } = world;
        const topicId = await followUpThread(db, world, STOPPED_THREAD_TS);
        const asker = { kind: "user", id: idOf(owner) };
        expect(
          await cancelTimeOfThread(db, { agentId, topicId }, asker),
        ).not.toBeNull();
      },
    ],
    [
      "another set in its place",
      async ({ id }) =>
        moveWait(db, workspaceId(), id, {
          to: "ended",
          reason: "done",
          now: await dbNow(db),
        }),
    ],
    [
      "who asked disabled",
      () =>
        endWaitsOfPerson(db, {
          workspaceId: workspaceId(),
          userId: idOf(owner),
        }),
    ],
    [
      "the work it was handed over",
      ({ worker }) => endWaitsOfHandedWork(db, worker.sessionId),
    ],
  ])("%s", async (_, ends) => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, "stopped on the web");
    await timeCame(id);
    await passes();
    await sendInput(db, owner, worker.sessionId, "go on");
    await ends({ id, worker, world });
    expect((await stateOf(id)).state).toBe("ended");
    await work.ends(worker);
    expect((await work.takesTurn(worker)).message).not.toContain(REMINDER);
  });
});

describe("an emergency stop over the rest", () => {
  type At = { id: WaitId; stopped: Running };
  /** Stopped, turned on again and resumed; the worker that then runs. */
  async function stopsOver(
    worker: Running,
    world: FollowUpWorld,
    what: StopReachName,
  ) {
    const { stop, lift } = await emergencyStopOf(
      db,
      { ...world, asker: owner },
      what,
    );
    expect((await stop()).outcome).toBe("stopped");
    await work.goes["with no word"](worker);
    expect(["reenabled", "ended"]).toContain((await lift()).outcome);
    const { sessionId } = worker;
    const ofIt = eq(sessions.id, sessionId);
    const [row] = await db
      .select({ revision: sessions.revision })
      .from(sessions)
      .where(ofIt);
    const { outcome } = await createPostgresSessionControl(db).resumeAtomic({
      principal: owner,
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      expectedRevision: row?.revision ?? 0,
      now: new Date(),
    });
    expect(outcome).toBe("accepted");
    const next = await work.nextWorker(sessionId);
    await db.update(sessions).set({ admissionState: "active" }).where(ofIt);
    return next;
  }
  const told = (text: string) => text.split(NOTE).length - 1;
  const done = (turn: Running) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE turns SET status = 'completed'
        WHERE session_id = ${turn.sessionId}::uuid
          AND sequence = ${turn.turnId}::int`);
      await tx.execute(sql`DELETE FROM queue_messages
        WHERE session_id = ${turn.sessionId}::uuid`);
    });

  test.each(
    STOP_REACHES.flatMap((what) => [
      { what, times: 1, when: "looked at before the next words" },
      { what, times: 2, when: "once more, looked at before the next words" },
      { what, times: 1, when: "the next words first" },
    ]),
  )(
    "of the $what, $when: the time that came is told once in all",
    async ({ what, times, when }) => {
      const { worker, world } = await atWork();
      const id = await setsTime(worker, world);
      await rests(worker, "stopped on the web");
      await work.ends(worker);
      await timeCame(id);
      await passes();
      const looked = when !== "the next words first";
      let next: Worker = worker;
      for (let time = 0; time < times; time += 1) {
        next = await stopsOver({ ...next, turnId: worker.turnId }, world, what);
        if (looked) for (let i = 0; i < 3; i += 1) await passes();
      }
      await sendInput(db, owner, worker.sessionId, "go on");
      const word = await work.takesTurn(next);
      expect(told(word.message)).toBe(looked ? 1 : 0);
      await done(word);
      for (let i = 0; i < 4; i += 1) await passes();
      if (!looked) {
        const own = await work.takesTurn(next);
        expect(told(own.message)).toBe(1);
        expect(own.message).not.toContain(REMINDER);
        await done(own);
        await passes();
      }
      expect(await stateOf(id)).toMatchObject({
        state: "ended",
        endReason: "done",
      });
      expect(await work.queued(worker.sessionId)).toEqual([]);
    },
  );

  test("after the words told of it were stopped too, it is told no more", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, "stopped on the web");
    await timeCame(id);
    await passes();
    const word = await says(worker);
    expect(told(word.message)).toBe(1);
    await rests(word, "stopped on the web");
    await work.ends(word);
    const next = await stopsOver(word, world, "agent");
    for (let i = 0; i < 3; i += 1) await passes();
    expect((await stateOf(id)).endReason).toBe("done");
    await sendInput(db, owner, worker.sessionId, "and then");
    expect(told((await work.takesTurn(next)).message)).toBe(0);
  });

  test.each<[string, (at: Awaited<ReturnType<typeof atWork>>) => Promise<At>]>([
    [
      "checks the stopped words were told of",
      async ({ worker, world }) => {
        const id = await setsChecks(worker, world);
        await rests(worker, "stopped on the web");
        await passes();
        const word = await says(worker);
        expect(word.message).toContain("fix what the checks say");
        return { id, stopped: word };
      },
    ],
    [
      "a time whose own turn was stopped",
      async ({ worker, world }) => {
        const id = await setsTime(worker, world);
        await work.ends(worker);
        await done(worker);
        await timeCame(id);
        await passes();
        const own = await work.takesTurn(worker);
        expect(told(own.message)).toBe(1);
        return { id, stopped: own };
      },
    ],
  ])("holds the wait for %s: it is not over", async (_, comes) => {
    const placed = await atWork();
    const { id, stopped } = await comes(placed);
    await rests(stopped, "stopped on the web");
    await work.ends(stopped);
    const asker = { ...placed.world, asker: owner };
    const { stop } = await emergencyStopOf(db, asker, "agent");
    expect((await stop()).outcome).toBe("stopped");
    for (let i = 0; i < 3; i += 1) await passes();
    expect(await stateOf(id)).toEqual({
      state: "held",
      heldReason: "emergency_stopped",
      endReason: null,
    });
  });
});

test("one asked for since the stop looks at its time, the session resting on", async () => {
  const placed = await atWork();
  const { worker, world } = placed;
  const byRoutine = await routineOf(placed);
  await rests(worker, "stopped in Slack");
  await work.ends(worker);
  const run = await ran(worker, byRoutine);
  const id = await setsTime(run, world);
  expect(await stateOf(id)).toMatchObject({ state: "waiting" });
  await timeCame(id);
  expect(await passes()).toMatchObject({ woken: 1 });
  expect(await stateOf(id)).toMatchObject({ state: "waking" });
  expect(await work.queued(worker.sessionId)).toMatchObject([
    expect.stringContaining(NOTE),
  ]);
});

test("another session's time comes as ever", async () => {
  const stopped = await atWork();
  await rests(stopped.worker, "stopped in Slack");
  const worker = await work.running();
  const world = await agentOf(worker);
  await setWaitBudget(db, waitWorldOf(worker, world), 10);
  const id = await setsTime(worker, world);
  await db.execute(sql`UPDATE turns SET status = 'completed'
    WHERE session_id = ${worker.sessionId}::uuid`);
  await timeCame(id);
  expect(await passes()).toMatchObject({ woken: 1 });
});

/** What `setsTime` needs of a session in no thread. */
async function agentOf(worker: Running): Promise<FollowUpWorld> {
  const [found] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT r.agent_id AS id FROM sessions s
      JOIN agent_releases r ON r.id = s.agent_release_id
      WHERE s.id = ${worker.sessionId}::uuid`),
  );
  if (found === undefined) throw new Error("no agent");
  return {
    workspaceId: owner.ownerId,
    agentId: found.id,
    conversationId: "" as FollowUpWorld["conversationId"],
  };
}

describe("a turn alone stopped", () => {
  /** Someone who may stop that turn and no more stops it. */
  async function stopsTurn(worker: Running) {
    const stopper = await person(db, owner.ownerId, "member");
    await db.insert(sessionStops).values({
      sessionId: worker.sessionId,
      idempotencyKey: randomUUID(),
      kind: "interrupt",
      cancelled: 0,
      runningTurnId: worker.turnId,
      askedBy: idOf(stopper),
      ownInputOf: idOf(stopper),
    });
  }
  /** A turn, done, of the words of someone the stop does not wait for. */
  const otherSays = async (worker: Running) =>
    ran(worker, {
      requesterKind: "user",
      requesterId: idOf(await person(db, owner.ownerId, "member")),
      requesterAuth: { method: "web_session" },
      sentByPerson: true,
    });

  test("the time it set starts no turn, says nothing, and goes with the words it waits for, not another's", async () => {
    const placed = await atWork();
    const { worker, world } = placed;
    const id = await setsTime(worker, world);
    await stopsTurn(worker);
    const before = await posts();
    await timeCame(id);
    await passes();
    expect(await work.queued(worker.sessionId)).toEqual([]);
    expect(await posts()).toBe(before);
    expect(await stateOf(id)).toMatchObject(STOPPED);

    await work.sends(worker.sessionId, "the run", await routineOf(placed));
    await work.ends(worker);
    const run = await work.takesTurn(worker);
    expect(run.message).not.toContain(REMINDER);
    await work.ends(run);
    await otherSays(worker);
    await passes();
    expect(await stateOf(id)).toMatchObject(STOPPED);
    await sendInput(db, owner, worker.sessionId, "go on");
    expect((await work.takesTurn(worker)).message).toContain(NOTE);
  });

  test("the time another turn set comes as ever", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await work.ends(worker);
    await stopsTurn(await otherSays(worker));
    expect(await stateOf(id)).toMatchObject({ state: "waiting" });
    await db.execute(sql`UPDATE turns SET status = 'completed'
      WHERE session_id = ${worker.sessionId}::uuid`);
    await timeCame(id);
    expect(await passes()).toMatchObject({ woken: 1 });
  });
});

test("a wait for checks goes as the session rests, whatever was stopped", async () => {
  const { worker, world } = await atWork();
  const id = await setsChecks(worker, world);
  await rests(worker, "stopped in Slack");
  expect(await stateOf(id)).toMatchObject({ state: "waiting" });
  await passes();
  expect(await stateOf(id)).toMatchObject({ state: "waking" });
  expect(await work.queued(worker.sessionId)).toEqual([]);
  expect((await says(worker)).message).toContain("fix what the checks say");
});
