import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSchedulerStore } from "../index.ts";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import * as schema from "../schema.ts";
import {
  executions,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import {
  confirmExecutionGone,
  insertUnreservedLaunch,
  TEST_QUEUE,
} from "../testing/launches.ts";
import { migrationsThrough } from "../testing/migrations-through.ts";
import { WARM_UNASSIGNED_GENERATION } from "./warm-launches.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
const NOW = new Date("2026-09-22T00:00:00Z");
const BACKEND = "local_docker";
const SPEC = {
  image: "sha256:worker",
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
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
});

afterEach(async () => {
  await client.close();
});

async function insertUnassigned(): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/repo.git",
    branch: `session/${id}`,
  });
  await db.insert(unassignedSessions).values({ sessionId: id });
  return id;
}

const reserveWarm = (over: { warmSeats?: number; slotLimit?: number } = {}) =>
  store.reserveWarm({
    ...SPEC,
    backend: BACKEND,
    now: NOW,
    warmSeats: 1,
    slotLimit: 10,
    ...over,
  });

const reserveFor = (sessionId: string, slotLimit = 10) =>
  store.reserveLaunch({
    ...SPEC,
    backend: BACKEND,
    now: NOW,
    queue: TEST_QUEUE,
    sessionId,
    slotLimit,
  });

const refOf = (executionId: string) => ({
  executionId,
  generation: WARM_UNASSIGNED_GENERATION,
});

async function reservedWarm(over?: Parameters<typeof reserveWarm>[0]) {
  const launch = await reserveWarm(over);
  if (!launch) throw new Error("no warm launch reserved");
  return launch;
}

/** What a later step does when it gives a launch to a session. */
async function giveTo(executionId: string, sessionId: string) {
  await db
    .update(executions)
    .set({ sessionId, generation: 1 })
    .where(eq(executions.id, executionId));
  await db
    .update(workerLaunches)
    .set({ sessionId, generation: 1, warmGivenAt: NOW })
    .where(eq(workerLaunches.executionId, executionId));
}

describe("a warm launch is not an execution slot", () => {
  test("with a warm launch standing, session launches still reserve up to the slot limit", async () => {
    await reservedWarm({ slotLimit: 2 });
    const [a, b, c] = [
      await insertUnassigned(),
      await insertUnassigned(),
      await insertUnassigned(),
    ];

    expect(await reserveFor(a, 2)).not.toBeNull();
    expect(await reserveFor(b, 2)).not.toBeNull();
    expect(await reserveFor(c, 2)).toBeNull();
    expect(
      (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
    ).toBe(2);
  });

  test("a warm launch given a session holds a slot like any launch", async () => {
    const warm = await reservedWarm();
    const session = await insertUnassigned();
    await giveTo(warm.executionId, session);

    expect(
      (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
    ).toBe(1);
    expect(await reserveFor(await insertUnassigned(), 1)).toBeNull();
  });
});

describe("reserveWarm", () => {
  test("holds a launch row with no session and takes no session of the line", async () => {
    const launch = await reservedWarm();

    expect(launch.executionId).toMatch(/^exec-[0-9a-f-]{36}$/);
    const [row] = await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, launch.executionId));
    expect(row).toMatchObject({
      generation: WARM_UNASSIGNED_GENERATION,
      image: SPEC.image,
      nonceHash: null,
      sessionId: null,
      slotReleasedAt: null,
      warm: true,
    });
    const [execution] = await db
      .select()
      .from(executions)
      .where(eq(executions.id, launch.executionId));
    expect(execution).toMatchObject({
      desiredState: "running",
      generation: WARM_UNASSIGNED_GENERATION,
      launchOperationId: launch.operationId,
      observedState: "pending",
      sessionId: null,
    });
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(await db.select().from(unassignedSessions)).toHaveLength(0);
  });

  test("is refused while a session that could launch is in line", async () => {
    const waiting = await insertUnassigned();

    expect(await reserveWarm()).toBeNull();

    // Launched, the session is no longer waiting for a seat.
    await reserveFor(waiting);
    expect(await reserveWarm()).not.toBeNull();
  });

  test("is refused past the warm seats, and with none", async () => {
    expect(await reserveWarm({ warmSeats: 0 })).toBeNull();
    expect(await reserveWarm({ warmSeats: 1 })).not.toBeNull();
    expect(await reserveWarm({ warmSeats: 1 })).toBeNull();
    expect(await reserveWarm({ warmSeats: 2 })).not.toBeNull();
  });

  test("is refused while no execution slot is free, and a session's launch cannot take the one it leaves", async () => {
    const session = await insertUnassigned();
    await reserveFor(session, 1);

    expect(await reserveWarm({ slotLimit: 1 })).toBeNull();
    expect(await reserveWarm({ slotLimit: 2 })).not.toBeNull();
  });
});

describe("retireWarm", () => {
  test("leaves a launch alone once a session was given, and one that is not warm", async () => {
    const warm = await reservedWarm();
    const given = await insertUnassigned();
    await giveTo(warm.executionId, given);
    const ordinary = await reserveFor(await insertUnassigned());
    if (!ordinary) throw new Error("no launch reserved");

    expect(await store.retireWarm(warm.executionId)).toBe(false);
    expect(await store.retireWarm(ordinary.executionId)).toBe(false);
    const rows = await db.select().from(executions);
    expect(rows.map((row) => row.desiredState)).toEqual(["running", "running"]);
  });

  test("asks a launch no session was given to go, once", async () => {
    const warm = await reservedWarm();

    expect(await store.retireWarm(warm.executionId)).toBe(true);
    expect(await store.retireWarm(warm.executionId)).toBe(false);
    expect(await store.warmLaunches(BACKEND)).toEqual({
      ready: 0,
      reserved: 0,
      retiring: 1,
      starting: 0,
    });
  });

  test("a retired launch whose resource is gone gives its slot back and no session stands in line again", async () => {
    const warm = await reservedWarm();
    await store.retireWarm(warm.executionId);

    const gone = await confirmExecutionGone(db, warm.executionId, NOW);

    expect(gone).toMatchObject({ slotReleased: true, sessionReleased: false });
    expect(await store.warmLaunches(BACKEND)).toEqual({
      ready: 0,
      reserved: 0,
      retiring: 0,
      starting: 0,
    });
    expect(await db.select().from(unassignedSessions)).toHaveLength(0);
    expect(await db.select().from(sessions)).toHaveLength(0);
    // The seat is free again.
    expect(await reserveWarm()).not.toBeNull();
  });
});

describe("a warm launch beside the rest of the scheduler", () => {
  test("every answer that names sessions is the same with one standing", async () => {
    const session = await insertUnassigned();
    await reserveFor(session);
    const read = async () => ({
      active: await store.listActiveExecutions(BACKEND),
      background: await store.backgroundWaits(BACKEND),
      demand: await store.inspectDemand({ limit: 10 }),
      idle: await store.idleWorkers(BACKEND),
      known: await store.filterKnown([], BACKEND),
    });
    const before = await read();

    await reservedWarm({ slotLimit: 10 });

    expect(await read()).toEqual(before);
    // It is there, in the part that reads warm launches.
    expect(await store.warmLaunches(BACKEND)).toMatchObject({ reserved: 1 });
  });

  test("a reserved warm launch is in no session's generation count", async () => {
    await reservedWarm();
    const session = await insertUnassigned();
    const first = await reserveFor(session);
    if (!first) throw new Error("no launch reserved");
    await confirmExecutionGone(db, first.executionId, NOW);

    const second = await reserveFor(session);

    expect(first.generation).toBe(1);
    expect(second?.generation).toBe(2);
    const given = await db
      .select({ generation: executions.generation })
      .from(executions)
      .where(eq(executions.sessionId, session));
    expect(given.map((row) => row.generation).sort()).toEqual([1, 2]);
  });
});

describe("the CHECKs on session and generation", () => {
  const launchRow = (over: Partial<typeof workerLaunches.$inferInsert>) => ({
    backend: BACKEND,
    executionId: `exec-${crypto.randomUUID()}`,
    generation: 1,
    ...over,
  });
  const executionRow = (over: Partial<typeof executions.$inferInsert>) => ({
    backend: BACKEND,
    desiredState: "running",
    generation: 1,
    id: `exec-${crypto.randomUUID()}`,
    observedState: "pending",
    ...over,
  });
  // The driver wraps the database's error; the constraint's name is in its cause.
  const refusedBy = async (write: PromiseLike<unknown>): Promise<string> => {
    try {
      await write;
      return "accepted";
    } catch (error) {
      return String((error as { cause?: unknown }).cause ?? error);
    }
  };

  test("a launch for a session at generation 0 is refused", async () => {
    const session = await insertUnassigned();
    expect(
      await refusedBy(
        db
          .insert(workerLaunches)
          .values(launchRow({ generation: 0, sessionId: session })),
      ),
    ).toMatch(/worker_launches_warm_generation_check/);
    expect(
      await refusedBy(
        db
          .insert(executions)
          .values(executionRow({ generation: 0, sessionId: session })),
      ),
    ).toMatch(/executions_session_generation_check/);
  });

  test("a warm launch with a generation is refused, with or without a session", async () => {
    expect(
      await refusedBy(
        db
          .insert(workerLaunches)
          .values(launchRow({ generation: 1, warm: true })),
      ),
    ).toMatch(/worker_launches_warm_generation_check/);
    expect(
      await refusedBy(
        db.insert(executions).values(executionRow({ generation: 1 })),
      ),
    ).toMatch(/executions_session_generation_check/);
  });

  test("a launch with no session that is not warm goes in at a generation past 0", async () => {
    const unreserved = await insertUnreservedLaunch(db, {
      partition: "default",
    });

    expect(unreserved.generation).toBe(1);
    const [row] = await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, unreserved.executionId));
    expect(row).toMatchObject({ sessionId: null, warm: false });
  });

  test("a launch with no session that is not warm at generation 0 or -1 is refused", async () => {
    for (const generation of [0, -1]) {
      expect(
        await refusedBy(
          db.insert(workerLaunches).values(launchRow({ generation })),
        ),
      ).toMatch(/worker_launches_warm_generation_check/);
    }
  });
});

// The front half of the warm launch's states (none → reserved → starting →
// retiring → returned), as the store moves them. A state is read off the
// rows; an action either moves it or is refused.
type WarmState = "none" | "reserved" | "starting" | "retiring" | "returned";
type Action = "issue" | "retire" | "gone";
const TRANSITIONS: Record<
  Exclude<WarmState, "none">,
  Record<Action, WarmState | "refused">
> = {
  reserved: { issue: "starting", retire: "retiring", gone: "returned" },
  starting: { issue: "starting", retire: "retiring", gone: "returned" },
  retiring: { issue: "refused", retire: "refused", gone: "returned" },
  returned: { issue: "refused", retire: "refused", gone: "refused" },
};
const ACTIONS: Action[] = ["issue", "retire", "gone"];

describe("the warm launch state machine", () => {
  async function stateOf(executionId: string): Promise<WarmState> {
    const [row] = await db
      .select({
        desired: executions.desiredState,
        nonce: workerLaunches.nonceHash,
        released: workerLaunches.slotReleasedAt,
      })
      .from(workerLaunches)
      .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
      .where(eq(workerLaunches.executionId, executionId));
    if (!row) return "none";
    if (row.released !== null) return "returned";
    if (row.desired === "terminated") return "retiring";
    return row.nonce === null ? "reserved" : "starting";
  }

  async function perform(
    executionId: string,
    action: Action,
  ): Promise<"moved" | "refused"> {
    if (action === "retire") {
      return (await store.retireWarm(executionId)) ? "moved" : "refused";
    }
    if (action === "gone") {
      const gone = await confirmExecutionGone(db, executionId, NOW);
      return gone.slotReleased ? "moved" : "refused";
    }
    try {
      await store.issueBootstrapNonce(refOf(executionId));
      return "moved";
    } catch {
      return "refused";
    }
  }

  const PATH: Record<Exclude<WarmState, "none">, Action[]> = {
    reserved: [],
    starting: ["issue"],
    retiring: ["retire"],
    returned: ["retire", "gone"],
  };

  test("nothing becomes reserved but by reserveWarm", async () => {
    expect(await stateOf(`exec-${crypto.randomUUID()}`)).toBe("none");
    const launch = await reservedWarm();
    expect(await stateOf(launch.executionId)).toBe("reserved");
  });

  for (const from of Object.keys(TRANSITIONS) as (keyof typeof TRANSITIONS)[]) {
    for (const action of ACTIONS) {
      const to = TRANSITIONS[from][action];
      test(`${from} + ${action} → ${to}`, async () => {
        const launch = await reservedWarm();
        for (const step of PATH[from]) {
          expect(await perform(launch.executionId, step)).toBe("moved");
        }
        expect(await stateOf(launch.executionId)).toBe(from);

        const result = await perform(launch.executionId, action);

        expect(result).toBe(to === "refused" ? "refused" : "moved");
        expect(await stateOf(launch.executionId)).toBe(
          to === "refused" ? from : to,
        );
      });
    }
  }

  test("every state is reachable from none, and the last one has no way out", () => {
    const reached = new Set<WarmState>(["reserved"]);
    for (const state of reached) {
      for (const action of ACTIONS) {
        const next = TRANSITIONS[state as Exclude<WarmState, "none">][action];
        if (next !== "refused") reached.add(next);
      }
    }
    const everyState: WarmState[] = [
      "reserved",
      "retiring",
      "returned",
      "starting",
    ];
    expect([...reached].sort()).toEqual(everyState);
    expect(Object.values(TRANSITIONS.returned)).toEqual([
      "refused",
      "refused",
      "refused",
    ]);
  });
});

describe("0603_warm_launches over the rows an older release wrote", () => {
  const MIGRATION = "0603_warm_launches";
  let old: PGlite;
  let before: string;

  beforeEach(async () => {
    old = new PGlite();
    before = migrationsThrough(MIGRATION, { exclusive: true });
    await migrate(drizzle(old), { migrationsFolder: before });
    // The sessions the rows name are not what is under test.
    await old.exec("SET session_replication_role = replica");
  });

  afterEach(async () => {
    await old.close();
    rmSync(before, { recursive: true, force: true });
  });

  const insertOld = async () => {
    const session = crypto.randomUUID();
    const ids = [1, 2].map(() => `exec-${crypto.randomUUID()}`);
    for (const [at, id] of ids.entries()) {
      await old.query(
        `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
         VALUES ($1, $2, 'local_docker', $3, 'running', 'running')`,
        [id, session, at + 1],
      );
      await old.query(
        `INSERT INTO worker_launches (execution_id, generation, session_id, backend)
         VALUES ($1, $2, $3, 'local_docker')`,
        [id, at + 1, session],
      );
    }
    // A launch for no session, as the claim's partition-head branch serves.
    const bare = `exec-${crypto.randomUUID()}`;
    await old.query(
      `INSERT INTO worker_launches (execution_id, generation, backend)
       VALUES ($1, 1, 'local_docker')`,
      [bare],
    );
    return [...ids, bare];
  };

  const launches = async () =>
    (
      await old.query<{
        execution_id: string;
        generation: number;
        session_id: string | null;
      }>(
        "SELECT execution_id, generation, session_id FROM worker_launches ORDER BY execution_id",
      )
    ).rows;
  /** Only readable once the migration is in. */
  const warmMarks = async () =>
    (
      await old.query<{ execution_id: string; warm: boolean }>(
        "SELECT execution_id, warm FROM worker_launches ORDER BY execution_id",
      )
    ).rows;

  test("every old row is unchanged and not warm, and both CHECKs are in and validated", async () => {
    await insertOld();
    const rowsBefore = await launches();

    await migrate(drizzle(old), { migrationsFolder: MIGRATIONS_FOLDER });

    expect(await launches()).toEqual(rowsBefore);
    expect((await warmMarks()).map((row) => row.warm)).toEqual([
      false,
      false,
      false,
    ]);
    const checks = await old.query<{ conname: string; convalidated: boolean }>(
      `SELECT conname, convalidated FROM pg_constraint
       WHERE conname IN ('executions_session_generation_check',
         'worker_launches_warm_generation_check') ORDER BY conname`,
    );
    expect(checks.rows).toEqual([
      { conname: "executions_session_generation_check", convalidated: true },
      { conname: "worker_launches_warm_generation_check", convalidated: true },
    ]);
  });

  test("an older release's insert still lands after the migration", async () => {
    await migrate(drizzle(old), { migrationsFolder: MIGRATIONS_FOLDER });
    const [id] = await insertOld();

    const landed = (await warmMarks()).find((row) => row.execution_id === id);
    expect(landed).toEqual({ execution_id: id, warm: false });
  });
});
