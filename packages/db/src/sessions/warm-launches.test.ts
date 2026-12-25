import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { WARM_BOOT_GENERATION } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresUsageReader,
} from "../index.ts";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "../migration-journal.ts";
import * as schema from "../schema.ts";
import {
  executionQueueSamples,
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
import { assignWarm } from "./warm-launches.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
const NOW = new Date("2026-09-22T00:00:00Z");
const BACKEND = "kubernetes";
const BUDGET = { costUsd: 1_000, tokens: null };
const SPEC = {
  image: "sha256:worker",
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
    sessionBudget: BUDGET,
    connectForLock: () =>
      Promise.reject(new Error("these tests take no pass lock")),
  });
});

afterEach(async () => {
  await client.close();
});

async function sessionInLine(): Promise<string> {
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
    runtime: "standard",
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

async function reservedWarm(over?: Parameters<typeof reserveWarm>[0]) {
  const launch = await reserveWarm(over);
  if (!launch) throw new Error("no warm launch reserved");
  return launch;
}

const rowsLeft = async () => ({
  executions: (await db.select().from(executions)).length,
  launches: (await db.select().from(workerLaunches)).length,
});

describe("a warm launch is not an execution slot", () => {
  test("with one standing, session launches still reserve up to the slot limit", async () => {
    await reservedWarm({ slotLimit: 2 });
    const [a, b, c] = [
      await sessionInLine(),
      await sessionInLine(),
      await sessionInLine(),
    ];

    expect(await reserveFor(a, 2)).not.toBeNull();
    expect(await reserveFor(b, 2)).not.toBeNull();
    expect(await reserveFor(c, 2)).toBeNull();
  });

  test("the slots the scheduler, the usage page and the graph show leave it out", async () => {
    await reserveFor(await sessionInLine());
    await reservedWarm();

    expect(
      (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
    ).toBe(1);
    expect(
      (await createPostgresUsageReader(db).installationUsage(BUDGET))
        .executionSlotsUsed,
    ).toBe(1);
    await store.recordQueueSample(10);
    const [sample] = await db.select().from(executionQueueSamples);
    expect(sample?.executionSlotsUsed).toBe(1);
  });

  test("it is no session's execution, and its resource is still a known one", async () => {
    const { executionId } = await reservedWarm();
    const ref = { executionId, generation: WARM_BOOT_GENERATION };

    expect(await store.listActiveExecutions(BACKEND)).toEqual([]);
    expect(await store.filterKnown([ref], BACKEND)).toEqual([ref]);
  });
});

describe("reserveWarm", () => {
  test("keeps what the worker runs, with no session, plan or credential", async () => {
    const launch = await reservedWarm();

    const [row] = await db.select().from(workerLaunches);
    expect(row).toMatchObject({
      executionId: launch.executionId,
      generation: WARM_BOOT_GENERATION,
      image: SPEC.image,
      nonceHash: null,
      planId: null,
      queueOwner: null,
      resources: SPEC.resources,
      runtime: "standard",
      sessionId: null,
      warm: true,
    });
    const [execution] = await db.select().from(executions);
    expect(execution).toMatchObject({
      desiredState: "running",
      generation: WARM_BOOT_GENERATION,
      id: launch.executionId,
      launchOperationId: launch.operationId,
      sessionId: null,
    });
  });

  test("is refused past the warm seats, and with none", async () => {
    expect(await reserveWarm({ warmSeats: 0 })).toBeNull();
    expect(await reserveWarm({ warmSeats: 1 })).not.toBeNull();
    expect(await reserveWarm({ warmSeats: 1 })).toBeNull();
    expect(await reserveWarm({ warmSeats: 2 })).not.toBeNull();
  });

  test("is refused while no execution slot is free", async () => {
    await reserveFor(await sessionInLine());

    expect(await reserveWarm({ slotLimit: 1 })).toBeNull();
    expect(await reserveWarm({ slotLimit: 2 })).not.toBeNull();
  });
});

describe("a warm launch that goes with no session given", () => {
  test("is asked to go once, and only while it is warm", async () => {
    const warm = await reservedWarm();
    const ordinary = await reserveFor(await sessionInLine());
    if (!ordinary) throw new Error("no launch reserved");

    expect(await store.retireWarm(ordinary.executionId)).toBe(false);
    expect(await store.retireWarm(warm.executionId)).toBe(true);
    expect(await store.retireWarm(warm.executionId)).toBe(false);
    const asked = await db
      .select({ id: executions.id })
      .from(executions)
      .where(eq(executions.desiredState, "terminated"));
    expect(asked).toEqual([{ id: warm.executionId }]);
  });

  test("asked to go after a session's reservation picked it: it is not that session's", async () => {
    const { executionId } = await reservedWarm();
    const sessionId = await sessionInLine();
    const launch = {
      generation: 1,
      planId: null,
      queueOwner: TEST_QUEUE.owner,
      queueSource: TEST_QUEUE.source,
      sessionId,
      slotReservedAt: NOW,
    };
    const read = async () => ({
      executions: await db.select().from(executions),
      launches: await db.select().from(workerLaunches),
    });
    await store.retireWarm(executionId);
    const before = await read();

    expect(await assignWarm(db, executionId, launch)).toBe(false);
    expect(await read()).toEqual(before);

    const { executionId: wanted } = await reservedWarm({ warmSeats: 2 });
    expect(await assignWarm(db, wanted, launch)).toBe(true);
  });

  test("leaves no row, however often one is started and retired", async () => {
    const ordinary = await reserveFor(await sessionInLine());
    if (!ordinary) throw new Error("no launch reserved");
    for (let round = 0; round < 5; round += 1) {
      const { executionId } = await reservedWarm();
      await store.retireWarm(executionId);
      expect(await confirmExecutionGone(db, executionId, NOW)).toEqual({
        sessionReleased: false,
        slotReleased: true,
      });
    }

    expect(await rowsLeft()).toEqual({ executions: 1, launches: 1 });
    // A session's launch keeps its rows: its history reads them.
    await confirmExecutionGone(db, ordinary.executionId, NOW);
    expect(await rowsLeft()).toEqual({ executions: 1, launches: 1 });
  });

  test("a resource of an earlier credential seen gone deletes nothing", async () => {
    const { executionId } = await reservedWarm();
    const ref = { executionId, generation: WARM_BOOT_GENERATION };
    await store.issueBootstrapNonce(ref);

    expect(
      await store.confirmExecutionGone(executionId, NOW, {
        nonceFingerprint: null,
      }),
    ).toBe("superseded");
    expect(await rowsLeft()).toEqual({ executions: 1, launches: 1 });
  });
});

describe("the CHECKs on session and generation", () => {
  const launchRow = (over: Partial<typeof workerLaunches.$inferInsert>) =>
    db.insert(workerLaunches).values({
      backend: BACKEND,
      executionId: `exec-${crypto.randomUUID()}`,
      generation: 1,
      ...over,
    });
  const executionRow = (over: Partial<typeof executions.$inferInsert>) =>
    db.insert(executions).values({
      backend: BACKEND,
      desiredState: "running",
      generation: 1,
      id: `exec-${crypto.randomUUID()}`,
      observedState: "pending",
      ...over,
    });
  // The driver wraps the database's error; the constraint's name is in its cause.
  const refusedBy = (write: PromiseLike<unknown>): Promise<string> =>
    Promise.resolve(write).then(
      () => "accepted",
      (error) => String(error.cause ?? error),
    );

  test("a session's rows have a generation past 0", async () => {
    const sessionId = await sessionInLine();
    expect(
      await refusedBy(launchRow({ generation: 0, sessionId, warm: true })),
    ).toMatch(/worker_launches_warm_generation_check/);
    expect(await refusedBy(executionRow({ generation: 0, sessionId }))).toMatch(
      /executions_session_generation_check/,
    );
  });

  test("a row with no session is a warm one at generation 0, or an ordinary launch past it", async () => {
    expect(await refusedBy(launchRow({ warm: true }))).toMatch(
      /worker_launches_warm_generation_check/,
    );
    for (const generation of [0, -1]) {
      expect(await refusedBy(launchRow({ generation }))).toMatch(
        /worker_launches_warm_generation_check/,
      );
    }
    expect(await refusedBy(executionRow({}))).toMatch(
      /executions_session_generation_check/,
    );
    await insertUnreservedLaunch(db, { partition: "default" });
  });
});

describe("the warm launch migration over the rows an older release wrote", () => {
  // By name: db:restack renumbers the migration and not this file.
  const MIGRATION =
    readJournal(MIGRATIONS_FOLDER).find((entry) =>
      entry.tag.endsWith("_warm_launches"),
    )?.tag ?? "warm_launches";

  test("keeps every row as it was, none of them warm, and validates both CHECKs", async () => {
    const old = new PGlite();
    const before = migrationsThrough(MIGRATION, { exclusive: true });
    try {
      await migrate(drizzle(old), { migrationsFolder: before });
      // The session the rows name is not what is under test.
      await old.exec("SET session_replication_role = replica");
      const session = crypto.randomUUID();
      await old.query(
        `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
         VALUES ('exec-session', $1, 'local_docker', 1, 'running', 'running')`,
        [session],
      );
      // The second has no session, as the claim's partition-head branch serves.
      await old.query(
        `INSERT INTO worker_launches (execution_id, generation, session_id, backend)
         VALUES ('exec-session', 1, $1, 'local_docker'), ('exec-unpinned', 1, NULL, 'local_docker')`,
        [session],
      );

      await migrate(drizzle(old), { migrationsFolder: MIGRATIONS_FOLDER });

      const launches = await old.query(
        "SELECT execution_id, generation, session_id, warm FROM worker_launches ORDER BY execution_id",
      );
      expect(launches.rows).toEqual([
        {
          execution_id: "exec-session",
          generation: 1,
          session_id: session,
          warm: false,
        },
        {
          execution_id: "exec-unpinned",
          generation: 1,
          session_id: null,
          warm: false,
        },
      ]);
      const checks = await old.query(
        `SELECT conname FROM pg_constraint
         WHERE convalidated AND conname IN ('executions_session_generation_check',
           'worker_launches_warm_generation_check') ORDER BY conname`,
      );
      expect(checks.rows).toEqual([
        { conname: "executions_session_generation_check" },
        { conname: "worker_launches_warm_generation_check" },
      ]);
    } finally {
      await old.close();
      rmSync(before, { recursive: true, force: true });
    }
  });
});
