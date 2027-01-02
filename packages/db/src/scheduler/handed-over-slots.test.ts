import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  type ExecutionBackend,
  type ExecutionRef,
  type LaunchIntent,
  type ManagedExecution,
  runScheduler,
  SEAT_RULES,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns, workerLaunches } from "../schema.ts";
import { turnPersonFlags } from "../sessions/queue-keys.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { planLaunchFor, TEST_QUEUE } from "../testing/launches.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";

/*
 * A slot handed over while more workers run than the slot limit: no slot is
 * free, and it is still the waiting person's. Whole passes on the real store.
 */

const DOCKER = "local_docker";
const LIMIT = 2;
const NO_LOGS = { error: () => {}, info: () => {}, warn: () => {} };
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 };

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresSchedulerStore>;
let gateway: ReturnType<typeof testWorkerGateway>;
let running: Map<string, ManagedExecution>;
let launched: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async () => ({ rows: [{ locked: true }] }),
      release: () => undefined,
      on: () => undefined,
      off: () => undefined,
    }),
  });
  running = new Map();
  launched = [];
});

afterEach(async () => {
  await client.close();
});

const runs = (ref: ExecutionRef, sessionId: string | null) => {
  const providerRef = `ctr-${ref.executionId}`;
  running.set(ref.executionId, {
    ...ref,
    current: true,
    providerRef,
    sessionId,
    state: "running",
  });
  return { created: true, providerRef, state: "running" as const };
};

const backend: ExecutionBackend = {
  kind: DOCKER,
  capabilities: () => ({ suspend: false }),
  resolveImage: async (reference) => reference,
  async ensureExecution(intent: LaunchIntent) {
    await intent.issueBootstrapNonce();
    launched.push(intent.sessionId);
    const { executionId, generation } = intent;
    return runs({ executionId, generation }, intent.sessionId);
  },
  async inspect({ executionId }) {
    const found = running.get(executionId);
    return {
      found: found !== undefined,
      observedAt: new Date(),
      providerRef: found?.providerRef ?? null,
      state: found ? "running" : "unknown",
    };
  },
  listManaged: async () => [...running.values()],
  async terminate() {
    throw new Error("nothing here is torn down by the scheduler");
  },
};

const pass = (slotLimit = LIMIT) =>
  runScheduler({
    backend,
    image: "sha256:worker",
    installedIsolation: { standard: true, highest: false },
    logger: NO_LOGS,
    resources: RESOURCES,
    slotLimit,
    store,
    workerIdleSec: async () => 120,
    turnYield: async () => ({
      enabled: false,
      holdSec: SEAT_RULES.slotHoldSec,
    }),
  });

const ago = (seconds: number) =>
  sql`clock_timestamp() - ${seconds} * interval '1 second'`;

/** A worker idle for `idleS` whose session left background work running. */
async function background(idleS: number) {
  const worker = await claimedSession(
    db,
    gateway,
    testCaller(crypto.randomUUID()),
  );
  await gateway.nextInput(worker.principal, worker.scope);
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: "1",
    finalize_key: `${worker.scope.attempt_id}:1`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: null,
  });
  await db
    .update(sessions)
    .set({
      checkpointPendingReason: "background_writer",
      checkpointPendingAttemptId: worker.scope.attempt_id,
    })
    .where(eq(sessions.id, worker.sessionId));
  await db
    .update(turns)
    .set({ endedAt: ago(idleS) })
    .where(eq(turns.sessionId, worker.sessionId));
  await db
    .update(workerLaunches)
    .set({ slotReservedAt: ago(idleS + 600) })
    .where(eq(workerLaunches.executionId, worker.executionId));
  const ref = { executionId: worker.executionId, generation: 1 };
  runs(ref, worker.sessionId);
  return { ...worker, ref };
}
type Worker = Awaited<ReturnType<typeof background>>;

/** `count` of them, the first idle the longest. */
async function backgrounds(count: number): Promise<Worker[]> {
  const workers: Worker[] = [];
  for (let i = 0; i < count; i += 1) {
    workers.push(await background(3_600 - i * 60));
  }
  return workers;
}

/** A session in line, a person waiting on it or a key's that nobody does. */
async function inLine(who: "person" | "key", waitedS = 60) {
  const { sessionId } = await newPartitionedSession(db, "handed-over");
  const requester =
    who === "person"
      ? {
          requesterKind: "user",
          requesterAuth: { method: "web_session" as const },
        }
      : {
          requesterKind: "api_key",
          requesterAuth: { method: "api_key" as const },
        };
  await db
    .update(turns)
    .set({
      queueOwner: queueOwnerKeySchema.parse(
        who === "person" ? `user:${sessionId}` : "agent:key",
      ),
      queueSince: ago(waitedS),
      ...requester,
      ...turnPersonFlags({ ...requester, handedOn: false }),
    })
    .where(eq(turns.sessionId, sessionId));
  await planLaunchFor(db, sessionId);
  return sessionId;
}

async function gone(worker: Worker) {
  running.delete(worker.executionId);
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
}

/** The worker reads the ask on its poll, and goes. */
async function handsOver(worker: Worker) {
  const told = await gateway.nextInput(worker.principal, worker.scope);
  expect(told.stop_background).toBe(true);
  await gone(worker);
}

const held = async () =>
  (
    await db
      .select({ id: workerLaunches.executionId })
      .from(workerLaunches)
      .where(isNull(workerLaunches.slotReleasedAt))
  ).length;

const reserve = (sessionId: string, takesHandedOver: boolean) =>
  store.reserveLaunch({
    backend: DOCKER,
    image: "sha256:worker",
    now: new Date(),
    queue: TEST_QUEUE,
    resources: RESOURCES,
    sessionId,
    slotLimit: LIMIT,
    takesHandedOver,
  });

describe("a seat handover with more running than the slot limit", () => {
  for (const over of [0, 1, 2, 3]) {
    test(`${over} over: one person has one worker's background work stopped and takes its slot, and as many run after as before`, async () => {
      const workers = await backgrounds(LIMIT + over);
      const [longest] = workers as [Worker];
      const person = await inLine("person");
      const before = await held();

      expect((await pass()).seatHandoversAsked).toEqual([longest.ref]);
      await handsOver(longest);
      const next = await pass();

      expect(launched).toEqual([person]);
      expect(next.seatHandoversAsked).toEqual([]);
      expect((await pass()).seatHandoversAsked).toEqual([]);
      expect(await held()).toBe(before);
    }, 60_000);
  }

  test("two people have two stopped, each slot is one's, and one still on its way asks nobody else", async () => {
    const [first, second] = (await backgrounds(5)) as [Worker, Worker];
    const people = [await inLine("person", 90), await inLine("person", 60)];

    expect((await pass()).seatHandoversAsked).toEqual([first.ref, second.ref]);
    await handsOver(first);
    expect((await pass()).seatHandoversAsked).toEqual([]);
    expect(launched).toEqual(people.slice(0, 1));
    await handsOver(second);
    expect((await pass()).seatHandoversAsked).toEqual([]);

    expect(launched).toEqual(people);
    expect(await held()).toBe(5);
  }, 60_000);

  test("the workers over the limit go for good: a slot that comes back by itself is nobody's until fewer run than the limit", async () => {
    const workers = (await backgrounds(4)) as [Worker, Worker, Worker, Worker];
    const person = await inLine("person");
    await pass();
    await handsOver(workers[0]);
    await pass();
    expect(launched).toEqual([person]);
    const key = await inLine("key");

    for (const [worker, left] of [
      [workers[1], 3],
      [workers[2], 2],
    ] as const) {
      await gone(worker);
      await pass();
      expect(await held()).toBe(left);
    }
    await gone(workers[3]);
    await pass();

    expect(launched).toEqual([person, key]);
    expect(await held()).toBe(LIMIT);
  }, 60_000);

  test("a session nobody waits on does not take it, however far ahead in line, nor does a person once the time it is kept for is over", async () => {
    const [longest] = (await backgrounds(4)) as [Worker];
    const key = await inLine("key", 3_600);
    const person = await inLine("person");
    await pass();
    await handsOver(longest);
    await db
      .update(turns)
      .set({ queueSince: ago(0) })
      .where(eq(turns.sessionId, person));

    await pass(0);
    expect(launched).toEqual([]);
    await db
      .update(workerLaunches)
      .set({ slotReleasedAt: ago(SEAT_RULES.yieldEntrustMs / 1_000 + 5) })
      .where(eq(workerLaunches.executionId, longest.executionId));
    await pass();
    expect(launched).toEqual([]);
    await db
      .update(workerLaunches)
      .set({ slotReleasedAt: ago(0) })
      .where(eq(workerLaunches.executionId, longest.executionId));
    await pass();

    expect(launched).toEqual([person]);
    expect(await reserve(key, true)).toBeNull();
  }, 60_000);

  test("a reservation takes one only when it asks to, and each is taken once", async () => {
    const workers = (await backgrounds(4)) as [Worker, Worker];
    const sessionsInLine = [
      await inLine("person"),
      await inLine("person"),
      await inLine("person"),
    ] as const;
    await pass();
    for (const worker of workers.slice(0, 2)) await handsOver(worker);
    const left = async () =>
      (await store.inspectDemand({ limit: 1 })).handedOverLeft;
    expect(await left()).toBe(2);

    expect(await reserve(sessionsInLine[0], false)).toBeNull();
    expect(await reserve(sessionsInLine[0], true)).not.toBeNull();
    expect(await left()).toBe(1);
    expect(await reserve(sessionsInLine[1], true)).not.toBeNull();
    expect(await left()).toBe(0);
    expect(await reserve(sessionsInLine[2], true)).toBeNull();
  }, 60_000);
});
