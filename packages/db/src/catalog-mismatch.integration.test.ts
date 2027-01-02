import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ClaimCatalog,
  type ClaimResult,
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  hashWorkerToken,
  type LaunchIntent,
  type ManagedExecution,
  runScheduler,
  type TerminateExecutionResult,
  unclaimedExit,
} from "@werft-ai/platform";
import type { ImageRuntime } from "@werft-ai/runtime-core";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresSchedulerStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  events,
  executions,
  providerConnections,
  receipts,
  sessions,
  settingsGeneration,
  slackOutbox,
  turns,
  unassignedSessions,
  workerLaunches,
} from "./schema.ts";
import { insertUnreservedLaunch, TEST_QUEUE } from "./testing/launches.ts";
import { fixtureSessionThread } from "./testing/session-thread.ts";
import {
  fixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  TEST_RUNTIME_VERSION,
  testClaimCatalog,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const LIMITS = { storageLimitBytes: 1e15 };
const REGISTERED = "https://example.invalid/app.git";
const MOVED_TO = "https://moved.invalid/app.git";
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 };
// Ahead of every write here: a host behind its settings fails nothing.
const CAUGHT_UP = Number.MAX_SAFE_INTEGER;

type Bound = Extract<ClaimResult, { binding: unknown }>["binding"];

/** A model the connection lists once the session's own is taken off. */
const NEWER = "claude-newer";

/** This host's catalog with `sample-app` registered at each of `urls`. */
const catalogAt = (...urls: string[]): ClaimCatalog =>
  testClaimCatalog(
    urls.map((url) => ({ repositoryId: "sample-app", url, branch: "main" })),
  );

/**
 * A daemon whose containers claim once started (`startWorkers`, between
 * passes), against the gateway's catalog as it stands: what a real worker
 * does first, minus the process around it.
 */
class ClaimingBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  readonly running = new Map<string, ManagedExecution>();
  readonly claims: Array<{
    sessionId: string;
    outcome: ClaimResult["outcome"];
  }> = [];
  /** What each claim that bound a session was handed, oldest first. */
  readonly bound: Bound[] = [];
  runnable: ClaimCatalog = catalogAt(REGISTERED);
  private readonly starting: Array<{ intent: LaunchIntent; nonce: string }> =
    [];

  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string): Promise<string> {
    return reference;
  }

  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    const nonce = await intent.issueBootstrapNonce();
    const providerRef = `ctr-${intent.executionId}`;
    this.running.set(intent.executionId, {
      current: true,
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef,
      sessionId: intent.sessionId,
      state: "running",
    });
    this.starting.push({ intent, nonce });
    return { created: true, providerRef, state: "running" };
  }

  async startWorkers(): Promise<void> {
    for (const { intent, nonce } of this.starting.splice(0)) {
      const result = await createPostgresWorkerUnitOfWork(this.db).claimAtomic({
        settingsGeneration: CAUGHT_UP,
        unsettledRepositoryIds: new Set(),
        unsettledConnectionIds: new Set(),
        runnable: this.runnable,
        budget: { costUsd: 1_000, tokens: null },
        nonceHash: hashWorkerToken(nonce),
        executionId: intent.executionId,
        executionGeneration: intent.generation,
        attemptId: `att_${randomUUID()}`,
        credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
        credentialTtlMs: 60_000,
        egress: {
          providerHash: hashWorkerToken(`wep-${randomUUID()}`),
          repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
          objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
          bindingsOf: () => ({
            provider: "provider",
            repository: "repository",
            object_store: "sessions/s/",
          }),
        },
        leaseTtlMs: 60_000,
        now: new Date(),
      });
      this.claims.push({
        sessionId: intent.sessionId,
        outcome: result.outcome,
      });
      if (result.outcome === "claimed") this.bound.push(result.binding);
    }
  }

  async inspect(ref: ExecutionRef): Promise<ExecutionObservation> {
    const found = this.running.get(ref.executionId);
    return found
      ? {
          found: true,
          observedAt: new Date(),
          providerRef: found.providerRef,
          state: "running",
        }
      : {
          found: false,
          observedAt: new Date(),
          providerRef: null,
          state: "unknown",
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

integration("claim against a catalog that dropped the pair", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  // One database per test: a slot another test left held would decide what
  // the next pass launches.
  beforeEach(async () => {
    database = await createTempDatabase({ prefix: "catalog_mismatch_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterEach(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const inputs = () => createPostgresSessionUnitOfWork(db);
  const store = () =>
    createPostgresSchedulerStore(db, {
      connectForLock: () => pool.connect(),
      sessionBudget: { costUsd: 1_000, tokens: null },
    });

  async function queuedSession(url = REGISTERED) {
    const ownerId = randomUUID();
    const result = await inputs().acceptInputAtomic({
      principal: { ownerId },
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      agentReleaseId: await fixtureRelease(db),
      model: TEST_MODEL,
      repository: { id: "sample-app", url, branch: "main" },
      message: "first input",
      limits: LIMITS,
    });
    if (result.outcome !== "accepted") throw new Error(result.outcome);
    return { ...result.response, ownerId };
  }

  function append(session: { ownerId: string; session_id: string }) {
    return inputs().appendInputAtomic({
      principal: { ownerId: session.ownerId },
      sessionId: session.session_id,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "again",
      limits: LIMITS,
    });
  }

  const pass = (backend: ClaimingBackend, slotLimit: number) =>
    runScheduler({
      backend,
      image: "worker:test",
      installedIsolation: { standard: true, highest: false },
      logger: { error: () => {}, info: () => {}, warn: () => {} },
      resources: RESOURCES,
      slotLimit,
      store: store(),
    });

  async function sessionRow(sessionId: string) {
    const [row] = await db
      .select({
        admission: sessions.admissionState,
        podId: sessions.podId,
        status: sessions.status,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return row;
  }

  test("slot 1: a session the catalog dropped is failed at its first claim and the next session launches in the following pass", async () => {
    const backend = new ClaimingBackend(db);
    // Created against a URL the catalog has since moved away from, and
    // signalled first so it heads the queue.
    const dropped = await queuedSession(MOVED_TO);
    const healthy = await queuedSession();

    const first = await pass(backend, 1);
    expect(first.launched).toHaveLength(1);
    await backend.startWorkers();
    expect(backend.claims).toEqual([
      { sessionId: dropped.session_id, outcome: "catalog_mismatch" },
    ]);

    const second = await pass(backend, 1);
    expect(second.killed).toHaveLength(1);
    expect(second.launched).toHaveLength(1);
    await backend.startWorkers();
    expect(backend.claims.at(-1)).toEqual({
      sessionId: healthy.session_id,
      outcome: "claimed",
    });
    expect(backend.running.size).toBe(1);
    // One launch, not the failure limit's worth of them.
    expect(
      backend.claims.filter((c) => c.sessionId === dropped.session_id),
    ).toHaveLength(1);

    // What the session's reader sees.
    expect(await sessionRow(dropped.session_id)).toEqual({
      admission: "active",
      podId: null,
      status: "failed",
    });
    const [turn] = await db
      .select({ reason: turns.terminalReason, status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, dropped.session_id));
    expect(turn).toEqual({ reason: "catalog_mismatch", status: "failed" });
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, dropped.receipt_id));
    expect(receipt?.status).toBe("failed");
    expect(receipt?.error).toMatchObject({ code: "CATALOG_MISMATCH" });
    const status = await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.sessionId, dropped.session_id),
          eq(events.type, "status"),
        ),
      )
      .orderBy(asc(events.id));
    expect(status.at(-1)?.payload).toMatchObject({
      phase: "failed",
      code: "CATALOG_MISMATCH",
      failed_turn_count: 1,
    });
    // The stored URL may carry a credential; only ids are named.
    expect(JSON.stringify([receipt?.error, status])).not.toContain(
      "moved.invalid",
    );
    const [launch] = await db
      .select({
        count: workerLaunches.launchFailureCount,
        error: workerLaunches.lastLaunchError,
        nonce: workerLaunches.nonceHash,
        released: workerLaunches.slotReleasedAt,
      })
      .from(workerLaunches)
      .where(eq(workerLaunches.sessionId, dropped.session_id));
    expect(launch?.count).toBe(1);
    expect(launch?.error).toContain("sample-app");
    expect(launch?.nonce).toBeNull();
    expect(launch?.released).not.toBeNull();
  }, 60_000);

  test("new input runs the session again once the catalog allows it; until then it fails again at once", async () => {
    const backend = new ClaimingBackend(db);
    const dropped = await queuedSession(MOVED_TO);
    await pass(backend, 1);
    await backend.startWorkers();
    await pass(backend, 1);
    await backend.startWorkers();
    expect(backend.running.size).toBe(0);
    expect((await sessionRow(dropped.session_id))?.status).toBe("failed");

    // Nothing reruns on its own, even with the catalog back.
    backend.runnable = catalogAt(REGISTERED, MOVED_TO);
    expect((await pass(backend, 1)).launched).toEqual([]);
    await backend.startWorkers();

    backend.runnable = catalogAt(REGISTERED);
    expect((await append(dropped)).outcome).toBe("accepted");
    await pass(backend, 1);
    await backend.startWorkers();
    expect(backend.claims.at(-1)?.outcome).toBe("catalog_mismatch");
    await pass(backend, 1);
    await backend.startWorkers();
    expect(backend.running.size).toBe(0);

    backend.runnable = catalogAt(REGISTERED, MOVED_TO);
    expect((await append(dropped)).outcome).toBe("accepted");
    expect((await sessionRow(dropped.session_id))?.status).toBe("queued");
    await pass(backend, 1);
    await backend.startWorkers();
    expect(backend.claims.at(-1)).toEqual({
      sessionId: dropped.session_id,
      outcome: "claimed",
    });
    // The turns that failed stay failed; only the last one is delivered.
    const statuses = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, dropped.session_id))
      .orderBy(asc(turns.sequence));
    expect(statuses.map((t) => t.status)).toEqual([
      "failed",
      "failed",
      "queued",
    ]);
  }, 60_000);

  test("a resuming session's launch fails the resume to an operator and keeps its input", async () => {
    const session = await queuedSession(MOVED_TO);
    const intent = await store().reserveLaunch({
      backend: "local_docker",
      queue: TEST_QUEUE,
      image: "worker:test",
      now: new Date(),
      resources: RESOURCES,
      sessionId: session.session_id,
      slotLimit: 1_000,
    });
    if (!intent) throw new Error("no reservation");
    const nonce = await store().issueBootstrapNonce(intent);
    await db
      .update(sessions)
      .set({ admissionState: "resuming" })
      .where(eq(sessions.id, session.session_id));

    const result = await createPostgresWorkerUnitOfWork(db).claimAtomic({
      settingsGeneration: CAUGHT_UP,
      unsettledRepositoryIds: new Set(),
      unsettledConnectionIds: new Set(),
      runnable: catalogAt(REGISTERED),
      budget: { costUsd: 1_000, tokens: null },
      nonceHash: hashWorkerToken(nonce),
      executionId: intent.executionId,
      executionGeneration: intent.generation,
      attemptId: `att_${randomUUID()}`,
      credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
      credentialTtlMs: 60_000,
      egress: {
        providerHash: hashWorkerToken(`wep-${randomUUID()}`),
        repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
        objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
        bindingsOf: () => ({
          provider: "provider",
          repository: "repository",
          object_store: "sessions/s/",
        }),
      },
      leaseTtlMs: 60_000,
      now: new Date(),
    });
    expect(result.outcome).toBe("catalog_mismatch");
    expect(await sessionRow(session.session_id)).toEqual({
      admission: "recovery_required",
      podId: null,
      status: "failed",
    });
    const [turn] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, session.session_id));
    expect(turn?.status).toBe("queued");
    const status = await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.sessionId, session.session_id),
          eq(events.type, "status"),
        ),
      )
      .orderBy(asc(events.id));
    expect(status.at(-1)?.payload).toMatchObject({
      admission_state: "recovery_required",
      resume_failed: { code: "CATALOG_MISMATCH" },
    });
    const [execution] = await db
      .select({ desired: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, intent.executionId));
    expect(execution?.desired).toBe("terminated");
  });

  test("a session with a context gap goes to an operator instead, its input kept", async () => {
    const session = await queuedSession(MOVED_TO);
    // Turn 1 ran and no checkpoint covers it; turn 2 waits.
    await db
      .update(turns)
      .set({ status: "completed", deliveryStartedAt: new Date() })
      .where(eq(turns.sessionId, session.session_id));
    const appended = await append(session);
    if (appended.outcome !== "accepted") throw new Error(appended.outcome);
    const intent = await store().reserveLaunch({
      backend: "local_docker",
      queue: TEST_QUEUE,
      image: "worker:test",
      now: new Date(),
      resources: RESOURCES,
      sessionId: session.session_id,
      slotLimit: 1_000,
    });
    if (!intent) throw new Error("no reservation");
    const nonce = await store().issueBootstrapNonce(intent);

    const result = await createPostgresWorkerUnitOfWork(db).claimAtomic({
      settingsGeneration: CAUGHT_UP,
      unsettledRepositoryIds: new Set(),
      unsettledConnectionIds: new Set(),
      runnable: catalogAt(REGISTERED),
      budget: { costUsd: 1_000, tokens: null },
      nonceHash: hashWorkerToken(nonce),
      executionId: intent.executionId,
      executionGeneration: intent.generation,
      attemptId: `att_${randomUUID()}`,
      credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
      credentialTtlMs: 60_000,
      egress: {
        providerHash: hashWorkerToken(`wep-${randomUUID()}`),
        repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
        objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
        bindingsOf: () => ({
          provider: "provider",
          repository: "repository",
          object_store: "sessions/s/",
        }),
      },
      leaseTtlMs: 60_000,
      now: new Date(),
    });
    expect(result.outcome).toBe("context_gap");
    expect(await sessionRow(session.session_id)).toEqual({
      admission: "recovery_required",
      podId: null,
      status: "failed",
    });
    const queued = await db
      .select({ status: turns.status })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, session.session_id),
          eq(turns.status, "queued"),
        ),
      );
    expect(queued).toHaveLength(1);
    const [launch] = await db
      .select({ failures: workerLaunches.launchFailureCount })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(launch?.failures).toBe(0);
    const [execution] = await db
      .select({ desired: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, intent.executionId));
    expect(execution?.desired).toBe("terminated");
  });

  describe("a session whose model left its connection's list", () => {
    /** The catalog once the session's model is off the list, a newer one on. */
    const modelOff = () =>
      testClaimCatalog(
        [{ repositoryId: "sample-app", url: REGISTERED, branch: "main" }],
        [NEWER],
      );

    /** The key of the stop's notice in the session's thread, less its turn. */
    async function threadOf(session: { session_id: string }) {
      const { linkId, workspaceId } = await fixtureSessionThread(
        db,
        session.session_id,
      );
      return `model-not-allowed:${workspaceId}:${session.session_id}:${linkId}`;
    }

    /** What the stop left: the session, its line, its input, what it told. */
    async function left(session: { session_id: string; receipt_id: string }) {
      const queued = await db
        .select({ id: turns.id, status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, session.session_id))
        .orderBy(asc(turns.sequence));
      const inLine = await db
        .select({ sessionId: unassignedSessions.sessionId })
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, session.session_id));
      const [receipt] = await db
        .select({ status: receipts.status })
        .from(receipts)
        .where(eq(receipts.id, session.receipt_id));
      const stops = (
        await db
          .select({ payload: events.payload })
          .from(events)
          .where(eq(events.sessionId, session.session_id))
          .orderBy(asc(events.id))
      )
        .map((event) => event.payload as Record<string, unknown>)
        .filter((payload) => payload.code === "MODEL_NOT_ALLOWED")
        .map(({ model, cause, connection_id }) => ({
          model,
          cause,
          connection_id,
        }));
      const notices = await db
        .select({ kind: slackOutbox.kind, dedupeKey: slackOutbox.dedupeKey })
        .from(slackOutbox)
        .where(eq(slackOutbox.sessionId, session.session_id))
        .orderBy(asc(slackOutbox.createdAt));
      return {
        row: await sessionRow(session.session_id),
        turns: queued.map((turn) => turn.status),
        turnIds: queued.map((turn) => turn.id),
        inLine: inLine.length,
        receipt: receipt?.status,
        stops,
        notices,
      };
    }

    const STOP = {
      model: TEST_MODEL,
      cause: "model_removed",
      connection_id: TEST_CONNECTION_ID,
    };
    const STOPPED = { admission: "active", podId: null, status: "failed" };

    /** One pass that launches the session and its worker's refused claim. */
    async function stoppedAtClaim(
      backend: ClaimingBackend,
      session: { session_id: string },
    ) {
      const claimsBefore = backend.claims.length;
      expect((await pass(backend, 1)).launched).toHaveLength(1);
      await backend.startWorkers();
      expect(backend.claims.slice(claimsBefore)).toEqual([
        { sessionId: session.session_id, outcome: "catalog_mismatch" },
      ]);
      // The refused launch is killed, and what stays queued launches no
      // other: the session waits for its next message.
      const after = await pass(backend, 1);
      expect(after.killed).toHaveLength(1);
      expect(after.launched).toEqual([]);
      expect((await pass(backend, 1)).launched).toEqual([]);
      await backend.startWorkers();
      expect(backend.claims).toHaveLength(claimsBefore + 1);
      expect(backend.running.size).toBe(0);
    }

    test("is stopped at each message it is sent: its input stays queued, the stream and its thread are told once for each, and no pass launches it in between", async () => {
      const backend = new ClaimingBackend(db);
      backend.runnable = modelOff();
      const session = await queuedSession();
      const notice = await threadOf(session);

      await stoppedAtClaim(backend, session);
      const first = await left(session);
      expect(first).toMatchObject({
        row: STOPPED,
        turns: ["queued"],
        inLine: 0,
        stops: [STOP],
      });
      // The input is not failed: its receipt stays as it was accepted.
      expect(first.receipt).not.toBe("failed");
      expect(first.notices).toEqual([
        { kind: "model_notice", dedupeKey: `${notice}:${first.turnIds[0]}` },
      ]);

      expect((await append(session)).outcome).toBe("accepted");
      expect((await sessionRow(session.session_id))?.status).toBe("queued");
      await stoppedAtClaim(backend, session);
      const second = await left(session);
      expect(second).toMatchObject({
        row: STOPPED,
        turns: ["queued", "queued"],
        inLine: 0,
        stops: [STOP, STOP],
      });
      expect(second.receipt).not.toBe("failed");
      // Once for the message that met the stop, not once for the thread.
      expect(second.notices).toEqual([
        { kind: "model_notice", dedupeKey: `${notice}:${second.turnIds[0]}` },
        { kind: "model_notice", dedupeKey: `${notice}:${second.turnIds[1]}` },
      ]);
    }, 60_000);

    test("runs from the message that waited once the model is listed and another message is sent; listing the model alone launches nothing", async () => {
      const backend = new ClaimingBackend(db);
      backend.runnable = modelOff();
      const session = await queuedSession();
      await stoppedAtClaim(backend, session);

      backend.runnable = catalogAt(REGISTERED);
      expect((await pass(backend, 1)).launched).toEqual([]);
      await backend.startWorkers();
      expect(await left(session)).toMatchObject({
        row: STOPPED,
        turns: ["queued"],
        inLine: 0,
      });

      expect((await append(session)).outcome).toBe("accepted");
      expect((await pass(backend, 1)).launched).toHaveLength(1);
      await backend.startWorkers();
      expect(backend.claims.at(-1)).toEqual({
        sessionId: session.session_id,
        outcome: "claimed",
      });
      const binding = backend.bound.at(-1);
      if (!binding) throw new Error("nothing bound");
      const next = await createPostgresWorkerUnitOfWork(db).nextInputAtomic({
        fence: {
          sessionId: binding.sessionId,
          attemptId: binding.attemptId,
          leaseEpoch: binding.leaseEpoch,
          executionGeneration: binding.executionGeneration,
          authRevision: binding.authRevision,
        },
        now: new Date(),
        budget: { costUsd: 1_000, tokens: null },
        runnable: backend.runnable,
      });
      expect(next).toMatchObject({
        outcome: "ok",
        input: { message: "first input" },
      });
      // Nothing that waited was failed, and the stop is said once.
      expect(await left(session)).toMatchObject({
        turns: ["running", "queued"],
        stops: [STOP],
      });
    }, 60_000);
  });

  describe("leaves everything alone when the pair is not what stops the claim", () => {
    async function reserved(sessionId: string, imageRuntime?: ImageRuntime) {
      const intent = await store().reserveLaunch({
        backend: "local_docker",
        queue: TEST_QUEUE,
        image: "worker:test",
        ...(imageRuntime === undefined ? {} : { imageRuntime }),
        now: new Date(),
        resources: RESOURCES,
        sessionId,
        slotLimit: 1_000,
      });
      if (!intent) throw new Error("no reservation");
      const ref = {
        executionId: intent.executionId,
        generation: intent.generation,
      };
      const nonce = await store().issueBootstrapNonce(ref);
      return { ref, nonce };
    }

    function claim(
      launch: { ref: ExecutionRef; nonce: string },
      costLimitUsd = 1_000,
      unsettledConnectionIds: ReadonlySet<string> = new Set(),
      settings: {
        generation?: number | null;
        unsettledRepositoryIds?: ReadonlySet<string>;
        runtimeVersions?: ClaimCatalog["runtimeVersions"];
        imageRuntime?: ImageRuntime;
        /** The connection's list, when it is not the session's own model. */
        models?: readonly string[];
        /** The claiming host's clock. */
        now?: Date;
      } = {},
    ) {
      return createPostgresWorkerUnitOfWork(db).claimAtomic({
        settingsGeneration:
          settings.generation === undefined ? CAUGHT_UP : settings.generation,
        unsettledRepositoryIds: settings.unsettledRepositoryIds ?? new Set(),
        unsettledConnectionIds,
        runnable: {
          ...testClaimCatalog(
            [{ repositoryId: "sample-app", url: REGISTERED, branch: "main" }],
            settings.models,
          ),
          runtimeVersions: settings.runtimeVersions ?? null,
        },
        budget: { costUsd: costLimitUsd, tokens: null },
        ...(settings.imageRuntime === undefined
          ? {}
          : { imageRuntime: settings.imageRuntime }),
        nonceHash: hashWorkerToken(launch.nonce),
        executionId: launch.ref.executionId,
        executionGeneration: launch.ref.generation,
        attemptId: `att_${randomUUID()}`,
        credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
        credentialTtlMs: 60_000,
        egress: {
          providerHash: hashWorkerToken(`wep-${randomUUID()}`),
          repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
          objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
          bindingsOf: () => ({
            provider: "provider",
            repository: "repository",
            object_store: "sessions/s/",
          }),
        },
        leaseTtlMs: 60_000,
        now: settings.now ?? new Date(),
      });
    }

    async function untouched(sessionId: string, ref: ExecutionRef) {
      expect((await sessionRow(sessionId))?.status).toBe("queued");
      const [signal] = await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId));
      expect(signal).toBeDefined();
      const [launch] = await db
        .select({
          count: workerLaunches.launchFailureCount,
          nonce: workerLaunches.nonceHash,
        })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, ref.executionId));
      expect(launch?.count).toBe(0);
      expect(launch?.nonce).not.toBeNull();
    }

    test("a session that is not active", async () => {
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      await db
        .update(sessions)
        .set({ admissionState: "paused" })
        .where(eq(sessions.id, session.session_id));
      expect((await claim(launch)).outcome).toBe("no_session");
      await untouched(session.session_id, launch.ref);
    });

    test("a launch already asked to go", async () => {
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      await db
        .update(executions)
        .set({ desiredState: "terminated" })
        .where(eq(executions.id, launch.ref.executionId));
      expect((await claim(launch)).outcome).toBe("no_session");
      await untouched(session.session_id, launch.ref);
    });

    // A session of a newer image during a rolling upgrade: the replica that
    // ships its runtime version runs it, and this one must not fail it.
    test("a runtime version this image does not ship", async () => {
      const session = await queuedSession(REGISTERED);
      const launch = await reserved(session.session_id);
      expect(
        (
          await claim(launch, 1_000, new Set(), {
            runtimeVersions: [{ kind: "claude_agent_sdk", version: "0.0.1" }],
          })
        ).outcome,
      ).toBe("no_session");
      await untouched(session.session_id, launch.ref);
    });

    // An image of the other engine that happens to ship the same version
    // string does not run the session.
    test("its runtime version under another kind", async () => {
      const session = await queuedSession(REGISTERED);
      const launch = await reserved(session.session_id);
      expect(
        (
          await claim(launch, 1_000, new Set(), {
            runtimeVersions: [
              { kind: "codex_app_server", version: TEST_RUNTIME_VERSION },
            ],
          })
        ).outcome,
      ).toBe("no_session");
      await untouched(session.session_id, launch.ref);
    });

    // A worker runs one engine: by the one it reports, else by the one its
    // launch was reserved for (an older build reports none).
    describe("a worker of another engine", () => {
      const bothEngines = [
        {
          kind: "claude_agent_sdk",
          version: TEST_RUNTIME_VERSION,
          engine: "claude",
        },
        {
          kind: "codex_app_server",
          version: TEST_RUNTIME_VERSION,
          engine: "codex",
        },
      ];
      const runtimeOf = (engine: string): ImageRuntime => ({
        engine,
        sdkVersion: TEST_RUNTIME_VERSION,
        cliVersion: TEST_RUNTIME_VERSION,
        profileDigestScheme: 1,
      });

      test("by the engine it reports", async () => {
        const session = await queuedSession(REGISTERED);
        const launch = await reserved(session.session_id);
        expect(
          (
            await claim(launch, 1_000, new Set(), {
              runtimeVersions: bothEngines,
              imageRuntime: runtimeOf("codex"),
            })
          ).outcome,
        ).toBe("no_session");
        await untouched(session.session_id, launch.ref);
        expect(
          (
            await claim(launch, 1_000, new Set(), {
              runtimeVersions: bothEngines,
              imageRuntime: runtimeOf("claude"),
            })
          ).outcome,
        ).toBe("claimed");
      });

      test("by its launch's engine when it reports none", async () => {
        const session = await queuedSession(REGISTERED);
        const launch = await reserved(session.session_id, runtimeOf("codex"));
        expect(
          (
            await claim(launch, 1_000, new Set(), {
              runtimeVersions: bothEngines,
            })
          ).outcome,
        ).toBe("no_session");
        await untouched(session.session_id, launch.ref);
      });
    });

    // A connection another replica may hold the credential of; that replica
    // runs the session.
    test("a connection this host could not resolve, until a worker of the launch left with the session unclaimed", async () => {
      const unreadable = new Set([TEST_CONNECTION_ID]);
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      expect((await claim(launch, 1_000, unreadable)).outcome).toBe(
        "no_session",
      );
      await untouched(session.session_id, launch.ref);

      const failed = (launchFailureCount: number, lastLaunchError: string) =>
        db
          .update(workerLaunches)
          .set({ launchFailureCount, lastLaunchError })
          .where(eq(workerLaunches.executionId, launch.ref.executionId));
      for (const [index, error] of [
        "the provider never answered the launch and no resource was created",
        unclaimedExit({ exitCode: 1, terminationReason: "Error" }),
        unclaimedExit({}),
      ].entries()) {
        await failed(index + 1, error);
        expect((await claim(launch, 1_000, unreadable)).outcome).toBe(
          "no_session",
        );
      }

      await failed(
        4,
        unclaimedExit({ exitCode: 0, terminationReason: "Completed" }),
      );
      expect((await claim(launch, 1_000, unreadable)).outcome).toBe(
        "catalog_mismatch",
      );
      const [turn] = await db
        .select({ reason: turns.terminalReason, status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, session.session_id));
      expect(turn).toEqual({ reason: "catalog_mismatch", status: "failed" });
    });

    async function settingsGenerationNow() {
      const [row] = await db
        .select({ generation: settingsGeneration.generation })
        .from(settingsGeneration);
      if (!row) throw new Error("no settings generation row");
      return row.generation;
    }

    test("installation settings written after this host's read", async () => {
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      const read = await settingsGenerationNow();
      const id = `conn_${randomUUID().slice(0, 8)}`;
      await db.insert(providerConnections).values({
        id,
        definition: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "api_key", stored: `connection:${id}` },
        },
        credentialSource: "stored",
        origin: "import",
      });
      const now = await settingsGenerationNow();
      expect(now).toBeGreaterThan(read);
      expect(
        (await claim(launch, 1_000, undefined, { generation: read })).outcome,
      ).toBe("no_session");
      await untouched(session.session_id, launch.ref);
      expect(
        (await claim(launch, 1_000, undefined, { generation: now })).outcome,
      ).toBe("catalog_mismatch");
    });

    test("a host that read no settings", async () => {
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      expect(
        (await claim(launch, 1_000, undefined, { generation: null })).outcome,
      ).toBe("no_session");
      await untouched(session.session_id, launch.ref);
    });

    test("a settings write in flight is not waited for", async () => {
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      const current = await settingsGenerationNow();
      const writer = await pool.connect();
      try {
        await writer.query("BEGIN");
        // As a settings import: one row written, the generation held.
        await writer.query(
          `INSERT INTO provider_connections (id, definition, credential_source, origin) VALUES ('in_flight', '{"auth":{"stored":"connection:in_flight"}}', 'stored', 'import')`,
        );
        const claiming = claim(launch, 1_000, undefined, {
          generation: current,
        });
        const settled = await Promise.race([
          claiming.then(() => true),
          Bun.sleep(1_000).then(() => false),
        ]);
        await writer.query("COMMIT");
        expect(settled).toBe(true);
        expect((await claiming).outcome).toBe("no_session");
      } finally {
        await writer.query("ROLLBACK").catch(() => undefined);
        writer.release();
        await db
          .delete(providerConnections)
          .where(eq(providerConnections.id, "in_flight"));
      }
      await untouched(session.session_id, launch.ref);
    });

    test("a repository whose credential this host cannot read", async () => {
      const session = await queuedSession(MOVED_TO);
      const launch = await reserved(session.session_id);
      const [row] = await db
        .select({ repositoryId: sessions.repositoryId })
        .from(sessions)
        .where(eq(sessions.id, session.session_id));
      if (!row?.repositoryId) throw new Error("session has no repository");
      const unsettledRepositoryIds = new Set([row.repositoryId]);
      expect(
        (await claim(launch, 1_000, undefined, { unsettledRepositoryIds }))
          .outcome,
      ).toBe("no_session");
      await untouched(session.session_id, launch.ref);
      expect((await claim(launch)).outcome).toBe("catalog_mismatch");
    });

    /** What the session's input and its stream say after a claim. */
    async function inputOf(session: {
      session_id: string;
      receipt_id: string;
    }) {
      const queued = await db
        .select({ status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, session.session_id));
      const [receipt] = await db
        .select({ status: receipts.status })
        .from(receipts)
        .where(eq(receipts.id, session.receipt_id));
      const stops = (
        await db
          .select({ payload: events.payload })
          .from(events)
          .where(eq(events.sessionId, session.session_id))
          .orderBy(asc(events.id))
      )
        .map((event) => event.payload as Record<string, unknown>)
        .filter((payload) => payload.code === "MODEL_NOT_ALLOWED")
        .map((payload) => payload.cause);
      return {
        status: (await sessionRow(session.session_id))?.status,
        turns: queued.map((turn) => turn.status),
        receipt: receipt?.status,
        stops,
      };
    }

    type InputState = Awaited<ReturnType<typeof inputOf>>;
    const WAITING: InputState = {
      status: "queued",
      turns: ["queued"],
      receipt: "accepted",
      stops: [],
    };
    const MODEL_STOPPED: InputState = {
      status: "failed",
      turns: ["queued"],
      receipt: "accepted",
      stops: ["model_removed"],
    };

    // Taken from its requester between the reservation and the claim. A
    // takeover has no end, so the session is not left to wait for it.
    test("a session whose model left its list and that awaits a takeover since its launch was reserved stops for the model's removal at once", async () => {
      const session = await queuedSession();
      const launch = await reserved(session.session_id);
      await db
        .update(sessions)
        .set({ takeoverRequiredAt: new Date() })
        .where(eq(sessions.id, session.session_id));
      expect(
        (await claim(launch, 1_000, new Set(), { models: [NEWER] })).outcome,
      ).toBe("catalog_mismatch");
      expect(await inputOf(session)).toEqual(MODEL_STOPPED);
    });

    test("a session whose model left its list and whose restore backoff runs past the database clock is left in line, though the claiming host's clock is past the backoff's end", async () => {
      const session = await queuedSession();
      const launch = await reserved(session.session_id);
      await db
        .update(sessions)
        .set({ restoreRetryAt: sql`clock_timestamp() + interval '1 hour'` })
        .where(eq(sessions.id, session.session_id));
      expect(
        (
          await claim(launch, 1_000, new Set(), {
            models: [NEWER],
            now: new Date(Date.now() + 2 * 3_600_000),
          })
        ).outcome,
      ).toBe("no_session");
      await untouched(session.session_id, launch.ref);
      expect(await inputOf(session)).toEqual(WAITING);
    });

    test("a session whose model left its list and whose restore backoff began after its launch was reserved, until the backoff is over; then it stops for the model's removal", async () => {
      const session = await queuedSession();
      const launch = await reserved(session.session_id);
      await db
        .update(sessions)
        .set({ restoreRetryAt: sql`clock_timestamp() + interval '1 hour'` })
        .where(eq(sessions.id, session.session_id));
      const modelOff = { models: [NEWER] };
      expect((await claim(launch, 1_000, new Set(), modelOff)).outcome).toBe(
        "no_session",
      );
      await untouched(session.session_id, launch.ref);
      expect(await inputOf(session)).toEqual(WAITING);

      await db
        .update(sessions)
        .set({ restoreRetryAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(sessions.id, session.session_id));
      expect((await claim(launch, 1_000, new Set(), modelOff)).outcome).toBe(
        "catalog_mismatch",
      );
      expect(await inputOf(session)).toEqual(MODEL_STOPPED);
    });

    test("a session whose model is listed and that awaits a takeover since its launch was reserved, until the takeover ends; then its launch claims it", async () => {
      const session = await queuedSession();
      const launch = await reserved(session.session_id);
      await db
        .update(sessions)
        .set({ takeoverRequiredAt: new Date() })
        .where(eq(sessions.id, session.session_id));
      expect((await claim(launch)).outcome).toBe("no_session");
      await untouched(session.session_id, launch.ref);
      expect(await inputOf(session)).toEqual(WAITING);

      await db
        .update(sessions)
        .set({ takeoverRequiredAt: null })
        .where(eq(sessions.id, session.session_id));
      expect((await claim(launch)).outcome).toBe("claimed");
    });

    test("a session the catalog allows that has spent its budget", async () => {
      const session = await queuedSession();
      const launch = await reserved(session.session_id);
      await db
        .update(sessions)
        .set({ costUsd: 5 })
        .where(eq(sessions.id, session.session_id));
      expect((await claim(launch, 5)).outcome).toBe("no_session");
      await untouched(session.session_id, launch.ref);
    });

    test("a launch not reserved for one session", async () => {
      const session = await queuedSession(MOVED_TO);
      const pool = await insertUnreservedLaunch(db, { partition: "default" });
      const result = await claim({ ref: pool, nonce: pool.nonce });
      // Another session may be claimable; this one never is, and stays put.
      if (result.outcome === "claimed") {
        expect(result.binding.sessionId).not.toBe(session.session_id);
      } else {
        expect(result.outcome).toBe("no_session");
      }
      expect((await sessionRow(session.session_id))?.status).toBe("queued");
    });
  });
});
