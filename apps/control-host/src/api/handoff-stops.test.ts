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
import {
  agentWaits,
  createPostgresAgentEmergencyStopStore,
  createPostgresAgentStore,
  createPostgresSessionControl,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createPostgresWorkspaceEmergencyStopStore,
  type Database,
  queueMessages,
  sessions,
  turns,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import { armedWait, type WaitWorld } from "@werft-ai/db/testing/waits";
import { ANSWER_HANDOFF_TOOL, ASK_GIVER_TOOL } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { approvalWait } from "../testing/approval-wait.ts";
import { testCatalog } from "../testing/catalog.ts";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffWorld,
  lookAgain,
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

const statusesIn = async (sessionId: string) =>
  (
    await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence))
  ).map(({ status }) => status);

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

  const HALTS = { "a stop": () => cancelQueued(), "an interrupt": interrupt };
  const HOW = Object.keys(HALTS) as (keyof typeof HALTS)[];
  const says = (message: string) =>
    world.sessions.appendMessage(world.asker, world.giverSessionId, {
      idempotencyKey: randomUUID(),
      body: { message, mode: "enqueue" },
    });
  /** The giver's worker, by what it is handed next. */
  async function worker() {
    const gateway = testWorkerGateway(db, testCatalog());
    // Turns ended by hand left their messages in line.
    const cleared = () =>
      db.delete(queueMessages).where(
        inArray(
          queueMessages.turnId,
          db
            .select({ id: turns.id })
            .from(turns)
            .where(notInArray(turns.status, ["queued", "running"])),
        ),
      );
    await cleared();
    const { worker } = await claimLaunch(db, gateway, world.giverSessionId);
    return async () => {
      await cleared();
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      return input?.message;
    };
  }

  /** One answer came back, not taken yet, and other work goes on. */
  async function bothWays() {
    const back = await handIn(db, world, { title: "The numbers" });
    const going = await handIn(db, world, { title: "The plan" });
    await pass();
    const sessionId = await receiverSessionOf(db, back);
    await endLastTurn(db, sessionId, "completed", { result: "It is 1,204." });
    await storeOf(db).settleEnded(10);
    expect(await stands(back)).toBe("ended: done");
    expect(await stands(going)).toBe("working");
    return { back, going, sessionId };
  }

  test.each(HOW)(
    "%s keeps the answer that came back for the person's next words, once, and says what was not finished",
    async (how) => {
      const { back, going, sessionId } = await bothWays();
      if (how === "a stop") await giverDone();
      else await endLastTurn(db, world.giverSessionId, "running");
      await HALTS[how]();
      if (how === "an interrupt") {
        await db
          .update(turns)
          .set({ status: "interrupted" })
          .where(eq(turns.sessionId, world.giverSessionId));
      }
      for (let n = 0; n < 2; n += 1) await pass();
      expect(await stands(back)).toBe("ended: done");
      expect(await stands(going)).toBe("ended: giver_stopped");
      expect(await statusesIn(world.giverSessionId)).not.toContain("queued");
      // Its work was over: the session is left as any other of the agent's.
      expect(await admissionOf(sessionId)).toBe("active");

      await says("Write the plan yourself.");
      const next = await worker();
      const message = await next();
      expect(message?.split("It is 1,204.")).toHaveLength(2);
      expect(message).toContain("no answer from it will come");
      expect(message).toContain('- "The plan" to');
      expect(message).not.toContain('- "The numbers" to');
      expect(message).toEndWith("Write the plan yourself.");
      expect(await next()).toBe(message);

      await endLastTurn(db, world.giverSessionId, "completed", {
        result: "Written.",
      });
      await pass();
      expect(await statusesIn(world.giverSessionId)).not.toContain("queued");
      await says("Thank you.");
      const later = await next();
      expect(later).toEndWith("Thank you.");
      expect(later).not.toContain("It is 1,204.");
      expect(later).not.toContain("The plan");
    },
  );

  test("a session at rest that is stopped keeps an answer that came back just then too", async () => {
    const { id, sessionId } = await working();
    await endLastTurn(db, sessionId, "completed", { result: "1,204." });
    await storeOf(db).settleEnded(10);
    expect(await cancelQueued()).toMatchObject({ waits: 1 });
    await pass();
    expect(await statusesIn(world.giverSessionId)).toEqual([
      "completed",
      "cancelled",
    ]);
    expect(await stands(id)).toBe("ended: done");
  });

  test("a restart tells the new context neither", async () => {
    const { back } = await bothWays();
    await giverDone();
    await cancelQueued({ restart: true });
    await pass();
    expect((await handoffRow(db, back)).endToldAt).not.toBeNull();
    expect(await turnsIn(world.giverSessionId)).toBe(1);
    await says("Start with the plan.");
    const message = await (await worker())();
    expect(message).toEndWith("Start with the plan.");
    expect(message).not.toContain("It is 1,204.");
    expect(message).not.toContain("no answer from it will come");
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
    const admin = await person(db, world.workspaceId, "owner");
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
    const admin = await person(db, world.workspaceId, "owner");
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
    const admin = await person(db, world.workspaceId, "owner");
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

  const REFUSED = /Not done: .+ refused a call of the tool "\w+"/;

  /** Work denied with its giver's answer in line, not looked at since. */
  async function deniedBeforeAnswer() {
    const { id, sessionId } = await working();
    const wait = await approvalWait(db, sessionId);
    await callTool(db, world, sessionId, ASK_GIVER_TOOL, {
      question: "Gross or net?",
    });
    await pass();
    await callTool(db, world, world.giverSessionId, ANSWER_HANDOFF_TOOL, {
      handoff_id: id,
      answer: "Net.",
    });
    await giverDone();
    await pass();
    expect(await turnsIn(sessionId)).toBe(2);
    await wait.answer(world.asker, "deny");
    await wait.stopped();
    return { id, sessionId };
  }

  test("denied at work with its giver's answer in line: the answer starts no turn, and the giver is told", async () => {
    const { id, sessionId } = await deniedBeforeAnswer();
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
    expect(await lastTold()).toMatch(REFUSED);
    expect(await statusesIn(sessionId)).toEqual(["interrupted", "cancelled"]);
  });

  test("denied while its giver has not answered yet: it ends once its turn did, and the giver is told", async () => {
    const { id, sessionId } = await working();
    const wait = await approvalWait(db, sessionId);
    await callTool(db, world, sessionId, ASK_GIVER_TOOL, {
      question: "Gross or net?",
    });
    await pass();
    expect(await stands(id)).toBe("asking");
    await wait.answer(world.asker, "deny");
    await lookAgain(db);
    await pass();
    expect(await stands(id)).toBe("asking");
    await wait.stopped();
    await lookAgain(db);
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
    expect(await lastTold()).toMatch(REFUSED);
  });

  test("ends as the turn it ran last did, not as the input set aside behind it", async () => {
    const { id, sessionId } = await deniedBeforeAnswer();
    await db
      .update(turns)
      .set({ status: "failed", terminalReason: null })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    await pass();
    expect(await stands(id)).toBe("ended: failed");
  });

  test("denied while a wait of its own is open: the giver is told, and the wait ends", async () => {
    const { id, sessionId, wait } = await parked();
    const waitId = await armedWait(
      db,
      {
        workspaceId: world.workspaceId,
        agentId: world.receiver.agentId,
        releaseId: world.receiver.releaseId,
        sessionId,
        asker: world.asker,
      } as WaitWorld,
      {},
    );
    await wait.answer(world.asker, "deny");
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
    expect(await lastTold()).toMatch(REFUSED);
    const [row] = await db
      .select({ state: agentWaits.state, reason: agentWaits.endReason })
      .from(agentWaits)
      .where(eq(agentWaits.id, waitId));
    expect(row).toEqual({ state: "ended", reason: "place_gone" });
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
