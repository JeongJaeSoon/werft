import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TURN_SLOT_YIELDED_REASON } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  type LaunchIntent,
  type ManagedExecution,
  planLaunches,
  runScheduler,
  type SchedulerStore,
  type TerminateExecutionResult,
  writeLaunchPlans,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle as drizzleNode } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { createPostgresSchedulerStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { newTurnQueue } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { planLaunchFor } from "../testing/launches.ts";

/** Records the order sessions were launched in; every launch comes up. */
class RecordingBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  readonly running = new Map<string, ManagedExecution>();
  readonly launched: string[] = [];

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string): Promise<string> {
    return reference;
  }

  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    await intent.issueBootstrapNonce();
    const providerRef = `ctr-${intent.executionId}`;
    if (!this.running.has(intent.executionId)) {
      this.launched.push(intent.sessionId);
    }
    this.running.set(intent.executionId, {
      current: true,
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef,
      sessionId: intent.sessionId,
      state: "running",
    });
    return { created: true, providerRef, state: "running" };
  }

  async inspect(ref: ExecutionRef): Promise<ExecutionObservation> {
    const found = this.running.get(ref.executionId);
    return {
      found: found !== undefined,
      observedAt: new Date(),
      providerRef: found?.providerRef ?? null,
      state: found ? "running" : "unknown",
    };
  }

  async listManaged(): Promise<ManagedExecution[]> {
    return [...this.running.values()];
  }

  async terminate(ref: ExecutionRef): Promise<TerminateExecutionResult> {
    const found = this.running.get(ref.executionId);
    if (!found) return { outcome: "absent" };
    this.running.delete(ref.executionId);
    return { outcome: "terminated", providerRef: found.providerRef };
  }
}

const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 };
const NO_LOGS = { error: () => {}, info: () => {}, warn: () => {} };
const INSTALLED = { standard: true, highest: false };

/**
 * Several owners with several turns each, on a real store: the sessions a
 * scheduler pass launches, in the order it launches them, are the ones
 * `planLaunches` orders from the facts the store reads.
 */
function scenario(
  open: () => Promise<{ db: Database; store: SchedulerStore }>,
) {
  return async () => {
    const { db, store } = await open();
    const T0 = Date.now() - 3_600_000;
    const at = (seconds: number) => new Date(T0 + seconds * 1_000);
    const batchKey = queueSourceKeySchema.parse(`key:${crypto.randomUUID()}`);
    const names = new Map<string, string>();

    async function session(name: string) {
      const id = crypto.randomUUID();
      names.set(id, name);
      await db.insert(sessions).values({
        id,
        ownerId: "launch-order",
        repoUrl: "https://example.invalid/repo.git",
        branch: `session/${id}`,
      });
      return id;
    }

    async function waiting(
      name: string,
      who: string,
      sinceS: number,
      extra: { source?: string; createdS?: number } = {},
    ) {
      const id = await session(name);
      await db.insert(turns).values({
        sessionId: id,
        sequence: 1,
        message: name,
        status: "queued",
        createdAt: at(extra.createdS ?? sinceS),
        queueOwner: queueOwnerKeySchema.parse(who),
        queueSource: queueSourceKeySchema.parse(extra.source ?? "chat"),
        queueSince: at(sinceS),
      });
      await db.insert(unassignedSessions).values({ sessionId: id });
    }

    /** A person's turn as input writes it: its keys and its time are the store's. */
    async function asked(name: string, userId: string) {
      const id = await session(name);
      const queue = await newTurnQueue(db, {
        requesterKind: "user",
        requesterId: userId,
        sessionId: id,
      });
      // A time taken when the keys are read, not when the row is written,
      // lands before the write begins; PGlite's clock is too coarse to tell
      // the two apart without a gap.
      await Bun.sleep(20);
      await db.insert(turns).values({
        sessionId: id,
        sequence: 1,
        message: name,
        status: "queued",
        requesterKind: "user",
        requesterId: userId,
        ...queue,
      });
      await db.insert(unassignedSessions).values({ sessionId: id });
      // Compared in SQL: read back into a Date both times lose their
      // microseconds and an app-clock time could look equal.
      const [row] = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          SELECT ${turns.queueOwner} AS queue_owner,
            ${turns.queueSource} AS queue_source,
            ${turns.queueSince} IS NOT NULL AS since_set,
            ${turns.queueSince} >= ${turns.createdAt} AS since_from_db_clock
          FROM ${turns}
          WHERE ${turns.sessionId} = ${id}
        `),
      );
      return row;
    }

    // A batch whose turns joined the line in the opposite order they were
    // created in, and which gave a slot back at 30 s.
    await waiting("b1", "agent:batch", 0, { source: batchKey, createdS: 2 });
    await waiting("b2", "agent:batch", 1, { source: batchKey, createdS: 1 });
    await waiting("b3", "agent:batch", 2, { source: batchKey, createdS: 0 });
    await db.insert(workerLaunches).values({
      backend: "local_docker",
      executionId: `exec-${crypto.randomUUID()}`,
      generation: 1,
      queueOwner: queueOwnerKeySchema.parse("agent:batch"),
      queueSource: batchKey,
      slotReservedAt: at(-60),
      slotReleasedAt: at(30),
    });
    await waiting("o1", "agent:other", 10);
    await waiting("o2", "agent:other", 15);
    // A person who came 60 s after the batch's first turn.
    await waiting("p1", "user:alice", 60);
    await waiting("p2", "user:alice", 70);

    const backend = new RecordingBackend();
    const pass = async (slotLimit: number) => {
      // The line is the sessions that have a plan, as the pass will find it.
      await writeLaunchPlans({ store, installed: INSTALLED, logger: NO_LOGS });
      const facts = await store.inspectDemand({ limit: slotLimit });
      const { launches: planned } = planLaunches({
        seats: slotLimit - facts.activeExecutionCount,
        slotLimit,
        owners: facts.owners,
        waiting: facts.waiting,
      });
      const before = backend.launched.length;
      await runScheduler({
        backend,
        image: "worker:test",
        installedIsolation: INSTALLED,
        logger: NO_LOGS,
        resources: RESOURCES,
        slotLimit,
        store,
      });
      const launched = backend.launched.slice(before);
      expect(launched).toEqual(planned.map((p) => p.sessionId));
      return launched.map((id) => names.get(id));
    };

    // Everyone runs none. The person's line counts 120 s earlier; the
    // batch is in line from when it gave its slot back, not from 0 s.
    expect(await pass(3)).toEqual(["p1", "o1", "b1"]);

    const after = await store.inspectDemand({ limit: 10 });
    expect(
      after.owners
        .map((o): unknown[] => [o.owner, o.running, o.releasedAt, o.lastSource])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ["agent:batch", 1, at(30), batchKey],
      ["agent:other", 1, null, "chat"],
      ["user:alice", 1, null, "chat"],
    ]);

    // A person whose turn input just wrote, in line from the database's
    // clock: the turn is stamped later than the statement that wrote it began.
    expect(await asked("l1", "late")).toEqual({
      queue_owner: "user:late",
      queue_source: "chat",
      since_set: true,
      since_from_db_clock: true,
    });
    // An owner that runs nothing goes before everyone running one, however
    // late it came.
    expect(await pass(6)).toEqual(["l1", "p2", "o2"]);
  };
}

/**
 * Two conditions the line's facts hang on. A waiting session is read by its
 * first queued turn, not by one that already ended; an owner runs only the
 * launches that still hold their slot, not the ones that gave it back.
 */
function lineConditions(
  open: () => Promise<{ db: Database; store: SchedulerStore }>,
) {
  return async () => {
    const { db, store } = await open();
    const owner = (who: string) => queueOwnerKeySchema.parse(who);
    const chat = queueSourceKeySchema.parse("chat");
    const session = async () => {
      const id = crypto.randomUUID();
      await db.insert(sessions).values({
        id,
        ownerId: "line-conditions",
        repoUrl: "https://example.invalid/repo.git",
        branch: `session/${id}`,
      });
      return id;
    };

    // In line: its first turn ended under one owner, its second is queued
    // for another.
    const waits = await session();
    await db.insert(turns).values([
      {
        sessionId: waits,
        sequence: 1,
        message: "ended",
        status: "completed",
        queueOwner: owner("agent:ended"),
        queueSource: chat,
      },
      {
        sessionId: waits,
        sequence: 2,
        message: "queued",
        status: "queued",
        queueOwner: owner("agent:queued"),
        queueSource: chat,
      },
    ]);
    await db.insert(unassignedSessions).values({ sessionId: waits });
    await planLaunchFor(db, waits);

    // Running: three launches that gave their slot back, and the one that
    // holds it now.
    const runs = await session();
    await db.insert(turns).values({
      sessionId: runs,
      sequence: 1,
      message: "running",
      status: "running",
      queueOwner: owner("agent:runs"),
      queueSource: chat,
    });
    for (const generation of [1, 2, 3, 4]) {
      await db.insert(workerLaunches).values({
        backend: "local_docker",
        executionId: `exec-${crypto.randomUUID()}`,
        generation,
        sessionId: runs,
        queueOwner: owner("agent:runs"),
        queueSource: chat,
        slotReservedAt: new Date(Date.now() - 60_000 * (5 - generation)),
        slotReleasedAt:
          generation === 4
            ? null
            : new Date(Date.now() - 60_000 * (4 - generation)),
      });
    }

    const facts = await store.inspectDemand({ limit: 10 });
    expect(facts.waiting.map((w): unknown[] => [w.sessionId, w.owner])).toEqual(
      [[waits, "agent:queued"]],
    );
    expect(
      facts.owners
        .map((o): unknown[] => [o.owner, o.running])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ["agent:queued", 0],
      ["agent:runs", 1],
    ]);
    expect(facts.activeExecutionCount).toBe(1);
  };
}

/**
 * One owner's source holds new long work first in line, a session back to
 * carry a yielded turn on, and a short session last. A slot more each pass:
 * the passes launch the short session, the one coming back, then the long
 * work, as `planLaunches` orders what the store reads. With the short
 * session gone, a read of one keeps the session coming back.
 */
function returnOrder(
  open: () => Promise<{ db: Database; store: SchedulerStore }>,
) {
  return async () => {
    const { db, store } = await open();
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1_000);
    const queue = (waitedS: number) => ({
      queueOwner: queueOwnerKeySchema.parse("agent:one"),
      queueSource: queueSourceKeySchema.parse("chat"),
      queueSince: ago(waitedS),
    });
    const names = new Map<string, string>();
    const session = async (name: string) => {
      const id = crypto.randomUUID();
      names.set(id, name);
      await db.insert(sessions).values({
        id,
        ownerId: "return-order",
        repoUrl: "https://example.invalid/repo.git",
        branch: `session/${id}`,
      });
      await db.insert(unassignedSessions).values({ sessionId: id });
      return id;
    };
    const ran = { startedAt: ago(40 * 60), endedAt: ago(120) };

    const long = await session("long");
    await db.insert(turns).values([
      {
        sessionId: long,
        sequence: 1,
        message: "ran long",
        status: "completed",
        ...ran,
      },
      {
        sessionId: long,
        sequence: 2,
        message: "next",
        status: "queued",
        ...queue(600),
      },
    ]);
    const back = await session("back");
    await db.insert(turns).values([
      {
        sessionId: back,
        sequence: 1,
        message: "yielded",
        status: "interrupted",
        terminalReason: TURN_SLOT_YIELDED_REASON,
        ...ran,
      },
      {
        sessionId: back,
        sequence: 2,
        message: "carry on",
        status: "queued",
        requesterAuth: { carried_from: { turn: "1", reason: "boundary_stop" } },
        ...queue(300),
      },
    ]);
    const short = await session("short");
    await db.insert(turns).values({
      sessionId: short,
      sequence: 1,
      message: "short",
      status: "queued",
      ...queue(10),
    });

    const backend = new RecordingBackend();
    const pass = async (slotLimit: number) => {
      await writeLaunchPlans({ store, installed: INSTALLED, logger: NO_LOGS });
      const facts = await store.inspectDemand({ limit: slotLimit });
      const { launches: planned } = planLaunches({
        seats: slotLimit - facts.activeExecutionCount,
        slotLimit,
        owners: facts.owners,
        waiting: facts.waiting,
      });
      const before = backend.launched.length;
      await runScheduler({
        backend,
        image: "worker:test",
        installedIsolation: INSTALLED,
        logger: NO_LOGS,
        resources: RESOURCES,
        slotLimit,
        store,
      });
      const launched = backend.launched.slice(before);
      expect(launched).toEqual(planned.map((p) => p.sessionId));
      return launched.map((id) => names.get(id));
    };

    expect(await pass(1)).toEqual(["short"]);
    const one = await store.inspectDemand({ limit: 1 });
    expect(one.waiting.map((waits) => names.get(waits.sessionId))).toEqual([
      "back",
    ]);
    expect(one.truncated).toBe(true);
    expect(await pass(2)).toEqual(["back"]);
    expect(await pass(3)).toEqual(["long"]);
  };
}

describe("launch order on PGlite", () => {
  test(
    "a session back to carry a yielded turn on is launched after the short session and ahead of new long work that got in line first",
    returnOrder(async () => {
      const client = await migratedPGlite();
      const db = drizzlePglite(client, { schema });
      const store = createPostgresSchedulerStore(db, {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: async () => ({
          query: async (text: string) => {
            const result = await client.query<Record<string, unknown>>(text);
            return { rows: result.rows };
          },
          release: () => undefined,
          on: () => undefined,
          off: () => undefined,
        }),
      });
      return { db, store };
    }),
    30_000,
  );

  test(
    "the line reads a waiting session's owner from its first queued turn and counts only launches that hold their slot",
    lineConditions(async () => {
      const client = await migratedPGlite();
      const db = drizzlePglite(client, { schema });
      const store = createPostgresSchedulerStore(db, {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: async () => {
          throw new Error("not used");
        },
      });
      return { db, store };
    }),
    30_000,
  );

  test(
    "a scheduler pass launches several owners' turns in the order planLaunches gives",
    scenario(async () => {
      const client = await migratedPGlite();
      const db = drizzlePglite(client, { schema });
      const store = createPostgresSchedulerStore(db, {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: async () => ({
          query: async (text: string) => {
            const result = await client.query<Record<string, unknown>>(text);
            return { rows: result.rows };
          },
          release: () => undefined,
          on: () => undefined,
          off: () => undefined,
        }),
      });
      return { db, store };
    }),
    30_000,
  );
});

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("launch order on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "launch_order_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("the line reads a waiting session's owner from its first queued turn and counts only launches that hold their slot (PostgreSQL)", async () => {
    // A database of its own: the scenario below counts every row it finds.
    const own = await createTempDatabase({ prefix: "line_conditions_it" });
    const ownPool = new Pool({ connectionString: own.url, max: 4 });
    try {
      await lineConditions(async () => {
        const db = drizzleNode(ownPool, { schema });
        const store = createPostgresSchedulerStore(db, {
          sessionBudget: { costUsd: 1_000, tokens: null },
          connectForLock: () => ownPool.connect(),
        });
        return { db, store };
      })();
    } finally {
      await ownPool.end();
      await own.drop();
    }
  }, 60_000);

  test("a session back to carry a yielded turn on is launched after the short session and ahead of new long work that got in line first (PostgreSQL)", async () => {
    // A database of its own: the passes launch every session they find.
    const own = await createTempDatabase({ prefix: "return_order_it" });
    const ownPool = new Pool({ connectionString: own.url, max: 4 });
    try {
      await returnOrder(async () => {
        const db = drizzleNode(ownPool, { schema });
        const store = createPostgresSchedulerStore(db, {
          sessionBudget: { costUsd: 1_000, tokens: null },
          connectForLock: () => ownPool.connect(),
        });
        return { db, store };
      })();
    } finally {
      await ownPool.end();
      await own.drop();
    }
  }, 60_000);

  test(
    "a scheduler pass launches several owners' turns in the order planLaunches gives (PostgreSQL)",
    scenario(async () => {
      const db = drizzleNode(pool, { schema });
      const store = createPostgresSchedulerStore(db, {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: () => pool.connect(),
      });
      return { db, store };
    }),
    60_000,
  );
});
