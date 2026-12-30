import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  RequesterAuth,
  SessionId,
  WaitId,
  WebSessionId,
} from "@werft-ai/contracts";
import type { Caller, WaitReading } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionStops,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentWaits, memberships, slackOutbox } from "../schema.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { resumedSession, sendInput } from "../testing/sessions.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
  setWaitBudget,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitPastEnd,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { getWait } from "./wait-store.ts";

// The waits of a session through an emergency stop of its agent, its channel
// or its workspace, made and lifted by the stores the product stops with.

const NOTHING = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };
const STOPPED = { state: "held", heldReason: "emergency_stopped" } as const;
const MERGE = {
  kind: "pr_merged",
  repositoryId: "acme/api",
  pullRequestNumber: 412,
} as const;
const mergeSeen: WaitReading = {
  kind: "happened",
  seen: { kind: "pr_merged", pullRequestNumber: 412 },
  facts: { merged: true },
  baseline: {},
  ignored: [],
};

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  await fixtureSessionThread(db, world.sessionId);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const WHAT = ["agent", "channel", "workspace"] as const;

/** The stop of one of them, and its end. */
async function stopOf(what: (typeof WHAT)[number]) {
  const { asker: principal, workspaceId, agentId } = world;
  const by = { principal, workspaceId, reason: "a leak suspected" };
  if (what === "agent") {
    const store = createPostgresAgentEmergencyStopStore(db);
    return {
      stop: () => store.stop({ ...by, agentId }),
      lift: () => store.reenable({ ...by, agentId }),
    };
  }
  if (what === "workspace") {
    const store = createPostgresWorkspaceEmergencyStopStore(db);
    const actorUserId = idOf(principal);
    return {
      stop: () => store.stop({ ...by, actorUserId }),
      lift: () => store.reenable({ ...by, actorUserId }),
    };
  }
  const store = createPostgresSurfaceBindingStore(db);
  const [binding] = await db
    .select({ id: schema.surfaceBindings.id })
    .from(schema.surfaceBindings);
  if (binding === undefined) throw new Error("no channel");
  const at = { ...by, agentId, bindingId: binding.id };
  return {
    stop: () => store.emergencyStop(at),
    lift: () => store.endEmergencyStop(at),
  };
}

async function stopped(what: (typeof WHAT)[number] = "agent") {
  const { stop } = await stopOf(what);
  expect((await stop()).outcome).toBe("stopped");
}
async function lifted(what: (typeof WHAT)[number] = "agent") {
  const { lift } = await stopOf(what);
  expect(["reenabled", "ended"]).toContain((await lift()).outcome);
}

const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

/** The API's reads of what is due, each of which saw `reading`. */
async function reads(reading: WaitReading = checksSeen()) {
  const store = createPostgresWaitReadStore(db);
  const due = await store.claimDue({ limit: 10, leaseMs: 120_000 });
  for (const wait of due) await store.record(wait, reading);
  return due.length;
}

async function readNow(id: WaitId, reading?: WaitReading) {
  await waitDue(db, id);
  expect(await reads(reading)).toBe(1);
}

const waitOf = async (id: WaitId) => {
  const wait = await getWait(db, world.workspaceId, id);
  if (wait === null) throw new Error("the wait is not there");
  return wait;
};

const wokenTurns = async () =>
  (await turnsOf(db, world.sessionId)).filter(
    ({ requesterAuth }) =>
      (requesterAuth as RequesterAuth | null)?.method === "wait",
  );

async function endLast(...as: [Parameters<typeof endTurn>[3], string?]) {
  const last = (await turnsOf(db, world.sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await endTurn(db, world.sessionId, last.sequence, ...as);
}

/** `by` writes in the session, and the turn that takes it does its work. */
async function goesOn(by: Caller = world.asker) {
  await sendInput(db, by, world.sessionId, "go on");
  await endLast("completed");
}

/** Another owner, signed in on the web as the asker is. */
async function colleague(): Promise<Caller> {
  const caller = await person(db, world.workspaceId, "owner");
  if (caller.actor === undefined) throw new Error("no actor");
  const webSessionId = randomUUID() as WebSessionId;
  return { ...caller, actor: { ...caller.actor, webSessionId } };
}

const leaves = (caller: Caller) =>
  db
    .delete(memberships)
    .where(
      and(
        eq(memberships.workspaceId, world.workspaceId),
        eq(memberships.userId, idOf(caller)),
      ),
    );

const said = () => db.select().from(slackOutbox);

describe.each([...WHAT])("an emergency stop of the %s", (what) => {
  test("holds its waits; turned on again they stay so, until a person writes, and what finished meanwhile wakes one turn", async () => {
    const checks = await armedWait(db, world);
    const merge = await armedWait(db, world, { target: MERGE });
    await stopped(what);
    for (const id of [checks, merge]) {
      expect(await waitOf(id)).toMatchObject({ ...STOPPED, nextCheckAt: null });
    }
    expect(await reads()).toBe(0);
    expect(await wake()).toEqual(NOTHING);
    await lifted(what);
    expect(await reads()).toBe(0);
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(merge)).toMatchObject(STOPPED);

    await sendInput(db, world.asker, world.sessionId, "go on");
    // What the person wrote is done first.
    expect(await wake()).toEqual(NOTHING);
    await endLast("completed");
    expect(await wake()).toEqual({ ...NOTHING, waiting: 2 });
    expect(await waitOf(merge)).toMatchObject({
      state: "waiting",
      heldReason: null,
      heldAt: null,
    });
    await db
      .update(agentWaits)
      .set({ nextCheckAt: new Date(Date.now() + 3_600_000) })
      .where(eq(agentWaits.id, checks));
    expect(await reads(mergeSeen)).toBe(1);
    expect((await wake()).woken).toBe(1);
    expect(await wake()).toEqual(NOTHING);
    expect(await wokenTurns()).toHaveLength(1);
  });

  test("before the wake holds what came in; after it, the woken turn is stopped and the wait held", async () => {
    for (const woken of [false, true]) {
      const id = await armedWait(db, world);
      await readNow(id);
      if (woken) expect((await wake()).woken).toBe(1);
      const before = (await wokenTurns()).length;
      await stopped(what);
      expect(await waitOf(id)).toMatchObject(STOPPED);
      expect(await wake()).toEqual(NOTHING);
      await lifted(what);
      expect(await wake()).toEqual(NOTHING);
      expect(await wokenTurns()).toHaveLength(before);
      const running = (await turnsOf(db, world.sessionId)).filter(
        ({ status }) => ["queued", "running"].includes(status),
      );
      expect(running).toEqual([]);

      await goesOn();
      expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
      expect(await reads()).toBe(1);
      expect((await wake()).woken).toBe(1);
      expect(await wokenTurns()).toHaveLength(before + 1);
      await endLast("completed");
      expect((await wake()).ended).toBe(1);
    }
  });

  test("leaves a wait whose woken turn is done to end as done", async () => {
    const id = await armedWait(db, world);
    await readNow(id);
    await wake();
    await endLast("completed");
    await stopped(what);
    expect((await waitOf(id)).state).toBe("waking");
    await lifted(what);
    expect((await wake()).ended).toBe(1);
    expect((await waitOf(id)).endReason).toBe("done");
  });

  test.each(["stopped", "turned on again"])(
    "past its end date, %s, the wait ends and no one is told",
    async (when) => {
      const id = await armedWait(db, world);
      await stopped(what);
      if (when !== "stopped") await lifted(what);
      const before = await said();
      await waitPastEnd(db, id);
      expect((await wake()).ended).toBe(1);
      // The record keeps why: its time ran out in the stop.
      expect(await waitOf(id)).toMatchObject({
        state: "ended",
        endReason: "expired",
        heldReason: "emergency_stopped",
      });
      expect(await said()).toEqual(before);
      expect(await wokenTurns()).toEqual([]);
    },
  );

  test("a wait armed once it is on again goes on by itself", async () => {
    await stopped(what);
    await lifted(what);
    const id = await armedWait(db, world);
    await readNow(id);
    expect((await wake()).woken).toBe(1);
  });
});

describe("which waits a stop holds", () => {
  test("an agent's or a channel's: not those outside it", async () => {
    const elsewhere = await waitSession(db, world);
    const outside = await armedWait(db, { ...world, sessionId: elsewhere });
    const releaseId = await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
    });
    const other = {
      ...world,
      releaseId,
      agentId: (await releaseAgent(db, releaseId)).agentId as AgentId,
    };
    const others = await armedWait(db, {
      ...other,
      sessionId: await waitSession(db, other),
    });
    const inside = await armedWait(db, world);
    await stopped("channel");
    expect((await waitOf(inside)).state).toBe("held");
    expect((await waitOf(outside)).state).toBe("waiting");
    await stopped("agent");
    expect((await waitOf(outside)).state).toBe("held");
    expect((await waitOf(others)).state).toBe("waiting");
    await stopped("workspace");
    expect((await waitOf(others)).state).toBe("held");
  });

  test("one held already is held for the stop: a budget raised since does not wake it", async () => {
    const id = await armedWait(db, world);
    await setWaitBudget(db, world, 0);
    await readNow(id);
    expect((await wake()).held).toBe(1);
    expect((await waitOf(id)).heldReason).toBe("budget");
    await stopped();
    expect(await waitOf(id)).toMatchObject(STOPPED);
    await lifted();
    await setWaitBudget(db, world, 10);
    expect(await wake()).toEqual(NOTHING);
    await goesOn();
    expect((await wake()).waiting).toBe(1);
  });

  test("one that ended stays ended", async () => {
    const id = await armedWait(db, world);
    await waitPastEnd(db, id);
    await wake();
    await stopped();
    expect(await waitOf(id)).toMatchObject({
      state: "ended",
      heldReason: null,
    });
  });
});

describe("who has a stopped wait go on", () => {
  test("[보안] not someone who may no longer give the agent work; another who may does", async () => {
    const left = await colleague();
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await goesOn(left);
    await leaves(left);
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(id)).toMatchObject(STOPPED);
    await goesOn(await colleague());
    expect((await wake()).waiting).toBe(1);
  });

  test("[보안] not a key no person stands behind", async () => {
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await goesOn();
    await db
      .update(schema.turns)
      .set({ requesterKind: "api_key", requesterId: randomUUID() })
      .where(eq(schema.turns.sequence, 2));
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(id)).toMatchObject(STOPPED);
  });

  test("not a message that only undoes one taken out", async () => {
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await sendInput(db, world.asker, world.sessionId, "undo that one", {
      undoes: 1,
    });
    await endLast("completed");
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(id)).toMatchObject(STOPPED);
    await goesOn();
    expect((await wake()).waiting).toBe(1);
  });

  test("not a message its person took out", async () => {
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await goesOn();
    const { outcome } = await createPostgresSessionStops(db).cancelQueued({
      principal: world.asker,
      sessionId: world.sessionId,
      idempotencyKey: randomUUID(),
      turn: "2",
    });
    expect(outcome).toBe("cancelled");
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(id)).toMatchObject(STOPPED);
    await goesOn();
    expect((await wake()).waiting).toBe(1);
  });

  test("not what a person wrote before the last stop", async () => {
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await goesOn();
    await stopped("workspace");
    await lifted("workspace");
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(id)).toMatchObject(STOPPED);
    await goesOn();
    expect((await wake()).waiting).toBe(1);
  });

  test("a person who resumes the session does, but not by a resume from before the last stop", async () => {
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await resumedSession(db, world.asker, world.sessionId);
    await stopped("workspace");
    await lifted("workspace");
    expect(await wake()).toEqual(NOTHING);
    expect(await waitOf(id)).toMatchObject(STOPPED);
    await resumedSession(db, world.asker, world.sessionId);
    expect((await wake()).waiting).toBe(1);
  });

  test.each([
    ["the platform's retry", "retry"],
    ["a rerun by start_fresh", "rerun"],
    ["a turn that carries a park on", "park"],
  ])(
    "not a message from before that runs again since: %s",
    async (_name, how) => {
      const id = await armedWait(db, world);
      await stopped();
      await lifted();
      await goesOn();
      const [before, again] = await turnsOf(db, world.sessionId);
      if (before === undefined || again === undefined) throw new Error("turns");
      if (how === "park") {
        await db
          .insert(schema.turnContinuations)
          .values({ turnId: again.id, parkedTurnId: before.id });
      } else {
        await db
          .update(schema.turns)
          .set(
            how === "retry"
              ? { prependSkipReason: "retry", prependedTurn: 1 }
              : { resultJson: { operator_decision: { rerun_turn: 2 } } },
          )
          .where(eq(schema.turns.id, how === "retry" ? again.id : before.id));
      }
      expect(await wake()).toEqual(NOTHING);
      expect(await waitOf(id)).toMatchObject(STOPPED);
    },
  );

  test("whoever starts the session's lost turn over does, not whose turn it was", async () => {
    const asker = await colleague();
    const held: { by: Caller; sessionId: SessionId; id: WaitId }[] = [];
    for (const by of [asker, await colleague()]) {
      const sessionId = await waitSession(db, { ...world, asker });
      const place = { sessionId, armedTurnSequence: 1 };
      held.push({ by, sessionId, id: await armedWait(db, world, { place }) });
    }
    await stopped();
    await lifted();
    for (const { by, sessionId } of held) {
      await endTurn(db, sessionId, 1, "outcome_unknown");
      const [lost] = await db
        .update(schema.sessions)
        .set({ admissionState: "recovery_required", status: "failed" })
        .where(eq(schema.sessions.id, sessionId))
        .returning({ revision: schema.sessions.revision });
      const decided = await createPostgresSessionControl(
        db,
      ).decideRecoveryAtomic({
        principal: { ...by, ownerId: asker.ownerId },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: lost?.revision as number,
          reason: "go on",
        },
        now: new Date(),
      });
      expect(decided.outcome).toBe("accepted");
      await endTurn(db, sessionId, 2, "completed");
    }
    await leaves(asker);
    expect((await wake()).waiting).toBe(1);
    const states = held.map(async ({ id }) => (await waitOf(id)).state);
    expect(await Promise.all(states)).toEqual(["held", "waiting"]);
  });

  test("the turn they called may set the same wait again, and it goes on by itself", async () => {
    const id = await armedWait(db, world);
    await stopped();
    await lifted();
    await sendInput(db, world.asker, world.sessionId, "go on");
    await armedWait(db, world, {
      place: { sessionId: world.sessionId, armedTurnSequence: 2 },
    });
    await endLast("completed");
    expect(await waitOf(id)).toMatchObject({
      state: "waiting",
      heldReason: null,
    });
    await readNow(id);
    expect((await wake()).woken).toBe(1);
  });
});
