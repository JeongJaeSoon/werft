import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { WORKER_START_KINDS, type WorkerStartKind } from "@werft-ai/contracts";
import {
  WARM_BOOT_GENERATION,
  type WorkerGateway,
  type WorkerStartupStore,
  writeLaunchPlans,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession, TEST_QUEUE } from "../testing/launches.ts";
import {
  fixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import {
  createPostgresWorkerStartups,
  readWorkerStartupTotals,
  WORKER_STARTUP_BUCKETS,
} from "./worker-startup-totals.ts";

/**
 * A worker reports its startup once its engine first answered; the gateway
 * adds it to the totals of its start kind, with the slot-to-claim time the
 * database stamped, and the metrics role reads the totals.
 */

const OWNER = testCaller(crypto.randomUUID());
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const SAMPLE_URL = "https://example.invalid/app.git";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let warnings: Array<{ message: string; fields: Record<string, unknown> }>;

const warn = (message: string, fields: Record<string, unknown>) =>
  warnings.push({ message, fields });

function gatewayWith(store: WorkerStartupStore | null): WorkerGateway {
  return testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL],
      repositories: {
        "sample-app": {
          url: SAMPLE_URL,
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    store === null ? {} : { startups: { store, logger: { warn } } },
  );
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  warnings = [];
});

afterEach(async () => {
  await client.close();
});

const launched = (sessionId: string) => launchSession(db, { sessionId });

/** A warm worker's launch, up `seconds` before the session was given it. */
const givenWarm = (seconds: number) => async (sessionId: string) => {
  const store = createPostgresSchedulerStore(db, {
    connectForLock: () => Promise.reject(new Error("no pass lock here")),
    sessionBudget: { costUsd: 1_000, tokens: null },
  });
  const installed = { standard: true, highest: false };
  const spec = {
    backend: "kubernetes" as const,
    image: "sha256:worker",
    resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
  };
  // The session waits already, and no warm launch is reserved past one.
  const [signal] = await db
    .delete(schema.unassignedSessions)
    .where(eq(schema.unassignedSessions.sessionId, sessionId))
    .returning();
  const warm = await store.reserveWarm({
    ...spec,
    now: new Date(Date.now() - seconds * 1_000),
    runtime: "standard",
    slotLimit: 10,
    warmSeats: 1,
  });
  if (!warm || !signal) throw new Error("no warm launch reserved");
  const boot = {
    executionId: warm.executionId,
    generation: WARM_BOOT_GENERATION,
  };
  const nonce = await store.issueBootstrapNonce(boot);
  await db.insert(schema.unassignedSessions).values(signal);
  await writeLaunchPlans({
    store,
    installed,
    logger: { warn, info: warn, error: warn },
  });
  const given = await store.giveWarm({
    ...spec,
    launchPlan: { installed },
    now: new Date(),
    queue: TEST_QUEUE,
    sessionId,
  });
  if (!given) throw new Error("no warm launch given");
  return { ...boot, nonce };
};

async function claimed(gateway: WorkerGateway, launchFor = launched) {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    repository: { id: "sample-app", url: SAMPLE_URL, branch: "main" },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const launch = await launchFor(accepted.response.session_id);
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  return { worker: workerOf(claim, launch.executionId), launch };
}

const report = (
  gateway: WorkerGateway,
  worker: TestWorker,
  start_kind: WorkerStartKind,
  workspace_ms: number,
  engine_ms: number,
) =>
  gateway.startup(worker.principal, {
    ...worker.scope,
    start_kind,
    workspace_ms,
    engine_ms,
  });

/** Moves the launch's slot stamp `seconds` before (or, negative, after) the claim. */
async function slotBeforeClaim(executionId: string, seconds: number) {
  await db
    .update(schema.workerLaunches)
    .set({
      slotReservedAt: sql`(SELECT ${schema.attempts.startedAt} FROM ${schema.attempts}
        WHERE ${schema.attempts.id} = ${schema.workerLaunches.claimedAttemptId})
        - ${seconds} * interval '1 second'`,
    })
    .where(eq(schema.workerLaunches.executionId, executionId));
}

const zeros = () => WORKER_STARTUP_BUCKETS.map(() => 0);
const within = (...seconds: number[]) =>
  WORKER_STARTUP_BUCKETS.map(
    (bound) => seconds.filter((value) => value <= bound).length,
  );

describe("worker startup totals", () => {
  test("each start kind is counted once per report, under its own row", async () => {
    const gateway = gatewayWith(createPostgresWorkerStartups(db));
    for (const kind of WORKER_START_KINDS) {
      const { worker } = await claimed(gateway);
      expect(await report(gateway, worker, kind, 1_200, 300)).toEqual({
        recorded: true,
      });
    }
    const totals = await readWorkerStartupTotals(db);
    expect(totals.map((row) => [row.startKind, row.startups])).toEqual(
      WORKER_START_KINDS.map((kind) => [kind, 1]),
    );
    for (const row of totals) {
      expect(row.phases.workspace).toEqual({
        count: 1,
        seconds: 1.2,
        le: within(1.2),
      });
      expect(row.phases.engine).toEqual({
        count: 1,
        seconds: 0.3,
        le: within(0.3),
      });
      // Slot and claim are stamped by the database in the same test run.
      expect(row.phases.launch.count).toBe(1);
      expect(row.phases.launch.seconds).toBeGreaterThanOrEqual(0);
    }
  });

  test("reports of one kind add up, bucket by bucket, and the slot-to-claim time is the database's", async () => {
    const gateway = gatewayWith(createPostgresWorkerStartups(db));
    const first = await claimed(gateway);
    await slotBeforeClaim(first.launch.executionId, 4);
    await report(gateway, first.worker, "restore", 3_000, 500);
    const second = await claimed(gateway);
    await slotBeforeClaim(second.launch.executionId, 45);
    await report(gateway, second.worker, "restore", 40_000, 1_000);

    const [restore] = await readWorkerStartupTotals(db);
    expect(restore).toEqual({
      startKind: "restore",
      startups: 2,
      phases: {
        launch: { count: 2, seconds: 49, le: within(4, 45) },
        workspace: { count: 2, seconds: 43, le: within(3, 40) },
        engine: { count: 2, seconds: 1.5, le: within(0.5, 1) },
      },
    });
  });

  test("a warm worker's launch time counts from when the session was given it, not from when it was started", async () => {
    const gateway = gatewayWith(createPostgresWorkerStartups(db));
    const { worker } = await claimed(gateway, givenWarm(3_600));
    await report(gateway, worker, "clone", 2_000, 0);

    const [clone] = await readWorkerStartupTotals(db);
    expect(clone?.phases.launch.count).toBe(1);
    expect(clone?.phases.launch.seconds).toBeLessThan(60);
  });

  test("a slot stamped after the claim adds no launch time; the other phases still count", async () => {
    const gateway = gatewayWith(createPostgresWorkerStartups(db));
    const { worker, launch } = await claimed(gateway);
    await slotBeforeClaim(launch.executionId, -10);
    await report(gateway, worker, "clone", 2_000, 0);

    const [clone] = await readWorkerStartupTotals(db);
    expect(clone?.startups).toBe(1);
    expect(clone?.phases.launch).toEqual({ count: 0, seconds: 0, le: zeros() });
    expect(clone?.phases.workspace.count).toBe(1);
    expect(clone?.phases.engine).toEqual({
      count: 1,
      seconds: 0,
      le: within(0),
    });
  });

  test("an attempt that no longer holds its fence is refused and adds nothing", async () => {
    const gateway = gatewayWith(createPostgresWorkerStartups(db));
    const { worker } = await claimed(gateway);
    if (worker.principal.kind !== "session") throw new Error("not a session");
    const stale = {
      ...worker.scope,
      lease_epoch: worker.scope.lease_epoch + 1,
    };
    await expect(
      gateway.startup(
        { ...worker.principal, leaseEpoch: stale.lease_epoch },
        { ...stale, start_kind: "reuse", workspace_ms: 1, engine_ms: 1 },
      ),
    ).rejects.toMatchObject({ status: 409, code: "STALE_EPOCH" });
    expect(await readWorkerStartupTotals(db)).toEqual([]);
  });

  test("a token that is not the attempt's own is refused and adds nothing", async () => {
    const gateway = gatewayWith(createPostgresWorkerStartups(db));
    const mine = await claimed(gateway);
    const other = await claimed(gateway);
    const body = {
      ...mine.worker.scope,
      start_kind: "clone" as const,
      workspace_ms: 1,
      engine_ms: 1,
    };
    // The scope check throws before the call returns a promise.
    const refused = async (principal: TestWorker["principal"]) =>
      gateway.startup(principal, body);
    // Another session's token with this attempt's scope in the body.
    await expect(refused(other.worker.principal)).rejects.toMatchObject({
      status: 403,
    });
    // A bootstrap principal holds no attempt at all.
    await expect(refused({ kind: "bootstrap" })).rejects.toMatchObject({
      status: 403,
    });
    expect(await readWorkerStartupTotals(db)).toEqual([]);
  });

  test("a gateway that keeps no totals answers not recorded and writes nothing", async () => {
    const gateway = gatewayWith(null);
    const { worker } = await claimed(gateway);
    expect(await report(gateway, worker, "init", 10, 10)).toEqual({
      recorded: false,
    });
    expect(await readWorkerStartupTotals(db)).toEqual([]);
  });

  test("a write that fails is logged and answered as not recorded, not as an error", async () => {
    const gateway = gatewayWith({
      record: async () => {
        throw new Error("database went away");
      },
    });
    const { worker } = await claimed(gateway);
    expect(await report(gateway, worker, "keep", 10, 10)).toEqual({
      recorded: false,
    });
    expect(warnings).toEqual([
      {
        message: "Worker startup not recorded",
        fields: {
          session_id: worker.scope.session_id,
          attempt_id: worker.scope.attempt_id,
          error: new Error("database went away"),
        },
      },
    ]);
  });
});
