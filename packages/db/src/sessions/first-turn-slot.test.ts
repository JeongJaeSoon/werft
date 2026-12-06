import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  SEAT_RULES,
  type SeatSettings,
  type SessionCatalog,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { turns, unassignedSessions, workerLaunches } from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const BUDGET = { costUsd: 1_000, tokens: null };
const HOLD_S = SEAT_RULES.slotHoldSec;
const NO_ROOM = "0/1 nodes are available: 1 Insufficient memory.";

type Worker = TestWorker & { sessionId: string };

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function staged() {
  const client = await migratedPGlite();
  close = () => client.close();
  const db: Database = drizzle(client, { schema });
  const plain = testWorkerGateway(db, CATALOG);

  async function ownedBy(sessionId: string, who: string) {
    const owner = queueOwnerKeySchema.parse(who);
    await db
      .update(turns)
      .set({ queueOwner: owner })
      .where(eq(turns.sessionId, sessionId));
    await db
      .update(workerLaunches)
      .set({ queueOwner: owner })
      .where(eq(workerLaunches.sessionId, sessionId));
  }

  /** A session in line with its first turn queued. */
  async function inLine(who: string, waitedS = 30) {
    const { sessionId } = await newPartitionedSession(db, "first-turn");
    await ownedBy(sessionId, who);
    await db
      .update(turns)
      .set({
        queueSince: sql`clock_timestamp() - ${waitedS} * interval '1 second'`,
      })
      .where(eq(turns.sessionId, sessionId));
    return sessionId;
  }

  /** Its launch was reserved `heldS` seconds ago. */
  async function reserved(worker: Worker, heldS: number) {
    await db
      .update(workerLaunches)
      .set({
        slotReservedAt: sql`clock_timestamp() - ${heldS} * interval '1 second'`,
      })
      .where(eq(workerLaunches.executionId, worker.executionId));
  }

  const callers = new Map<string, ReturnType<typeof testCaller>>();
  /** The checkpoint revision each session's next turn ends with. */
  const revisions = new Map<string, number>();

  /** A worker bound to a new session, its first turn queued, never polled. */
  async function fresh(who: string, heldS = 1): Promise<Worker> {
    const caller = testCaller(crypto.randomUUID());
    const worker = await claimedSession(db, plain, caller);
    callers.set(worker.sessionId, caller);
    await ownedBy(worker.sessionId, who);
    await reserved(worker, heldS);
    return worker;
  }

  /**
   * The scheduler's launch for a session in line, and its worker's claim.
   * With `waitedForRoomS`, its resource first waited that long for a node
   * with room, its slot held all along, as the scheduler records it.
   */
  async function launched(
    sessionId: string,
    who: string,
    waitedForRoomS?: number,
  ): Promise<Worker> {
    const { executionId, generation, nonce } = await launchSession(db, {
      sessionId,
    });
    if (waitedForRoomS !== undefined) {
      const ref = { executionId, generation };
      const scheduler = createPostgresSchedulerStore(db, {
        connectForLock: () => Promise.reject(new Error("no pass lock")),
        sessionBudget: BUDGET,
      });
      await scheduler.recordCapacityWait(ref, NO_ROOM);
      await db
        .update(workerLaunches)
        .set({
          capacityWaitSince: sql`clock_timestamp() - ${waitedForRoomS} * interval '1 second'`,
          slotReservedAt: sql`clock_timestamp() - ${waitedForRoomS} * interval '1 second'`,
        })
        .where(eq(workerLaunches.executionId, executionId));
      const wait = await scheduler.recordCapacityWait(ref, NO_ROOM);
      expect(wait?.waitedMs).toBeGreaterThanOrEqual(waitedForRoomS * 1_000);
    }
    const claimed = await plain.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
      },
    );
    await ownedBy(sessionId, who);
    return { sessionId, ...workerOf(claimed, executionId) };
  }

  /** The worker runs the turn it is handed, and another is queued behind. */
  async function ranOneTurn(worker: Worker) {
    const first = await plain.nextInput(worker.principal, worker.scope);
    if (!first.input) throw new Error("no input delivered");
    await turnEnded(worker, first.input.turn_id);
  }

  /** The worker finished the turn it was handed; another is queued. */
  async function turnEnded(worker: Worker, turnId: string) {
    const revision = revisions.get(worker.sessionId) ?? 0;
    revisions.set(worker.sessionId, revision + 1);
    await plain.finalize(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      finalize_key: `${worker.scope.attempt_id}:${turnId}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: {
        revision,
        manifest_ref: `manifests/${worker.sessionId}/${revision}`,
        manifest_sha256: createHash("sha256")
          .update(`${worker.sessionId}/${revision}`)
          .digest("hex"),
      },
    });
    const [turn] = await db
      .select({ owner: turns.queueOwner })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId));
    const caller = callers.get(worker.sessionId);
    if (!caller) throw new Error("not a session this stage opened");
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: caller,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "second input",
      limits: LIMITS,
    });
    if (appended.outcome !== "accepted") throw new Error(appended.outcome);
    if (turn?.owner) await ownedBy(worker.sessionId, turn.owner);
  }

  async function gone(worker: Worker) {
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
  }

  /** The worker asks for its next turn, its slot judged with `seats`. */
  const poll = (
    worker: Worker,
    slotLimit: number,
    over: Partial<SeatSettings> = {},
  ) =>
    testWorkerGateway(db, CATALOG, {
      options: {
        sessionBudget: BUDGET,
        leaseTtlMs: 60_000,
        sleep: async () => {},
        seats: {
          slotLimit,
          ownerSharePercent: SEAT_RULES.ownerSharePercent,
          slotHoldSec: SEAT_RULES.slotHoldSec,
          longSharePercent: SEAT_RULES.longSharePercent,
          longTurnSec: SEAT_RULES.longTurnSec,
          longSessionSec: SEAT_RULES.longSessionSec,
          ...over,
        },
      },
    }).nextInput(worker.principal, worker.scope);

  return { db, fresh, gone, inLine, launched, poll, ranOneTurn, turnEnded };
}

/**
 * A worker that has just started asks for its first turn while others wait
 * for its slot. It ran nothing yet, so there is no turn's end to give the
 * slot back at: whatever the hold time and however long it took to start,
 * it is handed its turn.
 */
describe("a worker's first turn on the slot it was launched for", () => {
  const NO_HOLD = { slotHoldSec: 0 };

  test("one slot, no hold time, two owners: the slot one owner gave at its turn's end runs the other owner's turn, and comes round", async () => {
    const s = await staged();
    const a = await s.fresh("user:a");
    await s.ranOneTurn(a);
    const waiting = await s.inLine("user:b");

    // No hold time: every turn's end competes again, and `b` is ahead.
    expect((await s.poll(a, 1, NO_HOLD)).draining).toBe(true);
    await s.gone(a);

    const b = await s.launched(waiting, "user:b");
    const first = await s.poll(b, 1, NO_HOLD);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);

  test("one slot, no hold time, one owner with two sessions: the second session's worker is handed its first turn", async () => {
    const s = await staged();
    const worker = await s.fresh("user:a");
    await s.inLine("user:a");
    const first = await s.poll(worker, 1, NO_HOLD);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);

  test("two slots, no hold time, three owners: a new worker is handed its first turn", async () => {
    const s = await staged();
    const busy = await s.fresh("user:a");
    expect((await s.poll(busy, 2)).input?.message).toBe("first input");
    const worker = await s.fresh("user:b");
    await s.inLine("user:c");
    const first = await s.poll(worker, 2, NO_HOLD);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);

  test("the default hold time: a worker that started inside it is handed its first turn", async () => {
    const s = await staged();
    const worker = await s.fresh("user:a", 2);
    await s.inLine("user:b");
    const first = await s.poll(worker, 1);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);

  test("the default hold time: a worker whose launch took longer than it is still handed its first turn", async () => {
    const s = await staged();
    const worker = await s.fresh("user:a", HOLD_S + 1);
    await s.inLine("user:b");
    const first = await s.poll(worker, 1);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);

  test("the default hold time: a worker whose launch waited a day for a node with room is handed its first turn, with another owner in line", async () => {
    const s = await staged();
    const waited = await s.inLine("user:a", 24 * 60 * 60);
    await s.inLine("user:b");
    const worker = await s.launched(waited, "user:a", 24 * 60 * 60);
    const first = await s.poll(worker, 1);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);

  test("the default hold time: the second worker of an owner past its share is handed its first turn", async () => {
    const s = await staged();
    const busy = await s.fresh("user:a");
    expect((await s.poll(busy, 2)).input?.message).toBe("first input");
    const worker = await s.fresh("user:a");
    await s.inLine("user:b");
    const first = await s.poll(worker, 2);
    expect(first.draining).toBeUndefined();
    expect(first.input?.message).toBe("first input");
  }, 60_000);
});

/**
 * A session's launch waited fifteen minutes for a node with room and gave
 * its slot back, as the scheduler does; the session is in line again.
 */
async function gaveSlotBackForRoom(db: Database, sessionId: string) {
  const { executionId, generation } = await launchSession(db, { sessionId });
  const ref = { executionId, generation };
  const scheduler = createPostgresSchedulerStore(db, {
    connectForLock: () => Promise.reject(new Error("no pass lock")),
    sessionBudget: BUDGET,
  });
  await scheduler.recordCapacityWait(ref, NO_ROOM);
  await db
    .update(workerLaunches)
    .set({ capacityWaitSince: sql`clock_timestamp() - interval '16 minutes'` })
    .where(eq(workerLaunches.executionId, executionId));
  expect(await scheduler.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(true);
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId,
    now: new Date(),
  });
  const [signal] = await db
    .select({ id: unassignedSessions.sessionId })
    .from(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, sessionId));
  expect(signal?.id).toBe(sessionId);
}

describe("a turn's end with a session in line whose last launch gave its slot back for room", () => {
  test("one slot, the default hold time: a turn every five minutes, the slot is not handed to it until fifteen minutes after its return, then it is", async () => {
    const s = await staged();
    const stuck = await s.inLine("user:b");
    await gaveSlotBackForRoom(s.db, stuck);
    const worker = await s.fresh("user:a", HOLD_S + 1);
    let handed = await s.poll(worker, 1);
    const handedAt: number[] = [];
    for (let round = 0; round < 96; round += 1) {
      if (!handed.input) throw new Error(`round ${round}: nothing handed`);
      await s.turnEnded(worker, handed.input.turn_id);
      handed = await s.poll(worker, 1);
      if (handed.draining) {
        handedAt.push(round);
        break;
      }
      await s.db
        .update(workerLaunches)
        .set({
          slotReleasedAt: sql`${workerLaunches.slotReleasedAt} - interval '5 minutes 1 second'`,
        })
        .where(eq(workerLaunches.sessionId, stuck));
    }
    // Rounds 0, 1 and 2 came 0, 5 and 10 minutes after its return.
    expect(handedAt).toEqual([3]);
    // It waits in line with its input queued for the slot it was handed.
    const [signal] = await s.db
      .select({ id: unassignedSessions.sessionId })
      .from(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, stuck));
    expect(signal?.id).toBe(stuck);
    expect(
      await s.db
        .select({ status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, stuck)),
    ).toEqual([{ status: "queued" }]);
  }, 120_000);

  test("one slot, the default hold time: an ordinary session behind it is handed the slot instead", async () => {
    const s = await staged();
    const stuck = await s.inLine("user:b");
    await gaveSlotBackForRoom(s.db, stuck);
    await s.inLine("user:c");
    const worker = await s.fresh("user:a", HOLD_S + 1);
    const first = await s.poll(worker, 1);
    if (!first.input) throw new Error("no first input");
    await s.turnEnded(worker, first.input.turn_id);
    expect((await s.poll(worker, 1)).draining).toBe(true);
  }, 60_000);
});
