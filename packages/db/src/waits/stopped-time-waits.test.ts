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
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, sessionStops, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import type { FollowUpWorld } from "../testing/follow-ups.ts";
import { idOf, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { BY_ROUTINE, type Running } from "../testing/session-at-work.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  RESTS,
  stoppedThreadOwner,
  stoppedThreads,
} from "../testing/stopped-threads.ts";
import {
  armedWait,
  checksSeen,
  setWaitBudget,
  WAIT_SESSION_BUDGET,
} from "../testing/waits.ts";
import { cancelWait } from "./wait-store.ts";

/**
 * While the work of a session is stopped or a call of it was refused, the time
 * it set to look again waits for the person's next words.
 */

const NOTE = "check whether the pull request merged";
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

  test("turned off meanwhile, it is told no more", async () => {
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await rests(worker, how);
    await timeCame(id);
    await passes();
    await cancelWait(
      db,
      owner.ownerId as WorkspaceId,
      id,
      "person",
      await dbNow(db),
    );
    expect((await says(worker)).message).not.toContain(NOTE);
  });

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

test("one asked for since the stop looks at its time, the session resting on", async () => {
  const { worker, world, installationId } = await atWork();
  const { workspaceId, agentId } = world;
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(
      { workspaceId, agentId, installationId, sessionId: worker.sessionId },
      { createdByUserId: idOf(owner) },
    ),
  );
  await rests(worker, "stopped in Slack");
  await work.ends(worker);
  const run = await ran(worker, {
    ...BY_ROUTINE,
    requesterId: routine.id,
    requesterAuth: { method: "routine", slack_user_kind: "member" },
  });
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
    const { worker, world } = await atWork();
    const id = await setsTime(worker, world);
    await stopsTurn(worker);
    const before = await posts();
    await timeCame(id);
    await passes();
    expect(await work.queued(worker.sessionId)).toEqual([]);
    expect(await posts()).toBe(before);
    expect(await stateOf(id)).toMatchObject(STOPPED);

    await work.ends(worker);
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
  const id = await armedWait(db, waitWorldOf(worker, world), {
    place: {
      sessionId: worker.sessionId as SessionId,
      armedTurnSequence: Number(worker.turnId),
    },
  });
  await rests(worker, "stopped in Slack");
  expect(await stateOf(id)).toMatchObject({ state: "waiting" });
  await passes();
  expect(await stateOf(id)).toMatchObject({ state: "waking" });
  expect(await work.queued(worker.sessionId)).toEqual([]);
  expect((await says(worker)).message).toContain("fix what the checks say");
});
