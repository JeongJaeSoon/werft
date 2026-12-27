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
import type { HandoffId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresAgentEmergencyStopStore,
  createPostgresAgentStore,
  createPostgresSessionControl,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createPostgresWorkspaceEmergencyStopStore,
  type Database,
  sessions,
  turns,
  users,
} from "@werft-ai/db";
import { idOf, person } from "@werft-ai/db/testing/people";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { approvalWait } from "../testing/approval-wait.ts";
import {
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffWorld,
  passOf,
  receiverSessionOf,
  storeOf,
  talkOf,
} from "../testing/handoffs.ts";

/**
 * How a stop reaches work handed on: of the giver, whoever or whatever stops
 * it, and of the receiver, which the giver is told of.
 */

let client: PGlite;
let db: Database;
let world: HandoffWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

const stands = async (id: HandoffId) => {
  const { state, endReason } = await handoffRow(db, id);
  return endReason === null ? state : `${state}: ${endReason}`;
};

const admissionOf = async (sessionId: string) => {
  const [session] = await db
    .select({ admission: sessions.admissionState })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return session?.admission;
};

const turnsIn = (sessionId: string) =>
  db.$count(turns, eq(turns.sessionId, sessionId));

const giverDone = () =>
  endLastTurn(db, world.giverSessionId, "completed", { result: "I asked." });

/** Work the giver's turn, over by now, handed on, and its session. */
async function working() {
  const id = await handIn(db, world);
  await giverDone();
  await pass();
  return { id, sessionId: await receiverSessionOf(db, id) };
}

const cancelQueued = (
  input: { restart?: true; idempotencyKey?: string } = {},
) =>
  createPostgresSessionStops(db).cancelQueued({
    principal: world.asker,
    sessionId: world.giverSessionId,
    idempotencyKey: randomUUID(),
    ...input,
  });

const interrupt = () =>
  createPostgresTurnInterrupts(db).interruptAtomic({
    principal: world.asker,
    sessionId: world.giverSessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    targetTurnId: "1",
  });

const terminate = async (sessionId: string) => {
  const [session] = await db
    .select({ revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const { outcome } = await createPostgresSessionControl(db).terminateAtomic({
    principal: world.asker,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: session?.revision ?? 0,
    reason: null,
    now: new Date(),
  });
  expect(outcome).toBe("accepted");
};

describe("a stop of the giver", () => {
  test.each([
    ["a stop", () => cancelQueued()],
    ["a restart", () => cancelQueued({ restart: true })],
    ["an interrupt", interrupt],
  ] as const)(
    "%s ends what it handed on, whose session closes, and nothing comes back",
    async (_, stop) => {
      const { id, sessionId } = await working();
      await stop();
      expect(await stands(id)).toBe("ended: giver_stopped");

      await Promise.all([pass(), pass()]);
      expect(await admissionOf(sessionId)).toBe("closed");
      expect((await handoffRow(db, id)).endToldAt).not.toBeNull();
      expect(await admissionOf(world.giverSessionId)).toBe("active");
      expect(await turnsIn(world.giverSessionId)).toBe(1);
    },
  );

  test("says it stopped something when only handed work went on", async () => {
    await working();
    const idempotencyKey = randomUUID();
    const stopped = {
      outcome: "cancelled",
      cancelled: 0,
      waits: 1,
      runningTurnId: null,
    };
    expect(await cancelQueued({ idempotencyKey })).toMatchObject(stopped);
    expect(await cancelQueued({ idempotencyKey })).toMatchObject(stopped);
    expect(await cancelQueued()).toMatchObject({ waits: 0 });
  });

  test("work that has no session yet never gets one", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await cancelQueued();
    await pass();
    expect(await handoffRow(db, id)).toMatchObject({
      endReason: "giver_stopped",
      receiverSessionId: null,
      endToldAt: expect.any(Date),
    });
  });

  test("a result that came back and was not taken yet stays untold", async () => {
    const { id, sessionId } = await working();
    await endLastTurn(db, sessionId, "completed", { result: "1,204." });
    await storeOf(db).settleEnded(10);
    expect(await stands(id)).toBe("ended: done");
    await cancelQueued();
    await pass();
    expect(await turnsIn(world.giverSessionId)).toBe(1);
    expect(await stands(id)).toBe("ended: done");
    // Its work was over: the session is left as any other of the agent's.
    expect(await admissionOf(sessionId)).toBe("active");
  });
});

describe("a giver that is over", () => {
  test.each([
    ["ended by a person", () => terminate(world.giverSessionId)],
    [
      "stopped on a deleted source",
      () =>
        db
          .update(sessions)
          .set({ sourceDeletedAt: new Date() })
          .where(eq(sessions.id, world.giverSessionId)),
    ],
  ] as const)("%s ends what it handed on too", async (_, end) => {
    const { id, sessionId } = await working();
    await end();
    await pass();
    expect(await stands(id)).toBe("ended: giver_stopped");
    expect(await admissionOf(sessionId)).toBe("closed");
  });
});

describe("an emergency stop", () => {
  const stopAgent = async (agentId: string) => {
    const admin = await person(db, world.workspaceId, "admin");
    return createPostgresAgentEmergencyStopStore(db).stop({
      principal: admin,
      workspaceId: world.workspaceId,
      agentId,
      reason: "a leak suspected",
    });
  };

  test("of the giver's agent stops the receiver's running turn with it", async () => {
    const { id, sessionId } = await working();
    await endLastTurn(db, sessionId, "running");
    const store = createPostgresAgentEmergencyStopStore(db);
    const place = {
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
    };
    expect(await store.preview(place)).toEqual({
      openSessions: 2,
      runningTurns: 1,
    });
    expect(await stopAgent(world.giver.agentId)).toMatchObject({
      outcome: "stopped",
      stopped: { turns: 1 },
    });
    expect(await stands(id)).toBe("ended: giver_stopped");
    const [turn] = await db
      .select({ status: turns.status, reason: turns.terminalReason })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(turn).toEqual({ status: "failed", reason: "emergency_stopped" });
    await pass();
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("of the receiver's agent is told to the giver", async () => {
    const { id } = await working();
    await stopAgent(world.receiver.agentId);
    expect(await stands(id)).toBe("ended: stopped");
    await pass();
    expect(await turnsIn(world.giverSessionId)).toBe(2);
  });

  test("of the workspace ends every handoff in it, and none elsewhere", async () => {
    const elsewhere = await working();
    world = await handoffWorld(db);
    const { id, sessionId } = await working();
    const admin = await person(db, world.workspaceId, "admin");
    await createPostgresWorkspaceEmergencyStopStore(db).stop({
      principal: admin,
      workspaceId: world.workspaceId,
      actorUserId: idOf(admin),
      reason: "a leak suspected",
    });
    expect(await stands(id)).toBe("ended: giver_stopped");
    expect(await stands(elsewhere.id)).toBe("working");
    await pass();
    expect(await admissionOf(sessionId)).toBe("closed");
  });
});

describe("a deleted agent", () => {
  const remove = async (agentId: string) => {
    const admin = await person(db, world.workspaceId, "admin");
    const { outcome } = await createPostgresAgentStore(db).archive({
      principal: admin,
      workspaceId: world.workspaceId,
      agentId,
      deletedBy: idOf(admin),
    });
    expect(outcome).toBe("archived");
  };

  test("that handed work on takes it along", async () => {
    const { id, sessionId } = await working();
    await remove(world.giver.agentId);
    expect(await stands(id)).toBe("ended: giver_stopped");
    await pass();
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("that was handed work leaves its giver told", async () => {
    const { id } = await working();
    await remove(world.receiver.agentId);
    expect(await stands(id)).toBe("ended: agent_unavailable");
    await pass();
    expect(await turnsIn(world.giverSessionId)).toBe(2);
  });
});

describe("work that waits for a person to allow something", () => {
  /** Its worker gave up waiting, and the platform holds the session. */
  async function parked() {
    const { id, sessionId } = await working();
    const wait = await approvalWait(db, sessionId);
    await pass();
    expect(await stands(id)).toBe("working");
    await wait.park();
    expect(await admissionOf(sessionId)).toBe("paused");
    await pass();
    return { id, sessionId, wait };
  }

  test("goes on however long the answer takes, and nobody is told it ended", async () => {
    const { id } = await parked();
    expect(await stands(id)).toBe("working");
    expect(await turnsIn(world.giverSessionId)).toBe(1);
  });

  test("goes on once allowed, and ends with what the agent then says", async () => {
    const { id, sessionId, wait } = await parked();
    await wait.answer(world.asker, "allow");
    await pass();
    expect(await stands(id)).toBe("working");
    await endLastTurn(db, sessionId, "completed", { result: "It is so." });
    await pass();
    expect(await stands(id)).toBe("ended: done");
    expect((await talkOf(db, id)).at(-1)?.body).toBe("It is so.");
    expect(await turnsIn(world.giverSessionId)).toBe(2);
  });

  const lastTold = async () => {
    const [told] = await db
      .select({ message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(desc(turns.sequence))
      .limit(1);
    return told?.message;
  };

  test("stops once denied, and the giver is told who refused a call of what tool", async () => {
    const { id, wait } = await parked();
    await db
      .update(users)
      .set({ displayName: "Kim" })
      .where(eq(users.id, idOf(world.asker)));
    await wait.answer(world.asker, "deny");
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
    expect(await turnsIn(world.giverSessionId)).toBe(2);
    expect(await lastTold()).toMatch(
      /Not done: "Kim" refused a call of the tool "\w+" that it asked about/,
    );
  });

  test("stopped for another reason after a denial, says nothing of that denial", async () => {
    const { id, sessionId, wait } = await parked();
    await wait.answer(world.asker, "deny");
    await db
      .update(turns)
      .set({ deliveryStartedAt: new Date(Date.now() + 1_000) })
      .where(eq(turns.sessionId, sessionId));
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
    expect(await lastTold()).not.toContain("refused");
  });

  test("ends when nobody answered in time, and the giver is told why", async () => {
    const { id, wait } = await parked();
    await wait.lapse();
    await pass();
    expect(await stands(id)).toBe("ended: not_answered");
    const [, told] = await db
      .select({ message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(asc(turns.sequence));
    expect(told?.message).toContain(
      "Not done: nobody allowed or answered what its session asked, in time.",
    );
  });
});

test("a stop of the handed work alone is told to the giver", async () => {
  const { id, sessionId } = await working();
  await terminate(sessionId);
  await pass();
  expect(await stands(id)).toBe("ended: stopped");
  expect(await admissionOf(world.giverSessionId)).toBe("active");
  expect(await turnsIn(world.giverSessionId)).toBe(2);
});
