import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AdmissionState, SseEvent } from "@werft-ai/contracts";
import {
  type SessionCatalog,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  executions,
  receipts,
  sessions,
  turns,
  unassignedSessions,
} from "./schema.ts";
import { SLACK_WAKE_CHANNEL } from "./slack-wake.ts";
import type { TestWorker } from "./testing/gateway.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

// The session admission machine's recovery_required → closed by a person's
// terminate (the session admission machine), and the stops a
// terminate still makes from every other state.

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

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/** Listens on the Slack role's channel from now; the call returned reads it. */
async function slackWoken() {
  const woken: string[] = [];
  await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
    woken.push(payload);
  });
  return async () => {
    // PGlite hands notices over after the statement that committed them.
    await client.query("SELECT 1");
    return woken;
  };
}

type Session = TestWorker & { sessionId: string; ownerId: string };

async function running(): Promise<Session> {
  const ownerId = crypto.randomUUID();
  const worker = await claimedSession(db, gateway, { ownerId });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return { ...worker, ownerId };
}

function terminate(
  session: Session,
  revision: number,
  idempotencyKey?: string,
  expectedAdmissionState?: AdmissionState,
) {
  return createPostgresSessionControl(db).terminateAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
    payloadHash: "terminate-hash",
    expectedRevision: revision,
    ...(expectedAdmissionState === undefined ? {} : { expectedAdmissionState }),
    reason: "operator",
    now: new Date(),
  });
}

async function sessionRow(id: string) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!row) throw new Error("session vanished");
  return row;
}

async function receiptRow(id: string) {
  const [row] = await db.select().from(receipts).where(eq(receipts.id, id));
  if (!row) throw new Error("receipt vanished");
  return row;
}

function turnRows(sessionId: string) {
  return db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      terminalReason: turns.terminalReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
}

// Status frames that carry an admission, and session_closed records, as a
// client following the stream reads them.
async function streamed(session: Session) {
  const page = await createPostgresSessionReader(db).readEvents(
    session.ownerId,
    session.sessionId,
    { limit: 100, maxBytes: 1 << 20 },
  );
  if (!page) throw new Error("session not readable");
  return page.items.flatMap((frame: SseEvent) => {
    const data = frame.data.data as Record<string, unknown>;
    if (frame.event === "status" && data.admission_state !== undefined) {
      return [data];
    }
    return frame.event === "system" && data.subtype === "session_closed"
      ? [data]
      : [];
  });
}

function dispatchSignals(sessionId: string) {
  return db
    .select()
    .from(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, sessionId));
}

async function failure(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    if (error instanceof WorkerGatewayError) {
      return { status: error.status, code: error.code };
    }
    throw error;
  }
  throw new Error("expected the call to fail");
}

async function detail(session: Session) {
  const read = await createPostgresSessionReader(db).getSession(
    session.ownerId,
    session.sessionId,
  );
  return { status: read?.status, admission_state: read?.admission_state };
}

async function queueSecondInput(session: Session) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message: "second input",
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
  return appended.response.receipt_id;
}

/**
 * failed / recovery_required: the worker was lost mid-turn with a person's
 * interrupt of the turn still waiting, so the turn is unknown; nothing bound.
 */
async function lostMidTurn() {
  const session = await running();
  const queuedReceipt = await queueSecondInput(session);
  const interrupt = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    targetTurnId: "1",
  });
  if (interrupt.outcome !== "accepted") throw new Error(interrupt.outcome);
  await confirmExecutionGone(db, session.executionId);
  const row = await sessionRow(session.sessionId);
  expect({
    status: row.status,
    admissionState: row.admissionState,
    executionId: row.executionId,
  }).toEqual({
    status: "failed",
    admissionState: "recovery_required",
    executionId: null,
  });
  return { session, queuedReceipt };
}

test("terminate closes a failed recovery_required session at once, and pressing it again changes nothing", async () => {
  const { session, queuedReceipt } = await lostMidTurn();
  // A session waiting on dispatch, so its signal has something to leave.
  await db
    .insert(unassignedSessions)
    .values({ sessionId: session.sessionId })
    .onConflictDoNothing();
  expect(await dispatchSignals(session.sessionId)).toHaveLength(1);
  const before = await sessionRow(session.sessionId);
  const framesBefore = await streamed(session);

  const key = crypto.randomUUID();
  const first = await terminate(session, before.revision, key);
  if (first.outcome !== "accepted") throw new Error(first.outcome);
  expect(first.response.receipt_status).toBe("succeeded");

  const after = await sessionRow(session.sessionId);
  expect({
    status: after.status,
    admissionState: after.admissionState,
    revision: after.revision,
    leaseEpoch: after.leaseEpoch,
  }).toEqual({
    status: "stopped",
    admissionState: "closed",
    revision: before.revision + 1,
    leaseEpoch: before.leaseEpoch + 1,
  });
  expect(await detail(session)).toEqual({
    status: "stopped",
    admission_state: "closed",
  });
  // Closing does not answer the unknown turn; the queued one never runs.
  expect(await turnRows(session.sessionId)).toEqual([
    {
      sequence: 1,
      status: "outcome_unknown",
      terminalReason: "execution_gone",
    },
    { sequence: 2, status: "cancelled", terminalReason: "closed" },
  ]);
  expect(await receiptRow(queuedReceipt)).toMatchObject({
    status: "failed",
    error: { code: "SESSION_CLOSED" },
  });
  expect(await dispatchSignals(session.sessionId)).toEqual([]);
  expect(await receiptRow(first.response.receipt_id)).toMatchObject({
    operation: "terminate",
    status: "succeeded",
    result: {
      execution_gone: true,
      checkpoint_revision: null,
      unconfirmed_turn_id: "1",
      external_effects_reverted: false,
    },
  });
  expect((await streamed(session)).slice(framesBefore.length)).toEqual([
    {
      phase: "stopped",
      admission_state: "closed",
      closed_by: "terminate",
      reason: "operator",
      actor: { owner_id: session.ownerId },
    },
    {
      type: "system",
      subtype: "session_closed",
      closed_by: "terminate",
      checkpoint_revision: null,
      cancelled_turn_count: 1,
    },
  ]);

  // The same press retried replays its receipt; a new one finds it closed.
  expect(await terminate(session, before.revision, key)).toEqual({
    outcome: "replayed",
    response: first.response,
  });
  expect(await terminate(session, after.revision)).toEqual({
    outcome: "rejected",
    admissionState: "closed",
  });
  // Closed answers first, whatever admission the caller decided on.
  expect(
    await terminate(session, after.revision, undefined, "recovery_required"),
  ).toEqual({ outcome: "rejected", admissionState: "closed" });
  const again = await sessionRow(session.sessionId);
  expect({
    admissionState: again.admissionState,
    revision: again.revision,
  }).toEqual({ admissionState: "closed", revision: after.revision });
  expect(await streamed(session)).toHaveLength(framesBefore.length + 2);
});

test("terminate closes a recovery_required session still bound to its execution, and the kill settles the receipt", async () => {
  const session = await running();
  await gateway.finalize(session.principal, {
    ...session.scope,
    turn_id: "1",
    finalize_key: "fin",
    final_source_sequence: 0,
    terminal: {
      status: "outcome_unknown",
      reason: "sdk crashed mid tool call",
      result: null,
      usage: null,
    },
    checkpoint: null,
  });
  const before = await sessionRow(session.sessionId);
  expect(before.admissionState).toBe("recovery_required");
  expect(before.executionId).toBe(session.executionId);

  const result = await terminate(session, before.revision);
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  expect(result.response.receipt_status).toBe("accepted");
  const closed = await sessionRow(session.sessionId);
  expect(closed.admissionState).toBe("closed");
  expect(closed.leaseEpoch).toBe(before.leaseEpoch + 1);
  // The worker still up is fenced out before its exit is even seen.
  expect(
    await failure(
      gateway.heartbeat(session.token, {
        ...session.scope,
        attempt_state: "running",
      }),
    ),
  ).toEqual({ status: 409, code: "STALE_EPOCH" });
  const [execution] = await db
    .select({ desiredState: executions.desiredState })
    .from(executions)
    .where(eq(executions.id, session.executionId));
  expect(execution?.desiredState).toBe("terminated");

  await confirmExecutionGone(db, session.executionId);
  const after = await sessionRow(session.sessionId);
  expect({
    status: after.status,
    admissionState: after.admissionState,
    executionId: after.executionId,
  }).toEqual({
    status: "stopped",
    admissionState: "closed",
    executionId: null,
  });
  expect(await receiptRow(result.response.receipt_id)).toMatchObject({
    status: "succeeded",
    result: { execution_gone: true, unconfirmed_turn_id: "1" },
  });
});

test("a terminate decided on another admission is a revision conflict once the session went to recovery unseen", async () => {
  const { session } = await lostMidTurn();
  const row = await sessionRow(session.sessionId);
  // The caller read the session while it was active, at this same revision:
  // losing the worker moved the admission, not the revision.
  expect(await terminate(session, row.revision, undefined, "active")).toEqual({
    outcome: "admission_conflict",
    admissionState: "recovery_required",
    currentRevision: row.revision,
  });
  const untouched = await sessionRow(session.sessionId);
  expect({
    admissionState: untouched.admissionState,
    revision: untouched.revision,
    leaseEpoch: untouched.leaseEpoch,
  }).toEqual({
    admissionState: "recovery_required",
    revision: row.revision,
    leaseEpoch: row.leaseEpoch,
  });

  // Read again, the same press closes it.
  const closing = await terminate(
    session,
    untouched.revision,
    undefined,
    "recovery_required",
  );
  if (closing.outcome !== "accepted") throw new Error(closing.outcome);
  expect((await sessionRow(session.sessionId)).admissionState).toBe("closed");
});

test("a terminate that cuts a running turn closes the session, and the turn reads unknown once the worker is gone", async () => {
  const session = await running();
  const asked = await terminate(
    session,
    (await sessionRow(session.sessionId)).revision,
  );
  if (asked.outcome !== "accepted") throw new Error(asked.outcome);
  const pressed = await sessionRow(session.sessionId);
  expect(pressed.admissionState).toBe("closed");
  // Until its worker is seen gone the turn still runs and the receipt waits.
  expect((await turnRows(session.sessionId))[0]?.status).toBe("running");
  expect((await receiptRow(asked.response.receipt_id)).status).toBe("accepted");

  await confirmExecutionGone(db, session.executionId);
  const gone = await sessionRow(session.sessionId);
  expect({
    status: gone.status,
    admissionState: gone.admissionState,
    executionId: gone.executionId,
  }).toEqual({
    status: "stopped",
    admissionState: "closed",
    executionId: null,
  });
  expect((await turnRows(session.sessionId))[0]?.status).toBe(
    "outcome_unknown",
  );
  expect(await receiptRow(asked.response.receipt_id)).toMatchObject({
    status: "succeeded",
    result: { execution_gone: true, unconfirmed_turn_id: "1" },
  });
  // Its files may be nowhere but on the volume.
  expect(
    (gone.workspaceRetainedUntil?.getTime() ?? 0) - Date.now(),
  ).toBeGreaterThan(13 * 24 * 60 * 60 * 1000);
  // Nothing waits on a recovery decision nobody can make any more.
  const [input] = await db
    .select({ status: receipts.status, error: receipts.error })
    .from(receipts)
    .where(eq(receipts.operation, "create_session"));
  expect(input).toMatchObject({
    status: "unknown",
    error: { code: "SESSION_CLOSED" },
  });
});

test("a terminate an older api left stopping closes once the worker is gone", async () => {
  const session = await running();
  const { revision } = await sessionRow(session.sessionId);
  const asked = await terminate(session, revision);
  if (asked.outcome !== "accepted") throw new Error(asked.outcome);
  // What that api wrote in place of the close.
  await db
    .update(sessions)
    .set({ admissionState: "stopping", status: "running" })
    .where(eq(sessions.id, session.sessionId));
  await confirmExecutionGone(db, session.executionId);
  const gone = await sessionRow(session.sessionId);
  expect({ status: gone.status, admissionState: gone.admissionState }).toEqual({
    status: "stopped",
    admissionState: "closed",
  });
  expect((await receiptRow(asked.response.receipt_id)).status).toBe(
    "succeeded",
  );
  expect((await streamed(session)).at(-1)).toMatchObject({
    admission_state: "closed",
  });
});

test("terminate cancels a running session's queued input and wakes the Slack role once for its thread", async () => {
  const session = await running();
  await queueSecondInput(session);
  const heard = await slackWoken();
  const result = await terminate(
    session,
    (await sessionRow(session.sessionId)).revision,
  );
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  expect((await turnRows(session.sessionId))[1]?.status).toBe("cancelled");
  expect(await heard()).toEqual(["turn_ended"]);
});

test("terminate closing a recovery_required session cancels its queued input and wakes the Slack role once", async () => {
  const { session } = await lostMidTurn();
  const heard = await slackWoken();
  const result = await terminate(
    session,
    (await sessionRow(session.sessionId)).revision,
  );
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  expect((await turnRows(session.sessionId))[1]?.status).toBe("cancelled");
  expect(await heard()).toEqual(["turn_ended"]);
});

test("an operator's abandon of the unknown turn wakes the Slack role once for its thread", async () => {
  const { session } = await lostMidTurn();
  const heard = await slackWoken();
  const decided = await createPostgresSessionControl(db).decideRecoveryAtomic({
    principal: { ownerId: session.ownerId },
    sessionId: session.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    decision: {
      decision: "abandon",
      expected_revision: (await sessionRow(session.sessionId)).revision,
      target_turn_id: "1",
      reason: "side effects reviewed",
    },
    now: new Date(),
  });
  if (decided.outcome !== "accepted") throw new Error(decided.outcome);
  expect((await turnRows(session.sessionId))[0]?.status).toBe("cancelled");
  expect(await heard()).toEqual(["turn_ended"]);
});

test("terminate closes a session with no turn running", async () => {
  const session = await running();
  await gateway.finalize(session.principal, {
    ...session.scope,
    turn_id: "1",
    finalize_key: "fin",
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: null,
  });
  const active = await sessionRow(session.sessionId);
  expect(active.admissionState).toBe("active");
  const result = await terminate(session, active.revision);
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  expect(result.response.receipt_status).toBe("accepted");
  expect((await sessionRow(session.sessionId)).admissionState).toBe("closed");
  await confirmExecutionGone(db, session.executionId);
  const closed = await sessionRow(session.sessionId);
  expect({
    status: closed.status,
    admissionState: closed.admissionState,
  }).toEqual({ status: "stopped", admissionState: "closed" });

  expect(await terminate(session, closed.revision)).toEqual({
    outcome: "rejected",
    admissionState: "closed",
  });
  expect(
    (await streamed(session)).filter(
      (frame) => frame.subtype === "session_closed",
    ),
  ).toHaveLength(1);
});
