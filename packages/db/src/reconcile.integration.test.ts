import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { WorkerScope } from "@werft-ai/contracts";
import {
  createWorkerGateway,
  type WorkerGateway,
  type WorkerPrincipal,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresWorkerUnitOfWork } from "./index.ts";
import * as schema from "./schema.ts";
import {
  attempts,
  executions,
  pendingRequests,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "./schema.ts";
import { reconcileExpiredLeases } from "./sessions/lease-reconcile.ts";
import { createPostgresSessionUnitOfWork } from "./sessions/postgres-unit-of-work.ts";
import { confirmExecutionGone, launchSession } from "./testing/launches.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// The two modes a release records. On the test connection's Claude model both
// run auto: a run decides its mode again and does not read the recorded one.
const RECOVERY_MODES = ["default", "auto"] as const;

// Leases end on the database clock, so these tests wait for real
// time to pass. The TTL is what a loaded runner has to reach the next call
// inside a lease; waits past a deadline are only ever too long, never short.
const LEASE_TTL_MS = 2_000;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// the lease-expiry reconciler for gateway-bound sessions. It fences
// the silent worker and asks for its execution to go; what happens to the
// turn is decided by confirmExecutionGone once the backend says it is gone.
integration("expired lease reconciliation on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let gateway: WorkerGateway;
  // Audit stamps only: expiry is judged on the database clock.
  const clock = new Date("2026-09-23T00:00:00.000Z");

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "lease_it" });
    pool = new Pool({ connectionString: database.url, max: 12 });
    db = drizzle(pool, { schema });
    gateway = createWorkerGateway({
      work: createPostgresWorkerUnitOfWork(db),
      catalog: testSessionCatalog({
        provider: {
          kind: "litellm",
          endpoint: "https://litellm.invalid",
          auth: {
            kind: "api_key",
            value: "catalog-provider-key",
            ref: { stored: "connection:test-connection" },
          },
        },
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
      checkpoints: {
        async verify() {
          return { status: "verified" };
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: LEASE_TTL_MS,
        now: () => clock,
        sleep: async () => {},
      },
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function bound(
    name: string,
    mode: (typeof RECOVERY_MODES)[number] = "default",
  ) {
    const partition = `${name}-${crypto.randomUUID()}`;
    const accepted = await createPostgresSessionUnitOfWork(
      db,
    ).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: { ownerId: crypto.randomUUID() },
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      agentReleaseId: await makeFixtureRelease(db, {
        spec: { permission_mode: mode },
      }),
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "first input",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const sessionId = accepted.response.session_id;
    await db
      .update(sessions)
      .set({ partition })
      .where(eq(sessions.id, sessionId));
    await db
      .update(unassignedSessions)
      .set({ partition })
      .where(eq(unassignedSessions.sessionId, sessionId));
    const { executionId, generation, nonce } = await launchSession(db, {
      sessionId,
    });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
      },
    );
    const principal: WorkerPrincipal = {
      kind: "session",
      attemptId: claimed.attempt_id,
      sessionId: claimed.session_id,
      leaseEpoch: claimed.lease_epoch,
      executionGeneration: claimed.execution_generation,
      authRevision: claimed.auth_revision,
    };
    const scope: WorkerScope = {
      session_id: claimed.session_id,
      turn_id: null,
      attempt_id: claimed.attempt_id,
      lease_epoch: claimed.lease_epoch,
      execution_generation: claimed.execution_generation,
      auth_revision: claimed.auth_revision,
    };
    const token = claimed.session_credential;
    return { sessionId, executionId, claimed, principal, token, scope };
  }

  async function sessionRow(id: string) {
    const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
    if (!row) throw new Error("session vanished");
    return row;
  }

  test("lease expired before delivery: the worker is fenced, the kill requested, and the input runs again once the execution is confirmed gone", async () => {
    const b = await bound("before");
    await sleep(LEASE_TTL_MS + 100);

    const dry = await reconcileExpiredLeases(db, { now: clock, dryRun: true });
    expect(dry).toEqual([
      expect.objectContaining({
        action: "fenced",
        attemptId: b.claimed.attempt_id,
        dryRun: true,
        executionId: b.executionId,
        sessionId: b.sessionId,
      }),
    ]);
    expect((await sessionRow(b.sessionId)).leaseEpoch).toBe(
      b.claimed.lease_epoch,
    );

    expect(await reconcileExpiredLeases(db, { now: clock })).toEqual([
      expect.objectContaining({ action: "fenced", dryRun: false }),
    ]);
    // Idempotent: the attempt is ended, so a second pass finds nothing.
    expect(await reconcileExpiredLeases(db, { now: clock })).toEqual([]);

    const fenced = await sessionRow(b.sessionId);
    expect(fenced.leaseEpoch).toBe(b.claimed.lease_epoch + 1);
    expect(fenced.executionId).toBe(b.executionId);
    expect(fenced.admissionState).toBe("active");
    const [attempt] = await db
      .select({ state: attempts.state, endReason: attempts.endReason })
      .from(attempts)
      .where(eq(attempts.id, b.claimed.attempt_id));
    expect(attempt).toEqual({ state: "lost", endReason: "lease_expired" });
    const [execution] = await db
      .select({ desiredState: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, b.executionId));
    expect(execution?.desiredState).toBe("terminated");
    // Nothing is re-queued while the container may still be running, and
    // the worker that went quiet cannot come back on its old binding.
    expect(
      await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, b.sessionId)),
    ).toHaveLength(0);
    await expect(
      gateway.heartbeat(b.token, { ...b.scope, attempt_state: "running" }),
    ).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    const [launchRow] = await db
      .select({ slotReleasedAt: workerLaunches.slotReleasedAt })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, b.executionId));
    expect(launchRow?.slotReleasedAt).toBeNull();

    // The backend confirms the removal: the undelivered input goes back.
    expect(await confirmExecutionGone(db, b.executionId)).toEqual({
      sessionReleased: true,
      slotReleased: true,
    });
    const released = await sessionRow(b.sessionId);
    expect(released.executionId).toBeNull();
    expect(released.admissionState).toBe("active");
    const [turn] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, b.sessionId));
    expect(turn?.status).toBe("queued");
    expect(
      await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, b.sessionId)),
    ).toHaveLength(1);
  });

  // permission_mode reaches only the engine: an unattended session's lost
  // turn fails as gone and keeps its session exactly as an attended one's
  // does. The sweep asked for the kill; no person did.
  for (const mode of RECOVERY_MODES) {
    test(`lease expired after delivery (${mode}): the turn fails as worker_gone and the session stays active`, async () => {
      const b = await bound("after", mode);
      expect(b.claimed.runtime_config.permission_mode).toBe("auto");
      const next = await gateway.nextInput(b.principal, b.scope);
      expect(next.input?.turn_id).toBe("1");
      await sleep(LEASE_TTL_MS + 100);

      expect(await reconcileExpiredLeases(db, { now: clock })).toEqual([
        expect.objectContaining({ action: "fenced", sessionId: b.sessionId }),
      ]);
      // Still undecided until the execution is confirmed gone.
      const [open] = await db
        .select({ id: turns.id, status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, b.sessionId));
      expect(open?.status).toBe("running");
      if (!open) throw new Error("turn missing");
      // A request the lost worker raised and nobody can answer any more.
      await db.insert(pendingRequests).values({
        requestId: `req-${crypto.randomUUID()}`,
        sessionId: b.sessionId,
        turnId: open.id,
        attemptId: b.claimed.attempt_id,
        kind: "permission",
        payload: {},
        inputHash: "h",
        expiresAt: new Date(Date.now() + 60_000),
      });

      await confirmExecutionGone(db, b.executionId);
      const [request] = await db
        .select({ resolvedAt: pendingRequests.resolvedAt })
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, b.sessionId));
      expect(request?.resolvedAt).not.toBeNull();
      const [turn] = await db
        .select({
          status: turns.status,
          terminalReason: turns.terminalReason,
          outcomeUnknown: turns.outcomeUnknown,
        })
        .from(turns)
        .where(eq(turns.sessionId, b.sessionId));
      expect(turn).toEqual({
        status: "failed",
        terminalReason: "worker_gone",
        outcomeUnknown: false,
      });
      const session = await sessionRow(b.sessionId);
      expect(session.admissionState).toBe("active");
      expect(session.status).toBe("idle");
      // Nothing runs the gone turn again by itself.
      expect(
        await db
          .select()
          .from(unassignedSessions)
          .where(eq(unassignedSessions.sessionId, b.sessionId)),
      ).toHaveLength(0);
    });
  }

  test(
    "a heartbeat that lands first keeps the lease; an attempt already released is only closed",
    async () => {
      const alive = await bound("alive");
      // Each wait leaves the same margin to the deadline it must beat.
      await sleep(LEASE_TTL_MS * 0.55);
      await gateway.heartbeat(alive.token, {
        ...alive.scope,
        attempt_state: "running",
      });
      // Past the original lease, inside the extended one.
      await sleep(LEASE_TTL_MS * 0.55);
      expect(await reconcileExpiredLeases(db, { now: clock })).toEqual([]);

      const gone = await bound("released");
      await gateway.release(gone.principal, { ...gone.scope, reason: "idle" });
      await sleep(LEASE_TTL_MS + 100);
      // release already moved the epoch and ended the attempt: nothing to do
      // for it (the still-bound session from above expires here instead).
      expect(
        await reconcileExpiredLeases(db, { now: clock }),
      ).not.toContainEqual(
        expect.objectContaining({ attemptId: gone.claimed.attempt_id }),
      );
      const [attempt] = await db
        .select({ state: attempts.state })
        .from(attempts)
        .where(eq(attempts.id, gone.claimed.attempt_id));
      expect(attempt?.state).toBe("exited");
    },
    LEASE_TTL_MS * 5,
  );
});
