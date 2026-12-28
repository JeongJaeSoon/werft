import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hashWorkerToken } from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  acquireKeyMoveLock,
  acquireSchedulerPassLock,
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  executions,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import {
  confirmExecutionGone,
  planLaunchFor,
  TEST_QUEUE,
} from "../testing/launches.ts";
import { sessionPinColumns, testClaimCatalog } from "../testing/spec-pins.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show
 * two reservations racing for the last slot. Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const SPEC = {
  image: "sha256:worker",
  queue: TEST_QUEUE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

integration("PostgresSchedulerStore under concurrent reservations", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "scheduler_race" });
    pool = new Pool({ connectionString: database.url, max: 20 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("only one of two overlapping passes gets the pass lock", async () => {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const [first, second] = await Promise.all([
      store.acquirePassLock(),
      store.acquirePassLock(),
    ]);
    const held = [first, second].filter((r) => r !== null);
    expect(held).toHaveLength(1);
    await held[0]?.release();
    const again = await store.acquirePassLock();
    expect(again).not.toBeNull();
    await again?.release();
  });

  test("a job's pass lock taken without a store and a scheduler pass's lock exclude each other", async () => {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const job = await acquireSchedulerPassLock(() => pool.connect());
    expect(job).not.toBeNull();
    expect(await store.acquirePassLock()).toBeNull();
    await job?.release();
    const pass = await store.acquirePassLock();
    expect(pass).not.toBeNull();
    expect(await acquireSchedulerPassLock(() => pool.connect())).toBeNull();
    await pass?.release();
  });

  test("one move of stored values runs at a time, beside a scheduler pass", async () => {
    const connect = () => pool.connect();
    const pass = await acquireSchedulerPassLock(connect);
    const move = await acquireKeyMoveLock(connect);
    expect(pass).not.toBeNull();
    expect(move).not.toBeNull();
    expect(await acquireKeyMoveLock(connect)).toBeNull();
    await move?.release();
    const next = await acquireKeyMoveLock(connect);
    expect(next).not.toBeNull();
    await next?.release();
    await pass?.release();
  });

  test("a pass lock whose connection the server drops says so, and is free for the next pass", async () => {
    const store = createPostgresSchedulerStore(db, {
      connectForLock: () => pool.connect(),
      sessionBudget: { costUsd: 1_000, tokens: null },
    });
    const lock = await store.acquirePassLock();
    if (!lock) throw new Error("lock not taken");
    const [holder] = (
      await pool.query<{ pid: number }>(
        `SELECT pid FROM pg_locks
          WHERE locktype = 'advisory' AND granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      )
    ).rows;
    expect(holder).toBeDefined();
    await pool.query("SELECT pg_terminate_backend($1)", [holder?.pid]);
    // The server let go the moment the session ended; the holder hears about
    // it from its own socket.
    for (let i = 0; i < 50 && !lock.signal.aborted; i += 1) {
      await Bun.sleep(20);
    }
    expect(lock.signal.aborted).toBe(true);
    expect(() => lock.signal.throwIfAborted()).toThrow(/pass lock connection/);
    const idleBefore = pool.idleCount;
    await lock.release();
    // Destroyed, not parked for the next caller.
    expect(pool.idleCount).toBe(idleBefore);
    const next = await store.acquirePassLock();
    expect(next).not.toBeNull();
    await next?.release();
  });

  test("15 concurrent reservations from an empty pool yield exactly slotLimit intents", async () => {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const ids: string[] = [];
    for (let i = 0; i < 15; i += 1) {
      const id = crypto.randomUUID();
      ids.push(id);
      await db.insert(sessions).values({
        id,
        ownerId: "race",
        repoUrl: "https://example.invalid/repo.git",
        branch: `session/${id}`,
      });
      await db.insert(unassignedSessions).values({ sessionId: id });
    }
    // Two passes each believe 10 slots are free and reserve concurrently.
    const attempts = [...ids, ...ids].map((sessionId) =>
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: new Date(),
        sessionId,
        slotLimit: 10,
      }),
    );
    const results = await Promise.all(attempts);
    const reserved = results.filter((r) => r !== null);
    expect(reserved).toHaveLength(10);
    expect(new Set(reserved.map((r) => r?.sessionId)).size).toBe(10);
    expect((await store.inspectDemand({ limit: 0 })).activeExecutionCount).toBe(
      10,
    );
  }, 60_000);

  test("a warm worker given to two sessions, retired and asking for one, all at once, goes to one session or is retired, and claims only the one it was given", async () => {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const work = createPostgresWorkerUnitOfWork(db);
    const inLine = async () => {
      const id = crypto.randomUUID();
      await db.insert(sessions).values({
        ...sessionPinColumns(),
        branch: "main",
        id,
        ownerId: "warm-race",
        repoUrl: "https://example.invalid/repo.git",
        repositoryId: "repo-a",
      });
      await db.insert(turns).values({
        message: "hi",
        sequence: 1,
        sessionId: id,
        status: "queued",
      });
      await db.insert(unassignedSessions).values({ sessionId: id });
      await planLaunchFor(db, id);
      return id;
    };
    const ways = new Set<string>();
    for (let round = 0; round < 20; round += 1) {
      const both = [await inLine(), await inLine()];
      const warm = await store.reserveWarm({
        ...SPEC,
        backend: "local_docker",
        now: new Date(),
        runtime: "standard",
        slotLimit: 1_000,
        warmSeats: 1,
      });
      if (!warm) throw new Error("no warm launch reserved");
      const ref = { executionId: warm.executionId, generation: 0 };
      const nonce = await store.issueBootstrapNonce(ref);
      const claim = () =>
        work.claimAtomic({
          attemptId: `att-${crypto.randomUUID()}`,
          settingsGeneration: null,
          unsettledRepositoryIds: new Set(),
          unsettledConnectionIds: new Set(),
          budget: { costUsd: 1_000, tokens: null },
          credentialHash: hashWorkerToken(crypto.randomUUID()),
          credentialTtlMs: 60_000,
          egress: {
            providerHash: hashWorkerToken(crypto.randomUUID()),
            repositoryHash: hashWorkerToken(crypto.randomUUID()),
            objectStoreHash: hashWorkerToken(crypto.randomUUID()),
            bindingsOf: () => ({
              provider: "provider",
              repository: "repository",
              object_store: "sessions/s/",
            }),
          },
          executionGeneration: ref.generation,
          executionId: ref.executionId,
          leaseTtlMs: 60_000,
          nonceHash: hashWorkerToken(nonce),
          now: new Date(),
          runnable: testClaimCatalog([
            {
              repositoryId: "repo-a",
              url: "https://example.invalid/repo.git",
              branch: "main",
            },
          ]),
        });
      const give = (sessionId: string) =>
        store.giveWarm({
          ...SPEC,
          backend: "local_docker",
          launchPlan: { installed: { standard: true, highest: false } },
          now: new Date(),
          sessionId,
        });
      const [first, second, retired, ...claims] = await Promise.all([
        give(both[0] as string),
        give(both[1] as string),
        // Later each round: a session is given it only after several reads,
        // and the last rounds outwait those on a loaded runner.
        Bun.sleep(round * 5).then(() => store.retireWarm(warm.executionId)),
        claim(),
        claim(),
      ]);

      const given = [first, second].filter((launch) => launch !== null);
      expect(given).toHaveLength(retired ? 0 : 1);
      ways.add(retired ? "retired" : "given");
      for (const answer of claims) {
        if ("binding" in answer) {
          expect<string | undefined>(answer.binding.sessionId).toBe(
            given[0]?.sessionId,
          );
        }
      }
      await confirmExecutionGone(db, warm.executionId, new Date());
      await db
        .delete(unassignedSessions)
        .where(inArray(unassignedSessions.sessionId, both));
    }
    expect([...ways]).toContain("given");
  }, 60_000);

  test("recordStillRunning does not wait on a row another transaction holds, and the next call records it", async () => {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const held = `exec-${crypto.randomUUID()}`;
    const free = `exec-${crypto.randomUUID()}`;
    for (const id of [held, free]) {
      const sessionId = crypto.randomUUID();
      await db.insert(sessions).values({
        id: sessionId,
        ownerId: "race",
        repoUrl: "https://example.invalid/repo.git",
        branch: `session/${sessionId}`,
      });
      await db.insert(executions).values({
        backend: "local_docker",
        desiredState: "running",
        generation: 1,
        id,
        observedState: "running",
        sessionId,
      });
    }
    const refs = [held, free].map((executionId) => ({
      executionId,
      generation: 1,
    }));
    const observedAtOf = async (id: string) =>
      (
        await db
          .select({ observedAt: executions.observedAt })
          .from(executions)
          .where(eq(executions.id, id))
      )[0]?.observedAt;
    const first = new Date("2026-12-08T03:00:00.000Z");
    const second = new Date("2026-12-08T03:00:10.000Z");

    // A worker's heartbeat, or a kill, mid-transaction on its own row.
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM executions WHERE id = $1 FOR UPDATE", [
        held,
      ]);
      // Waiting on the held row would run this test into its timeout.
      await store.recordStillRunning(refs, first);
      expect(await observedAtOf(free)).toEqual(first);
      expect(await observedAtOf(held)).toBeNull();
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }

    await store.recordStillRunning(refs, second);
    expect(await observedAtOf(free)).toEqual(second);
    expect(await observedAtOf(held)).toEqual(second);
  }, 30_000);

  /** One reserved launch with a credential issued, ready to be replaced. */
  async function reservedLaunch() {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const sessionId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "race",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });
    await db.insert(unassignedSessions).values({ sessionId });
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: new Date(),
      sessionId,
      // The reservation test above leaves its ten launches holding slots.
      slotLimit: 100,
    });
    if (!intent) throw new Error("no intent");
    await store.issueBootstrapNonce(intent);
    return { intent, sessionId, store };
  }

  test("the session keeps the image of its first reserved launch; later launches do not overwrite it", async () => {
    const { intent, sessionId, store } = await reservedLaunch();
    const firstImage = async () =>
      (
        await db
          .select({ image: sessions.firstWorkerImage })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0]?.image;
    expect(await firstImage()).toBe(SPEC.image);

    // Gone before any worker bound: the session's signal still stands.
    await confirmExecutionGone(db, intent.executionId);
    const next = await store.reserveLaunch({
      ...SPEC,
      image: "sha256:worker-next",
      backend: "local_docker",
      now: new Date(),
      sessionId,
      slotLimit: 100,
    });
    if (!next) throw new Error("no second intent");
    expect(
      (
        await db
          .select({ image: workerLaunches.image })
          .from(workerLaunches)
          .where(eq(workerLaunches.executionId, next.executionId))
      )[0]?.image,
    ).toBe("sha256:worker-next");
    expect(await firstImage()).toBe(SPEC.image);
  });

  /** Resolves to "pending" if `promise` has not settled within `ms`. */
  function settledWithin<T>(promise: Promise<T>, ms: number) {
    return Promise.race([
      promise.then(() => "settled" as const),
      new Promise<"pending">((resolve) =>
        setTimeout(() => resolve("pending"), ms),
      ),
    ]);
  }

  test("a replacement request waits behind an exit confirmation holding the row and then loses to it", async () => {
    const { intent, store } = await reservedLaunch();
    // An exit confirmation in flight: it has the launch row locked and has
    // released the slot, but has not committed.
    const confirming = await pool.connect();
    try {
      await confirming.query("BEGIN");
      await confirming.query(
        "UPDATE worker_launches SET slot_released_at = now() WHERE execution_id = $1",
        [intent.executionId],
      );
      const request = store.requestReplacement(intent, "stale_isolation", 0);
      expect(await settledWithin(request, 300)).toBe("pending");
      await confirming.query("COMMIT");
      // The request re-reads the row once it gets the lock: no slot, no
      // rebuild, and nothing for the scheduler to tear down.
      expect(await request).toBeNull();
    } finally {
      confirming.release();
    }
    const [row] = await db
      .select({ reason: workerLaunches.replacementReason })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(row?.reason).toBeNull();
  }, 60_000);

  test("a replacement request waits behind a terminate holding the row and then refuses", async () => {
    const { intent, store } = await reservedLaunch();
    // A terminate in flight, as terminateAtomic orders it: the launch row
    // locked first, then the kill intent written, not yet committed.
    const terminating = await pool.connect();
    try {
      await terminating.query("BEGIN");
      await terminating.query(
        "SELECT 1 FROM worker_launches WHERE execution_id = $1 FOR UPDATE",
        [intent.executionId],
      );
      await terminating.query(
        "UPDATE executions SET desired_state = 'terminated' WHERE id = $1",
        [intent.executionId],
      );
      const request = store.requestReplacement(intent, "stale_isolation", 0);
      expect(await settledWithin(request, 300)).toBe("pending");
      await terminating.query("COMMIT");
      // The kill intent is read after the wait, not from the snapshot taken
      // before it: a launch asked to go is never recorded for a rebuild.
      expect(await request).toBeNull();
    } finally {
      terminating.release();
    }
    const [row] = await db
      .select({
        count: workerLaunches.replacementCount,
        reason: workerLaunches.replacementReason,
      })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(row).toEqual({ count: 0, reason: null });
  }, 60_000);

  test("an exit confirmation waits behind a replacement request holding the row and then refuses", async () => {
    const { intent, sessionId, store } = await reservedLaunch();
    // A replacement request in flight: reason written, not committed.
    const requesting = await pool.connect();
    try {
      await requesting.query("BEGIN");
      await requesting.query(
        "UPDATE worker_launches SET replacement_reason = 'stale_isolation', replacement_count = 1, nonce_hash = NULL WHERE execution_id = $1",
        [intent.executionId],
      );
      const confirm = store.confirmExecutionGone(
        intent.executionId,
        new Date(),
        null,
      );
      expect(await settledWithin(confirm, 300)).toBe("pending");
      await requesting.query("COMMIT");
      await confirm;
    } finally {
      requesting.release();
    }
    // The plan committed first, so the confirmation changed nothing: the
    // launch still holds its slot and the session is still bound to it.
    const [launch] = await db
      .select({ slotReleasedAt: workerLaunches.slotReleasedAt })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(launch?.slotReleasedAt).toBeNull();
    const [session] = await db
      .select({ executionId: sessions.executionId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.executionId).toBe(intent.executionId);
  }, 60_000);

  test("issueBootstrapNonce writes the deadline on the database clock, not this process's", async () => {
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: "clock",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${id}`,
    });
    await db.insert(unassignedSessions).values({ sessionId: id });
    // The race test above keeps its ten slots; this one needs one more.
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: new Date(),
      sessionId: id,
      slotLimit: 100,
    });
    if (!intent) throw new Error("no intent");
    const dbNowMs = async () => {
      const [row] = await db
        .select({
          ms: sql<string>`(extract(epoch from clock_timestamp()) * 1000)::text`,
        })
        .from(sql`(SELECT 1) AS one`);
      return Number(row?.ms);
    };
    // A process clock a minute ahead: a deadline derived from it would land
    // outside the bracket the database clock draws around the call.
    const realNow = Date.now;
    Date.now = () => realNow() + 60_000;
    let floor: number;
    let ceiling: number;
    try {
      floor = await dbNowMs();
      await store.issueBootstrapNonce(intent);
      ceiling = await dbNowMs();
    } finally {
      Date.now = realNow;
    }
    const [row] = await db
      .select({ nonceExpiresAt: workerLaunches.nonceExpiresAt })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    const expiresAt = row?.nonceExpiresAt?.getTime() ?? Number.NaN;
    // The column keeps microseconds; the Date read back is floored to ms.
    expect(expiresAt).toBeGreaterThanOrEqual(Math.floor(floor) + 600_000);
    expect(expiresAt).toBeLessThanOrEqual(ceiling + 600_000);
    // The listing judges expiry on the same clock.
    const [active] = (await store.listActiveExecutions("local_docker")).filter(
      (e) => e.executionId === intent.executionId,
    );
    expect(active?.nonceExpired).toBe(false);
  });

  test("a launch past fifteen minutes waiting for room gives its slot back: kill written, door shut, slot freed on exit, the session in line again, and its next launch knows it", async () => {
    const { intent, sessionId, store } = await reservedLaunch();
    await db
      .insert(turns)
      .values({ message: "hello", sequence: 1, sessionId, status: "queued" });
    const ref = { executionId: intent.executionId, generation: 1 };
    expect(
      await store.recordCapacityWait(ref, "0/3 nodes are available"),
    ).not.toBeNull();
    await pool.query(
      `UPDATE worker_launches
          SET capacity_wait_since = clock_timestamp() - interval '16 minutes'
        WHERE execution_id = $1`,
      [intent.executionId],
    );

    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(true);
    const [returned] = await db
      .select({
        desired: executions.desiredState,
        nonceHash: workerLaunches.nonceHash,
        since: workerLaunches.capacityWaitSince,
        message: workerLaunches.capacityWaitMessage,
        released: workerLaunches.slotReleasedAt,
      })
      .from(workerLaunches)
      .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(returned).toMatchObject({
      desired: "terminated",
      nonceHash: null,
      since: null,
      message: "0/3 nodes are available",
      released: null,
    });
    expect(await store.bootstrapCredentialState(ref)).toEqual({
      claimed: false,
      fingerprint: null,
    });
    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(false);

    // The kill's exit frees the slot and puts the session in line again,
    // its input still queued.
    expect(
      await store.confirmExecutionGone(intent.executionId, new Date(), null),
    ).toBe("confirmed");
    const [launch] = await db
      .select({ released: workerLaunches.slotReleasedAt })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(launch?.released).not.toBeNull();
    expect(
      await db
        .select({ id: unassignedSessions.sessionId })
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId)),
    ).toEqual([{ id: sessionId }]);
    expect(
      await db
        .select({ status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, sessionId)),
    ).toEqual([{ status: "queued" }]);
    // The line holds the sessions a pass has planned for.
    await planLaunchFor(db, sessionId);
    const { waiting } = await store.inspectDemand({ limit: 100 });
    expect(
      waiting.find((w) => w.sessionId === sessionId)?.returnedForRoom,
    ).toBe(true);
    // Fifteen minutes on, it is in line as anyone is.
    const releasedAgo = (interval: string) =>
      pool.query(
        `UPDATE worker_launches
            SET slot_released_at = clock_timestamp() - $1::interval
          WHERE execution_id = $2`,
        [interval, intent.executionId],
      );
    await releasedAgo("15 minutes 1 second");
    expect(
      (await store.inspectDemand({ limit: 100 })).waiting.find(
        (w) => w.sessionId === sessionId,
      )?.returnedForRoom,
    ).toBe(false);
    await releasedAgo("1 second");

    // Its next launch knows; one after a launch that ended otherwise does not.
    const reserve = () =>
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: new Date(),
        sessionId,
        slotLimit: 100,
      });
    const afterRoomReturnOf = async (executionId: string) =>
      (await store.listActiveExecutions("local_docker")).find(
        (e) => e.executionId === executionId,
      )?.afterRoomReturn;
    const next = await reserve();
    if (!next) throw new Error("no second intent");
    expect(await afterRoomReturnOf(next.executionId)).toBe(true);
    await confirmExecutionGone(db, next.executionId);
    const third = await reserve();
    if (!third) throw new Error("no third intent");
    expect(await afterRoomReturnOf(third.executionId)).toBe(false);
  }, 60_000);

  // The protocol counts a statement's values in 16 bits: 65,535 at most. A
  // daemon listing more volumes than that must still get its verdict.
  for (const listed of [65_000, 70_000]) {
    test(`the workspace GC judges ${listed} listed sessions in one call`, async () => {
      const store = createPostgresSchedulerStore(db, {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: () => pool.connect(),
      });
      const insert = async (admissionState: "stopped" | "closed") => {
        const id = crypto.randomUUID();
        await db.insert(sessions).values({
          id,
          admissionState,
          ownerId: "gc",
          repoUrl: "https://example.invalid/repo.git",
          branch: `session/${id}`,
        });
        return id;
      };
      const kept = await insert("stopped");
      const closed = await insert("closed");
      const unlisted = Array.from({ length: listed - 2 }, () =>
        crypto.randomUUID(),
      );

      expect(
        await store.filterRetainedSessions([...unlisted, kept, closed], {
          stoppedTtlMs: 24 * 60 * 60 * 1_000,
        }),
      ).toEqual([kept]);
    }, 60_000);
  }
});
