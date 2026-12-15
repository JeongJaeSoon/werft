import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createLogger,
  MemoryLogSink,
  type StructuredLogger,
} from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresTurnInterrupts,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  executions,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresWorkerPendingStore } from "./pending-control.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

/**
 * What confirmExecutionGoneAtomic must keep however its steps are arranged:
 * one transaction, and its locks taken in one order.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000a");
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
const LIMITS = { storageLimitBytes: 1e15 };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let statements: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  statements = [];
  db = drizzle(client, {
    schema,
    logger: { logQuery: (query) => statements.push(query) },
  });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/** A worker whose turn is still open when its execution is seen gone. */
async function turnInFlight() {
  const worker = await claimedSession(db, gateway, OWNER);
  const first = await gateway.nextInput(worker.principal, worker.scope);
  if (!first.input) throw new Error("no input delivered");
  return worker;
}

/**
 * A worker between turns, its turn checkpointed, with input queued behind
 * it: once gone, its session is signalled for the next worker.
 */
async function idleWithInputQueued(options: { checkpointed?: boolean } = {}) {
  const worker = await turnInFlight();
  const { principal, scope } = worker;
  await gateway.finalize(principal, {
    ...scope,
    turn_id: "1",
    finalize_key: `${scope.attempt_id}:1`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint:
      options.checkpointed === false
        ? null
        : {
            revision: 0,
            manifest_ref: `manifests/${scope.session_id}/0`,
            manifest_sha256: createHash("sha256")
              .update("manifest")
              .digest("hex"),
          },
  });
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId: worker.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message: "next input",
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
  return worker;
}

/**
 * A turn that asked for a permission, with the answer already given: the
 * exit parks the request on its checkpoint and carries the turn on.
 */
async function answeredAskingTurn() {
  const pending = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
  });
  const worker = await claimedSession(db, pending, OWNER);
  const next = await pending.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const requestId = `req_${crypto.randomUUID()}`;
  await pending.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: next.input.turn_id,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
    checkpoint: {
      revision: 0,
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "c".repeat(64),
      answers_through: 0,
    },
  });
  await createPendingRequestService({
    authorization: createAuthorizationPolicy(),
    store: createPostgresPendingRequests(db),
  }).answer(OWNER, worker.sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "allow" },
  });
  return worker;
}

/** Every message of a failure and of the causes under it. */
function failureText(error: unknown): string {
  const messages: string[] = [];
  for (let e = error; e instanceof Error; e = e.cause) messages.push(e.message);
  return messages.join(" | ");
}

/** Everything the exit settles, as one comparable value. */
async function settledState(sessionId: string, executionId: string) {
  const [launch] = await db
    .select({ slotReleasedAt: workerLaunches.slotReleasedAt })
    .from(workerLaunches)
    .where(eq(workerLaunches.executionId, executionId));
  const [execution] = await db
    .select({ observed: executions.observedState })
    .from(executions)
    .where(eq(executions.id, executionId));
  const attemptStates = await db
    .select({ state: attempts.state })
    .from(attempts)
    .where(eq(attempts.executionId, executionId));
  const [session] = await db
    .select({
      executionId: sessions.executionId,
      leaseEpoch: sessions.leaseEpoch,
      admissionState: sessions.admissionState,
      status: sessions.status,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const turnStatuses = await db
    .select({ sequence: turns.sequence, status: turns.status })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);
  const signalled = await db
    .select({ sessionId: unassignedSessions.sessionId })
    .from(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, sessionId));
  return {
    slotReleased: launch?.slotReleasedAt != null,
    observed: execution?.observed,
    attempts: attemptStates.map(({ state }) => state),
    session,
    turns: turnStatuses,
    signalled: signalled.length,
  };
}

/** Makes every statement of `kind` on `table` fail, as a storage fault would. */
async function failEvery(kind: "INSERT" | "UPDATE", table: string) {
  await client.exec(`
    CREATE FUNCTION test_storage_fault() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'storage fault'; END $$;
    CREATE TRIGGER test_storage_fault BEFORE ${kind} ON ${table}
      FOR EACH STATEMENT EXECUTE FUNCTION test_storage_fault();
  `);
}

function confirm(executionId: string, logger?: StructuredLogger) {
  return createPostgresWorkerUnitOfWork(
    db,
    logger === undefined ? {} : { logger },
  ).confirmExecutionGoneAtomic({ executionId, now: new Date() });
}

/** A logger whose lines a test reads back, and the log lines of one metric. */
function logging() {
  const sink = new MemoryLogSink();
  const logger = createLogger({ sinks: [sink], level: "debug" });
  const counted = (metric: string) =>
    sink.records.filter((record) => record.fields?.metric === metric);
  return { counted, logger };
}

/** A new launch for the session, claimed through `claiming`. */
async function claimAgain(claiming: WorkerGateway, sessionId: string) {
  const launched = await launchSession(db, { sessionId });
  return claiming.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launched.executionId,
      execution_generation: launched.generation,
      credential: { kind: "launch_nonce", nonce: launched.nonce },
    },
  );
}

/**
 * The tables the transaction locks, by its first statement that locks a row
 * of each: a FOR UPDATE read, or a write.
 */
function lockOrder(logged: readonly string[]): string[] {
  const order: string[] = [];
  for (const statement of logged) {
    const text = statement.replace(/\s+/g, " ").trim();
    const table =
      /^update "(\w+)"/i.exec(text)?.[1] ??
      /^insert into "(\w+)"/i.exec(text)?.[1] ??
      /^delete from "(\w+)"/i.exec(text)?.[1] ??
      (/ for (update|no key update|share)\b/i.test(text)
        ? / from "(\w+)"/i.exec(text)?.[1]
        : undefined);
    if (table !== undefined && !order.includes(table)) order.push(table);
  }
  return order;
}

describe("confirmExecutionGoneAtomic: one transaction", () => {
  test("a fault in its last write, the next worker's signal, leaves every earlier step undone", async () => {
    const worker = await idleWithInputQueued();
    const before = await settledState(worker.sessionId, worker.executionId);
    await failEvery("INSERT", "unassigned_sessions");

    await expect(confirm(worker.executionId)).rejects.toThrow();

    expect(await settledState(worker.sessionId, worker.executionId)).toEqual(
      before,
    );
    expect(before.slotReleased).toBe(false);
    expect(before.session?.executionId).toBe(worker.executionId);
    expect(before.signalled).toBe(0);
  });

  test("a fault at the receipt of a turn its worker's going away failed leaves the turn, the attempt, the execution and the slot as they were", async () => {
    const worker = await turnInFlight();
    const before = await settledState(worker.sessionId, worker.executionId);
    await failEvery("UPDATE", "receipts");

    await expect(confirm(worker.executionId)).rejects.toThrow();

    expect(await settledState(worker.sessionId, worker.executionId)).toEqual(
      before,
    );
    expect(before.turns.map(({ status }) => status)).toEqual(["running"]);
  });

  test("a fault at the session's end state undoes the confirmed exit: the slot stays held and the execution unobserved", async () => {
    const worker = await turnInFlight();
    const before = await settledState(worker.sessionId, worker.executionId);
    await failEvery("UPDATE", "sessions");
    statements.length = 0;

    await expect(confirm(worker.executionId)).rejects.toThrow();

    const writes = statements
      .map((statement) => /^update "(\w+)"/i.exec(statement.trim())?.[1])
      .filter((table) => table !== undefined);
    expect(writes.indexOf("worker_launches")).toBeGreaterThanOrEqual(0);
    expect(writes.indexOf("executions")).toBeGreaterThanOrEqual(0);
    expect(writes.indexOf("turns")).toBeGreaterThanOrEqual(0);
    expect(writes.at(-1)).toBe("sessions");
    expect(await settledState(worker.sessionId, worker.executionId)).toEqual(
      before,
    );
    expect(before.slotReleased).toBe(false);
    expect(before.observed).not.toBe("terminated");
    expect(before.attempts).toEqual(["running"]);
    expect(before.turns.map(({ status }) => status)).toEqual(["running"]);
    expect(before.session?.admissionState).toBe("active");
  });

  test("a fault only in writeExitSession's own write, the one that drops the execution binding, rolls back every step before it", async () => {
    const worker = await turnInFlight();
    // The only sessions UPDATE of the exit that clears execution_id.
    await client.exec(`
      CREATE FUNCTION test_binding_drop_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'binding drop fault'; END $$;
      CREATE TRIGGER test_binding_drop_fault BEFORE UPDATE ON sessions
        FOR EACH ROW WHEN (OLD.execution_id IS NOT NULL AND NEW.execution_id IS NULL)
        EXECUTE FUNCTION test_binding_drop_fault();
    `);
    statements.length = 0;

    const failure = await confirm(worker.executionId).then(
      () => undefined,
      (error: unknown) => error,
    );

    // The fault is the one raised at that write, so every step before it ran.
    const messages: string[] = [];
    for (let e = failure; e instanceof Error; e = e.cause) {
      messages.push(e.message);
    }
    expect(messages.join(" | ")).toContain("binding drop fault");
    const writes = statements
      .map((statement) => /^update "(\w+)"/i.exec(statement.trim())?.[1])
      .filter((table) => table !== undefined);
    expect(writes.at(-1)).toBe("sessions");
    expect(writes).toContain("worker_launches");
    expect(writes).toContain("executions");
    expect(writes).toContain("attempts");
    expect(writes).toContain("turns");

    expect(await settledState(worker.sessionId, worker.executionId)).toEqual({
      slotReleased: false,
      observed: "running",
      attempts: ["running"],
      session: {
        executionId: worker.executionId,
        leaseEpoch: 1,
        admissionState: "active",
        status: "running",
      },
      turns: [{ sequence: 1, status: "running" }],
      signalled: 0,
    });
  });

  test("a fault only in the context gap's own event, raised after the pause's outcome, rolls back every step before it", async () => {
    const worker = await idleWithInputQueued({ checkpointed: false });
    await client.exec(`
      CREATE FUNCTION test_context_gap_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'context gap fault'; END $$;
      CREATE TRIGGER test_context_gap_fault BEFORE INSERT ON events
        FOR EACH ROW WHEN (NEW.payload->>'subtype' = 'context_gap_detected')
        EXECUTE FUNCTION test_context_gap_fault();
    `);
    statements.length = 0;
    const { counted, logger } = logging();

    const failure = await confirm(worker.executionId, logger).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failureText(failure)).toContain("context gap fault");
    // Rolled back, so nothing was raised to count.
    expect(counted("context_gaps_total")).toEqual([]);
    const writes = statements
      .map((statement) => /^update "(\w+)"/i.exec(statement.trim())?.[1])
      .filter((table) => table !== undefined);
    expect(writes).toContain("worker_launches");
    expect(writes).toContain("executions");
    expect(writes).toContain("attempts");
    expect(writes).toContain("sessions");
    expect(await settledState(worker.sessionId, worker.executionId)).toEqual({
      slotReleased: false,
      observed: "running",
      attempts: ["running"],
      session: {
        executionId: worker.executionId,
        leaseEpoch: 1,
        admissionState: "active",
        status: "idle",
      },
      turns: [
        { sequence: 1, status: "completed" },
        { sequence: 2, status: "queued" },
      ],
      signalled: 0,
    });
  });

  test("a fault only in the write that carries a parked answer on, a turn continuation, rolls back every step before it", async () => {
    const worker = await answeredAskingTurn();
    await client.exec(`
      CREATE FUNCTION test_parked_answer_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'parked answer fault'; END $$;
      CREATE TRIGGER test_parked_answer_fault BEFORE INSERT ON turn_continuations
        FOR EACH ROW EXECUTE FUNCTION test_parked_answer_fault();
    `);
    statements.length = 0;

    const failure = await confirm(worker.executionId).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failureText(failure)).toContain("parked answer fault");
    const writes = statements
      .map((statement) => /^update "(\w+)"/i.exec(statement.trim())?.[1])
      .filter((table) => table !== undefined);
    expect(writes).toContain("worker_launches");
    expect(writes).toContain("executions");
    expect(writes).toContain("attempts");
    expect(writes).toContain("turns");
    expect(writes).toContain("sessions");
    expect(await settledState(worker.sessionId, worker.executionId)).toEqual({
      slotReleased: false,
      observed: "running",
      attempts: ["running"],
      session: {
        executionId: worker.executionId,
        leaseEpoch: 1,
        admissionState: "active",
        status: "running",
      },
      turns: [{ sequence: 1, status: "running" }],
      signalled: 0,
    });
  });

  test("without the fault, both exits settle: the idle one signals its session, the one in flight fails its turn and keeps its session", async () => {
    const idle = await idleWithInputQueued();
    await confirm(idle.executionId);
    const idleAfter = await settledState(idle.sessionId, idle.executionId);
    expect(idleAfter.slotReleased).toBe(true);
    expect(idleAfter.observed).toBe("terminated");
    expect(idleAfter.session?.executionId).toBeNull();
    expect(idleAfter.signalled).toBe(1);

    const busy = await turnInFlight();
    await confirm(busy.executionId);
    const busyAfter = await settledState(busy.sessionId, busy.executionId);
    expect(busyAfter.attempts).toEqual(["lost"]);
    expect(busyAfter.turns.map(({ status }) => status)).toEqual(["failed"]);
    expect(busyAfter.session?.admissionState).toBe("active");
    expect(busyAfter.session?.status).toBe("idle");
    // Nothing runs the failed turn again by itself.
    expect(busyAfter.signalled).toBe(0);
  });
});

describe("confirmExecutionGoneAtomic: lock order", () => {
  test("an idle worker's exit locks the launch, then the session, then the rest in this order", async () => {
    const worker = await idleWithInputQueued();
    statements.length = 0;

    await confirm(worker.executionId);

    expect(lockOrder(statements)).toEqual([
      "worker_launches",
      "sessions",
      "attempts",
      "executions",
      "worker_credentials",
      "turns",
      "pending_requests",
      "receipts",
      "unassigned_sessions",
    ]);
  });

  test("an exit with a turn in flight locks the launch, then the session, then the rest in this order", async () => {
    const worker = await turnInFlight();
    statements.length = 0;

    await confirm(worker.executionId);

    expect(lockOrder(statements)).toEqual([
      "worker_launches",
      "sessions",
      "attempts",
      "pending_requests",
      "executions",
      "worker_credentials",
      "turns",
      "control_intents",
      "push_intents",
      "queue_messages",
      "receipts",
      "events",
    ]);
  });

  test("an exit that leaves its turn unknown, a person's interrupt of it still waiting, takes its locks in this order", async () => {
    const worker = await turnInFlight();
    const asked = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      targetTurnId: "1",
    });
    expect(asked.outcome).toBe("accepted");
    statements.length = 0;

    await confirm(worker.executionId);

    expect(
      (await settledState(worker.sessionId, worker.executionId)).turns,
    ).toEqual([{ sequence: 1, status: "outcome_unknown" }]);
    // The unknown turn keeps its place on the queue, and no push to settle.
    // No park is tried under an interrupt, so the requests come later.
    expect(lockOrder(statements)).toEqual([
      "worker_launches",
      "sessions",
      "attempts",
      "executions",
      "worker_credentials",
      "turns",
      "control_intents",
      "receipts",
      "pending_requests",
      "events",
    ]);
  });
});

describe("the counts the exit and the next claim log", () => {
  test("a context gap is counted where it was found: at the exit, and at a claim it still meets", async () => {
    const { counted, logger } = logging();
    const claiming = testWorkerGateway(db, CATALOG, {
      work: createPostgresWorkerUnitOfWork(db, { logger }),
    });
    const worker = await idleWithInputQueued({ checkpointed: false });

    await confirm(worker.executionId, logger);
    // As a row from before the exit check would: back in dispatch, gap and all.
    const [row] = await db
      .select({ partition: sessions.partition })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    await db
      .update(sessions)
      .set({ admissionState: "active", status: "queued" })
      .where(eq(sessions.id, worker.sessionId));
    await db.insert(unassignedSessions).values({
      sessionId: worker.sessionId,
      partition: row?.partition ?? "",
      signaledAt: new Date(),
    });
    const claim = await claimAgain(claiming, worker.sessionId).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(claim).toMatchObject({ code: "RECOVERY_REQUIRED" });
    expect(
      counted("context_gaps_total").map((record) => record.fields),
    ).toEqual([
      { detected_at: "execution_gone", metric: "context_gaps_total", value: 1 },
      { detected_at: "claim", metric: "context_gaps_total", value: 1 },
    ]);
  });

  test("a claim after the session's worker gave it back is timed from that release; one after a lost worker is not", async () => {
    const { counted, logger } = logging();
    const claiming = testWorkerGateway(db, CATALOG, {
      work: createPostgresWorkerUnitOfWork(db, { logger }),
    });
    const released = await idleWithInputQueued();
    await gateway.release(released.principal, {
      ...released.scope,
      reason: "No input for 120s",
    });
    await confirm(released.executionId, logger);
    const lost = await idleWithInputQueued();
    await confirm(lost.executionId, logger);

    await claimAgain(claiming, released.sessionId);
    await claimAgain(claiming, lost.sessionId);

    // Both turns were covered: neither exit nor claim found a gap.
    expect(counted("context_gaps_total")).toEqual([]);
    const reattached = counted("session_reattach_seconds");
    expect(reattached.map((record) => record.session_id)).toEqual([
      released.sessionId,
    ]);
    expect(reattached[0]?.fields?.value).toBeGreaterThanOrEqual(0);
  });
});
