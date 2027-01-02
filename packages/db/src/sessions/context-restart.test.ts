import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CHECKPOINT_ROOT_PARENT,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresCheckpointStore,
  forgetLostCheckpoints,
} from "../checkpoints/checkpoint-store.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionStops,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  checkpoints,
  events,
  pendingRequests,
  queueMessages,
  sessionStops,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import {
  launchSession,
  relaunchSession,
  type TestLaunch,
} from "../testing/launches.ts";
import { markSession, SESSION_COLUMNS } from "../testing/session-marks.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { applyContextRestart } from "./context-restart.ts";
import { NEW_WORKER_LINE } from "./cut-off-input.ts";
import {
  CHECKPOINT_OBJECTS_LOST_REASON,
  holdForLostCheckpoints,
} from "./lost-checkpoints.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { answerOf, SESSION_COLUMN_ITEM } from "./session-state.ts";
import { writeTaskRequest } from "./task-open.ts";

// A restart of a session's context: the mark a person's request writes, what
// the next claim retires on it, and the checkpoint kept for its workspace
// alone until one of the new context commits.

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
const CARRIES = { workspace_restore: true } as const;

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

type Worker = Awaited<ReturnType<typeof claimedSession>>;

async function sessionRow(id: string) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!row) throw new Error("session vanished");
  return row;
}

function restart(session: { id: string; ownerId: string }, key = "first") {
  return createPostgresSessionStops(db).cancelQueued({
    principal: { ownerId: session.ownerId },
    sessionId: session.id,
    idempotencyKey: `restart:${key}`,
    restart: true,
  });
}

/** What the next claim does of a restart, on its own. */
async function applied(sessionId: string) {
  const row = await sessionRow(sessionId);
  return db.transaction((tx) => applyContextRestart(tx, row, new Date()));
}

function fenceOf(worker: Pick<Worker, "principal">) {
  const { kind: _kind, ...fence } = worker.principal as Extract<
    Worker["principal"],
    { kind: "session" }
  >;
  return fence;
}

function commit(worker: Worker, revision: number) {
  return commitCheckpoint(db, {
    checkpoint: {
      revision,
      manifest_ref: `s3://bucket/${worker.sessionId}/${revision}.json`,
      manifest_sha256: "a".repeat(64),
    },
    fence: fenceOf(worker),
    now: new Date(),
    sessionId: worker.sessionId,
    turnId: null,
  });
}

/** The session's waiting turn ran to its end on `worker`. */
async function ranTurn(worker: Worker) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  await db
    .update(turns)
    .set({ status: "completed", endedAt: new Date() })
    .where(eq(turns.sessionId, worker.sessionId));
  await db
    .delete(queueMessages)
    .where(eq(queueMessages.sessionId, worker.sessionId));
}

/**
 * The session's first turn ran to its end on `worker`, and checkpoint 0 was
 * committed with no turn: it covers none, as when the worker's last save
 * never landed.
 */
async function ranFirstTurn(worker: Worker) {
  await ranTurn(worker);
  expect((await commit(worker, 0)).outcome).toBe("committed");
}

async function send(sessionId: string, ownerId: string, message: string) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: { ownerId },
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
}

/** Its saves can no longer be trusted, so an operator decides once it goes. */
async function mirrorFailed(worker: Worker) {
  await db
    .update(sessions)
    .set({ checkpointPendingReason: "mirror_error" })
    .where(eq(sessions.id, worker.sessionId));
}

async function gone(worker: Worker) {
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
}

async function launched(
  sessionId: string,
  launch: Promise<TestLaunch> = launchSession(db, { sessionId }),
) {
  const { executionId, generation, nonce } = await launch;
  return {
    executionId,
    claim: (capabilities?: typeof CARRIES) =>
      gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: executionId,
          execution_generation: generation,
          credential: { kind: "launch_nonce", nonce },
          ...(capabilities === undefined ? {} : { capabilities }),
        },
      ),
  };
}

/** A session whose first turn ran, restarted, its worker gone, a new input waiting. */
async function restartedWithInput() {
  const first = await claimedSession(db, gateway, {
    ownerId: crypto.randomUUID(),
  });
  await ranFirstTurn(first);
  const session = await sessionRow(first.sessionId);
  expect(await restart(session)).toMatchObject({ outcome: "cancelled" });
  await gone(first);
  await send(session.id, session.ownerId, "after the restart");
  return { first, session };
}

describe("asking for a restart", () => {
  test("marks the session and leaves its admission, cancels what waited, and a retry under the key marks nothing again", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const before = await sessionRow(worker.sessionId);
    await send(before.id, before.ownerId, "waiting");

    expect(await restart(before)).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    // What came before it ends with the input it cancelled, which the claim's
    // own mark, of the turns that ran, is short of.
    expect(
      await db.select({ through: sessionStops.throughTurn }).from(sessionStops),
    ).toEqual([{ through: 2 }]);
    const marked = await sessionRow(before.id);
    expect(marked.contextRestartRequestedAt).not.toBeNull();
    expect(marked).toMatchObject({
      admissionState: "active",
      revision: before.revision + 1,
      // The pointer is retired at the next claim, not here: the worker bound
      // now may still commit.
      checkpointRevision: 0,
      contextResetCheckpointRevision: null,
      workspaceRestoreRevision: null,
    });
    expect(hasRestorePoint(marked)).toBe(true);

    // The request's other event, or its retry, after the claim applied it.
    await applied(before.id);
    expect(await restart(before)).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    expect((await sessionRow(before.id)).contextRestartRequestedAt).toBeNull();
  });

  test("under a key a stop of the session used is a conflict, with nothing cancelled or marked, and a stop under a restart's key is too", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    const stops = createPostgresSessionStops(db);
    const stop = (idempotencyKey: string) =>
      stops.cancelQueued({
        principal: { ownerId: session.ownerId },
        sessionId: session.id,
        idempotencyKey,
      });
    expect(await stop("restart:first")).toMatchObject({
      outcome: "cancelled",
    });
    await send(session.id, session.ownerId, "after the stop");
    const stopped = await sessionRow(session.id);

    expect(await restart(session)).toEqual({ outcome: "conflict" });
    expect(await sessionRow(session.id)).toMatchObject({
      contextRestartRequestedAt: null,
      revision: stopped.revision,
    });
    expect(
      await db
        .select({ status: turns.status })
        .from(turns)
        .where(and(eq(turns.sessionId, session.id), eq(turns.sequence, 2))),
    ).toEqual([{ status: "queued" }]);

    expect(await restart(session, "second")).toMatchObject({
      outcome: "cancelled",
      cancelled: 1,
    });
    expect(await stop("restart:second")).toEqual({ outcome: "conflict" });
  });

  test("replays a stop under its key as a stop and a restart as a restart", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    const stop = () =>
      createPostgresSessionStops(db).cancelQueued({
        principal: { ownerId: session.ownerId },
        sessionId: session.id,
        idempotencyKey: "stop:first",
      });
    await send(session.id, session.ownerId, "before the stop");
    const first = await stop();
    expect(first).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    expect(await stop()).toEqual(first);
    expect((await sessionRow(session.id)).contextRestartRequestedAt).toBeNull();

    await send(session.id, session.ownerId, "before the restart");
    const restarted = await restart(session);
    expect(restarted).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    const marked = await sessionRow(session.id);
    expect(marked.contextRestartRequestedAt).not.toBeNull();
    expect(await restart(session)).toEqual(restarted);
    expect(await sessionRow(session.id)).toMatchObject({
      revision: marked.revision,
    });
  });

  test("is refused, with nothing cancelled or marked, where an operator decides how the session goes on", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    const session = await sessionRow(worker.sessionId);
    await db
      .update(sessions)
      .set({ admissionState: "recovery_required" })
      .where(eq(sessions.id, session.id));

    expect(await restart(session)).toEqual({ outcome: "recovery_required" });
    expect(await sessionRow(session.id)).toMatchObject({
      contextRestartRequestedAt: null,
      revision: session.revision,
    });
    expect(
      await db
        .select({ status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, session.id)),
    ).toEqual([{ status: "queued" }]);

    // Stopped with no checkpoint to resume from: start_fresh is its way on.
    await db
      .update(sessions)
      .set({ admissionState: "stopped" })
      .where(eq(sessions.id, session.id));
    expect(await restart(session, "second")).toEqual({
      outcome: "recovery_required",
    });
  });

  test("settles a parked turn's requests as cancelled and cancels the turn queued to carry it on, so nothing of it goes into the new context", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, session.id));
    if (!turn) throw new Error("no turn");
    const requestId = crypto.randomUUID();
    await db.insert(pendingRequests).values({
      sessionId: session.id,
      requestId,
      turnId: turn.id,
      attemptId: worker.scope.attempt_id,
      kind: "permission",
      payload: {},
      inputHash: "parked-input",
      expiresAt: new Date(Date.now() + 3_600_000),
      parkedAt: new Date(),
    });
    // An answer already queued the turn that carries the parked one on.
    await send(session.id, session.ownerId, "the answers");
    const [carrying] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.sessionId, session.id), eq(turns.sequence, 2)));
    if (!carrying) throw new Error("no carrying turn");
    await db
      .insert(turnContinuations)
      .values({ turnId: carrying.id, parkedTurnId: turn.id });
    const carryingStatus = async () =>
      (
        await db
          .select({ status: turns.status })
          .from(turns)
          .where(eq(turns.id, carrying.id))
      )[0]?.status;

    // A stop takes it too: it is the work stopped, and no input of a person's.
    const queuedAgain = () =>
      db
        .update(turns)
        .set({ status: "queued", terminalReason: null, endedAt: null })
        .where(eq(turns.id, carrying.id));
    await createPostgresSessionStops(db).cancelQueued({
      principal: { ownerId: session.ownerId },
      sessionId: session.id,
      idempotencyKey: "stop:first",
    });
    expect(await carryingStatus()).toBe("cancelled");
    await queuedAgain();

    // So does a restart, which counts no input for it.
    expect(await restart(session)).toMatchObject({
      outcome: "cancelled",
      cancelled: 0,
    });
    expect(await carryingStatus()).toBe("cancelled");

    const [request] = await db
      .select({
        settledOutcome: pendingRequests.settledOutcome,
        settledAt: pendingRequests.settledAt,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(request?.settledOutcome).toBe("cancelled");
    expect(request?.settledAt).not.toBeNull();
  });
});

describe("the claim's part of a restart", () => {
  test("is the next claim's: its worker resumes no conversation and is handed the pointer for its workspace, the turns before written off", async () => {
    const { session } = await restartedWithInput();
    const launch = await launched(session.id);

    expect(await launch.claim(CARRIES)).toMatchObject({
      restore: null,
      workspace_restore: {
        revision: 0,
        manifest_ref: `s3://bucket/${session.id}/0.json`,
      },
    });
    expect(await sessionRow(session.id)).toMatchObject({
      admissionState: "active",
      contextRestartRequestedAt: null,
      contextResetTurnSequence: 1,
      contextResetCheckpointRevision: 0,
      checkpointRevision: 0,
      workspaceRestoreRevision: 0,
    });
  });

  test("a task session's first request is not done again: nothing waits until a person writes, and the next worker is handed that alone", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await writeTaskRequest(db, {
      sessionId: worker.sessionId,
      inputId: crypto.randomUUID(),
      text: "write the notes",
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    await restart(session);
    await gone(worker);
    expect(
      await db
        .select()
        .from(queueMessages)
        .where(eq(queueMessages.sessionId, session.id)),
    ).toEqual([]);

    await send(session.id, session.ownerId, "only this");
    const next = await launched(session.id);
    const fresh = workerOf(await next.claim(CARRIES), next.executionId);
    expect(
      (await gateway.nextInput(fresh.principal, fresh.scope)).input,
    ).toMatchObject({
      turn_id: "2",
      message: `${NEW_WORKER_LINE}\n\nonly this`,
    });
  });

  test("writes off the turns that ran and retires the pointer, once, and keeps the pointer for its workspace", async () => {
    const { session } = await restartedWithInput();

    const row = await applied(session.id);

    expect(row).toMatchObject({
      contextRestartRequestedAt: null,
      contextResetTurnSequence: 1,
      contextResetCheckpointRevision: 0,
      checkpointRevision: 0,
      workspaceRestoreRevision: 0,
    });
    expect(hasRestorePoint(row)).toBe(false);
    // With no restart asked it changes nothing.
    expect(await applied(session.id)).toEqual(row);
  });

  test("leaves every column the definition says stays as it was", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const stays = SESSION_COLUMNS.filter(
      (name) => answerOf(SESSION_COLUMN_ITEM[name], "restart") === "same",
    );
    await markSession(db, worker.sessionId, stays);
    const before = await sessionRow(worker.sessionId);

    expect(await restart(before)).toMatchObject({ outcome: "cancelled" });
    await applied(before.id);

    const after = await sessionRow(before.id);
    expect(after.contextResetTurnSequence).toBe(1);
    expect(stays.map((name) => [name, after[name]])).toEqual(
      stays.map((name) => [name, before[name]]),
    );
  });

  test("a worker gone with a turn uncovered leaves a restarted session taking work, and one nobody restarted going on from its save", async () => {
    const { session } = await restartedWithInput();
    expect(await sessionRow(session.id)).toMatchObject({
      admissionState: "active",
      unsavedTurnSequence: null,
    });

    const plain = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(plain);
    await gone(plain);
    expect(await sessionRow(plain.sessionId)).toMatchObject({
      admissionState: "active",
      unsavedTurnSequence: 1,
    });
  });

  test("leaves a session nobody restarted as it is", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const before = await sessionRow(worker.sessionId);

    expect(await applied(before.id)).toEqual(before);
    expect(hasRestorePoint(before)).toBe(true);
  });

  test("a second restart before any checkpoint of the new context keeps the same revision", async () => {
    const { session } = await restartedWithInput();
    const second = await launched(session.id);
    const worker = {
      ...workerOf(await second.claim(CARRIES), second.executionId),
      sessionId: session.id,
    };
    // It dies before it saves anything, and the person restarts again. The
    // wait its failed startup began has run out by the next launch.
    await gone(worker);
    await db
      .update(sessions)
      .set({ restoreRetryAt: new Date(Date.now() - 1_000) })
      .where(eq(sessions.id, session.id));
    expect(await restart(session, "again")).toMatchObject({
      outcome: "cancelled",
    });
    await send(session.id, session.ownerId, "once more");

    const third = await launched(session.id);
    expect(await third.claim(CARRIES)).toMatchObject({
      restore: null,
      workspace_restore: { revision: 0 },
    });
    expect(await sessionRow(session.id)).toMatchObject({
      contextRestartRequestedAt: null,
      workspaceRestoreRevision: 0,
      contextResetCheckpointRevision: 0,
    });
  });
});

describe("a worker bound before a restart", () => {
  test("is sent away at the next input, which waits for the worker the next claim binds onto the kept workspace", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    expect(await restart(session)).toMatchObject({ outcome: "cancelled" });
    await send(session.id, session.ownerId, "after the restart");

    expect(
      await gateway.nextInput(worker.principal, worker.scope),
    ).toMatchObject({ input: null, draining: true });
    expect(
      await db
        .select({ sequence: turns.sequence, status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, session.id))
        .orderBy(asc(turns.sequence)),
    ).toEqual([
      { sequence: 1, status: "completed" },
      { sequence: 2, status: "queued" },
    ]);

    await gone(worker);
    const next = await launched(session.id);
    const claimed = await next.claim(CARRIES);
    expect(claimed).toMatchObject({
      restore: null,
      workspace_restore: { revision: 0 },
    });
    const fresh = {
      ...workerOf(claimed, next.executionId),
      sessionId: session.id,
    };
    expect(
      (await gateway.nextInput(fresh.principal, fresh.scope)).input,
    ).toMatchObject({
      turn_id: "2",
      message: `${NEW_WORKER_LINE}\n\nafter the restart`,
    });
  });

  test("is handed the next input as before where nobody restarted", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    await send(session.id, session.ownerId, "the next one");

    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input).toMatchObject({
      turn_id: "2",
      message: "the next one",
    });
    expect("draining" in next).toBe(false);
  });
});

describe("the checkpoint kept for its workspace", () => {
  test("goes out as workspace_restore beside a null restore, at every claim until the new context commits; a late commit of the old attempt is fenced out", async () => {
    const { first, session } = await restartedWithInput();

    const second = await launched(session.id);
    const claimed = await second.claim(CARRIES);
    expect(claimed.restore).toBeNull();
    expect(claimed.workspace_restore).toEqual({
      revision: 0,
      manifest_ref: `s3://bucket/${session.id}/0.json`,
      manifest_sha256: "a".repeat(64),
    });
    const worker = {
      ...workerOf(claimed, second.executionId),
      sessionId: session.id,
    };

    // The attempt from before the restart commits late: its lease epoch is
    // not the session's any more, so nothing of it lands.
    expect((await commit(first, 1)).outcome).not.toBe("committed");
    expect(await sessionRow(session.id)).toMatchObject({
      checkpointRevision: 0,
      workspaceRestoreRevision: 0,
    });

    // The new context's first checkpoint: the session restores from it as
    // any other, and nothing is kept for a workspace alone.
    expect((await commit(worker, 1)).outcome).toBe("committed");
    const committed = await sessionRow(session.id);
    expect(committed).toMatchObject({
      checkpointRevision: 1,
      workspaceRestoreRevision: null,
      contextResetCheckpointRevision: 0,
    });
    expect(hasRestorePoint(committed)).toBe(true);
  });

  test("is what a plan for a workspace alone reads, and no longer once the new context committed", async () => {
    const { session } = await restartedWithInput();
    const second = await launched(session.id);
    const worker = {
      ...workerOf(await second.claim(CARRIES), second.executionId),
      sessionId: session.id,
    };
    const state = () =>
      createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
        fence: fenceOf(worker),
        now: new Date(),
      });

    expect(await state()).toMatchObject({
      outcome: "ok",
      pointer: { revision: 0 },
      restorable: false,
      workspaceRestore: true,
    });

    expect((await commit(worker, 1)).outcome).toBe("committed");
    const committed = await state();
    expect(committed).toMatchObject({ outcome: "ok", restorable: true });
    expect("workspaceRestore" in committed).toBe(false);
  });

  test("a resume from paused is ready onto it with no revision restored; with nothing kept, that report fails the resume as before", async () => {
    const ready = (worker: Worker) =>
      createPostgresWorkerUnitOfWork(db).readyAtomic({
        fence: fenceOf(worker),
        now: new Date(),
        restoredRevision: null,
      });
    // As a resume leaves a session while its worker starts.
    const resuming = (sessionId: string) =>
      db
        .update(sessions)
        .set({ admissionState: "resuming" })
        .where(eq(sessions.id, sessionId));

    const { session } = await restartedWithInput();
    const second = await launched(session.id);
    const worker = {
      ...workerOf(await second.claim(CARRIES), second.executionId),
      sessionId: session.id,
    };
    await resuming(session.id);

    expect(await ready(worker)).toEqual({ outcome: "ok", activated: true });
    expect((await sessionRow(session.id)).admissionState).toBe("active");

    const plain = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(plain);
    await resuming(plain.sessionId);

    expect(await ready(plain)).toEqual({ outcome: "restore_mismatch" });
  });

  test("a worker that did not announce workspace_restore is passed over, with nothing bound or counted, and the next one that did claims", async () => {
    const { session } = await restartedWithInput();
    const before = await sessionRow(session.id);
    const launch = await launched(session.id);

    await expect(launch.claim()).rejects.toThrow(
      "does not bring its workspace back, or start it over, without one yet",
    );
    const passed = await sessionRow(session.id);
    expect(passed).toMatchObject({
      admissionState: before.admissionState,
      status: before.status,
      leaseEpoch: before.leaseEpoch,
      restoreAttemptId: before.restoreAttemptId,
      restoreFailureCount: before.restoreFailureCount,
      workspaceRestoreRevision: 0,
    });

    const next = await launched(session.id, relaunchSession(db, session.id));
    expect(await next.claim(CARRIES)).toMatchObject({
      restore: null,
      workspace_restore: { revision: 0 },
    });
  });

  test("is given up with a lost checkpoint, which says so as it did before", async () => {
    const { session } = await restartedWithInput();
    const row = await applied(session.id);
    await restart(session, "again");
    const marked = await sessionRow(session.id);
    expect(marked.contextRestartRequestedAt).not.toBeNull();

    await db.transaction((tx) =>
      holdForLostCheckpoints(tx, marked, new Date()),
    );

    expect(await sessionRow(session.id)).toMatchObject({
      admissionState: "recovery_required",
      contextRestartRequestedAt: null,
      workspaceRestoreRevision: null,
      contextResetCheckpointRevision: row.checkpointRevision,
    });
    const said = await db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.sessionId, session.id), eq(events.type, "system")))
      .orderBy(asc(events.id));
    expect(said.at(-1)?.payload).toEqual({
      type: "system",
      subtype: CHECKPOINT_OBJECTS_LOST_REASON,
      retired_checkpoint_revision: 0,
    });
  });

  test("is given up with an operator's start_fresh, which says so as it did before: the next worker brings nothing back", async () => {
    const { session } = await restartedWithInput();
    await applied(session.id);
    // Stopped before the new context saved anything: nothing to resume from,
    // so how it goes on is an operator's to decide.
    await db
      .update(sessions)
      .set({ admissionState: "stopped", status: "stopped" })
      .where(eq(sessions.id, session.id));
    const held = await sessionRow(session.id);
    expect(held.workspaceRestoreRevision).toBe(0);

    const decided = await createPostgresSessionControl(db).decideRecoveryAtomic(
      {
        principal: { ownerId: session.ownerId },
        sessionId: session.id,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: held.revision,
          reason: "the files of the restarted session are given up",
        },
        now: new Date(),
      },
    );

    expect(decided.outcome).toBe("accepted");
    expect(await sessionRow(session.id)).toMatchObject({
      admissionState: "active",
      contextRestartRequestedAt: null,
      workspaceRestoreRevision: null,
      contextResetCheckpointRevision: 0,
    });
    const said = await db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.sessionId, session.id), eq(events.type, "system")))
      .orderBy(asc(events.id));
    expect(said.at(-1)?.payload).toMatchObject({
      type: "system",
      subtype: "recovery_decision",
      decision: "start_fresh",
      retired_checkpoint_revision: 0,
    });
    await send(session.id, session.ownerId, "after the start over");
    const third = await launched(session.id);
    const claimed = await third.claim(CARRIES);
    expect(claimed.restore).toBeNull();
    expect(claimed.workspace_restore).toBeUndefined();
  });
});

// Giving a context up makes the engine forget it; its transcript and
// workspace stay. Collection keeps them by the rows named here.
describe("what collection keeps of a context given up", () => {
  const retired = (sessionId: string) =>
    createPostgresCheckpointStore(db).readRetiredRevisions(sessionId);

  async function claimedAgain(sessionId: string): Promise<Worker> {
    const launch = await launched(sessionId);
    return {
      ...workerOf(await launch.claim(CARRIES), launch.executionId),
      sessionId,
    };
  }

  test("each restart applied marks the pointer it retires: every one stays named, where the session row names the last", async () => {
    const { session } = await restartedWithInput();
    const second = await claimedAgain(session.id);
    expect(await retired(session.id)).toEqual([0]);

    // A worker gone before it took input is a failed startup, which backs
    // the next launch off: this one runs its turn as a worker does.
    await ranTurn(second);
    expect((await commit(second, 1)).outcome).toBe("committed");
    const [built] = await db
      .select({ parentRevision: checkpoints.parentRevision })
      .from(checkpoints)
      .where(
        and(eq(checkpoints.sessionId, session.id), eq(checkpoints.revision, 1)),
      );
    // Built on nothing, so no walk from the pointer reaches revision 0.
    expect(built?.parentRevision).toBe(CHECKPOINT_ROOT_PARENT);

    expect(await restart(session, "again")).toMatchObject({
      outcome: "cancelled",
    });
    await gone(second);
    await send(session.id, session.ownerId, "once more");
    const third = await claimedAgain(session.id);

    expect(await retired(session.id)).toEqual([0, 1]);
    expect(await sessionRow(session.id)).toMatchObject({
      contextResetCheckpointRevision: 1,
    });
    expect((await commit(third, 2)).outcome).toBe("committed");
    expect(await retired(session.id)).toEqual([0, 1]);
  });

  test("a second restart before the new context saved anything retires the same pointer: when it was first given up stays", async () => {
    const { session } = await restartedWithInput();
    const givenUpAt = async () => {
      const [row] = await db
        .select({ at: checkpoints.contextRetiredAt })
        .from(checkpoints)
        .where(
          and(
            eq(checkpoints.sessionId, session.id),
            eq(checkpoints.revision, 0),
          ),
        );
      return row?.at?.toISOString();
    };
    // The row is read before the transaction: PGlite has one connection.
    const appliedAt = async (now: Date) => {
      const row = await sessionRow(session.id);
      await db.transaction((tx) => applyContextRestart(tx, row, now));
    };
    const first = new Date();
    await appliedAt(first);
    expect(await givenUpAt()).toBe(first.toISOString());

    expect(await restart(session, "again")).toMatchObject({
      outcome: "cancelled",
    });
    await appliedAt(new Date(first.getTime() + 60_000));

    expect(await retired(session.id)).toEqual([0]);
    expect(await givenUpAt()).toBe(first.toISOString());
  });

  test("a start_fresh of a session running on a fallback base marks its damaged pointer and the base", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    expect((await commit(worker, 1)).outcome).toBe("committed");
    expect((await commit(worker, 2)).outcome).toBe("committed");
    await mirrorFailed(worker);
    await gone(worker);
    // Revision 2 no longer verified, and the last restore fell back to 1.
    await db
      .update(sessions)
      .set({ checkpointFallbackRevision: 1 })
      .where(eq(sessions.id, worker.sessionId));
    const held = await sessionRow(worker.sessionId);
    expect(held.admissionState).toBe("recovery_required");

    const decided = await createPostgresSessionControl(db).decideRecoveryAtomic(
      {
        principal: { ownerId: held.ownerId },
        sessionId: held.id,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: held.revision,
          reason: "the context is given up",
        },
        now: new Date(),
      },
    );

    expect(decided.outcome).toBe("accepted");
    expect(await retired(held.id)).toEqual([1, 2]);
    expect(await sessionRow(held.id)).toMatchObject({
      contextResetCheckpointRevision: 2,
      checkpointFallbackRevision: null,
    });
  });

  test("a second give-up after one made before rows were marked keeps the first: the session row moves on, so the row it named is marked", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    expect((await commit(worker, 1)).outcome).toBe("committed");
    expect((await commit(worker, 2)).outcome).toBe("committed");
    // Given up before checkpoint rows were marked: only the session row says.
    await db
      .update(sessions)
      .set({ contextResetCheckpointRevision: 0 })
      .where(eq(sessions.id, worker.sessionId));
    expect(await retired(worker.sessionId)).toEqual([0]);
    await mirrorFailed(worker);
    await gone(worker);
    const held = await sessionRow(worker.sessionId);
    expect(held.admissionState).toBe("recovery_required");

    const decided = await createPostgresSessionControl(db).decideRecoveryAtomic(
      {
        principal: { ownerId: held.ownerId },
        sessionId: held.id,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: held.revision,
          reason: "the context is given up a second time",
        },
        now: new Date(),
      },
    );

    expect(decided.outcome).toBe("accepted");
    // The row now names revision 2 only; revision 0 is kept by its own mark.
    expect(await sessionRow(held.id)).toMatchObject({
      contextResetCheckpointRevision: 2,
    });
    expect(await retired(held.id)).toEqual([0, 2]);
  });

  test("names nothing of a session never given up, the one revision an older session's row names, and nothing whose objects are gone", async () => {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    expect((await commit(worker, 1)).outcome).toBe("committed");
    expect((await commit(worker, 2)).outcome).toBe("committed");
    expect(await retired(worker.sessionId)).toEqual([]);

    // Given up before checkpoint rows were marked: only the session row says.
    await db
      .update(sessions)
      .set({ contextResetCheckpointRevision: 1 })
      .where(eq(sessions.id, worker.sessionId));
    expect(await retired(worker.sessionId)).toEqual([1]);
    await db
      .update(checkpoints)
      .set({ contextRetiredAt: new Date() })
      .where(
        and(
          eq(checkpoints.sessionId, worker.sessionId),
          eq(checkpoints.revision, 0),
        ),
      );
    expect(await retired(worker.sessionId)).toEqual([0, 1]);

    // The object store lost them all: their manifests cannot be read, and a
    // collection told to keep one would skip the session for good.
    await forgetLostCheckpoints(db, new Date());
    expect(await retired(worker.sessionId)).toEqual([]);
    expect(await retired(crypto.randomUUID())).toEqual([]);
  });
});

describe("carrying a cut-off turn on", () => {
  async function cutOffSecondTurn() {
    const worker = await claimedSession(db, gateway, {
      ownerId: crypto.randomUUID(),
    });
    await ranFirstTurn(worker);
    const session = await sessionRow(worker.sessionId);
    await send(session.id, session.ownerId, "the turn that is cut off");
    await db
      .update(turns)
      .set({
        status: "failed",
        terminalReason: "worker_gone",
        deliveryStartedAt: new Date(),
        endedAt: new Date(),
      })
      .where(and(eq(turns.sessionId, session.id), eq(turns.sequence, 2)));
    await db
      .delete(queueMessages)
      .where(eq(queueMessages.sessionId, session.id));
    return { worker, session };
  }

  const carryOn = (session: { id: string; ownerId: string }) =>
    createPostgresSessionUnitOfWork(db).appendInputAtomic({
      principal: { ownerId: session.ownerId },
      sessionId: session.id,
      idempotencyKey: "continue:2",
      payloadHash: crypto.randomUUID(),
      message: "",
      continueTurn: 2,
      limits: LIMITS,
    });

  test("is superseded once a restart is asked for, and stays so after the claim applied it", async () => {
    const { worker, session } = await cutOffSecondTurn();
    await restart(session);

    expect(await carryOn(session)).toEqual({ outcome: "superseded" });

    await gone(worker);
    const row = await applied(session.id);
    // The cut-off turn is of the old context too, though it never ran out.
    expect(row.contextResetTurnSequence).toBe(2);
    expect(await carryOn(session)).toEqual({ outcome: "superseded" });
  });

  test("goes on as before on a session nobody restarted", async () => {
    const { session } = await cutOffSecondTurn();

    expect((await carryOn(session)).outcome).toBe("accepted");
  });
});
