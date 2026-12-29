import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  TURN_SLOT_YIELDED_REASON,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import {
  askedInLine,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { and, desc, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  events,
  queueMessages,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { attemptRequestersOf } from "./attempt-requesters.ts";
import {
  BOUNDARY_STOP_CONTINUATION_MESSAGE,
  DRAIN_CONTINUATION_MESSAGE,
  LONG_RUN_CONTINUATION_MESSAGE,
  requestBoundaryStop,
  TURN_WORKER_DRAINED,
  TURN_YIELD_RESUMED,
  TURN_YIELDED,
} from "./boundary-stop.ts";
import { NEW_WORKER_LINE } from "./cut-off-input.ts";

/**
 * A boundary stop: the platform asks a running turn to stop before its next
 * tool, its worker is told on its poll, and the finalize that ends the turn
 * queues the turn that carries it on.
 */

const OWNER = testCaller("00000000-0000-4000-8000-0000000000b5");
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
const KNOWS: WorkerCapabilities = { boundary_stop: true };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
  });
});

afterEach(async () => {
  await client.close();
});

/** A turn of `kind` the session ran before its first, on a worker long gone. */
const ranBefore = (sessionId: string, kind: "guest" | "member") =>
  db.insert(turns).values({
    sessionId,
    sequence: 0,
    message: "earlier",
    status: "completed",
    attemptId: crypto.randomUUID(),
    requesterKind: "user",
    requesterId: crypto.randomUUID(),
    requesterAuth: {
      method: "slack_link",
      installation_id: crypto.randomUUID(),
      linked_account_id: crypto.randomUUID(),
      linked_account_revision: 1,
      slack_user_kind: kind,
    },
  });

/** A claimed session whose first turn runs. */
async function runningTurn() {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const scope = { ...worker.scope, turn_id: next.input.turn_id };
  const [turn] = await db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, worker.sessionId));
  const [launch] = await db
    .select({ generation: workerLaunches.generation })
    .from(workerLaunches)
    .where(eq(workerLaunches.executionId, worker.executionId));
  if (!turn || !launch) throw new Error("no turn running");
  const ref = {
    executionId: worker.executionId,
    generation: launch.generation,
  };
  return {
    ...worker,
    scope,
    turnRowId: turn.id,
    ref,
    ask: () =>
      requestBoundaryStop(db, { ref, turnRowId: turn.id, reason: "yield" }),
  };
}

type Running = Awaited<ReturnType<typeof runningTurn>>;

/** The worker that takes the session once `worker` is gone. */
async function nextWorker(worker: Running) {
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  const next = await launchSession(db, { sessionId: worker.sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: next.executionId,
      execution_generation: next.generation,
      credential: { kind: "launch_nonce", nonce: next.nonce },
    },
  );
  return workerOf(claimed, next.executionId);
}

const poll = (
  worker: Running,
  body: { capabilities?: WorkerCapabilities; declined?: string } = {
    capabilities: KNOWS,
  },
) =>
  gateway.pendingControl(worker.principal, {
    ...worker.scope,
    answers_after: 0,
    ...(body.capabilities === undefined
      ? {}
      : { capabilities: body.capabilities }),
    ...(body.declined === undefined
      ? {}
      : { boundary_stop_declined: body.declined }),
  });

const finalizeStopped = (
  worker: Running,
  checkpointed: boolean,
  reason: string = TURN_SLOT_YIELDED_REASON,
) =>
  gateway.finalize(worker.principal, {
    ...worker.scope,
    finalize_key: `${worker.scope.attempt_id}:${worker.scope.turn_id}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason,
      result: null,
      usage: null,
    },
    checkpoint: checkpointed
      ? {
          revision: 0,
          manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
          manifest_sha256: "d".repeat(64),
        }
      : null,
  });

const turnsOf = (sessionId: string) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

/**
 * The session's records of turns stopped at a boundary and carried on, in
 * stream order, by the turn each is on.
 */
async function yieldRecords(sessionId: string) {
  const rows = await db
    .select({ payload: events.payload, sequence: turns.sequence })
    .from(events)
    .innerJoin(turns, eq(turns.id, events.turnId))
    .where(and(eq(events.sessionId, sessionId), eq(events.type, "system")))
    .orderBy(events.id);
  return rows.flatMap(({ payload, sequence }): Record<string, unknown>[] => {
    const { subtype } = payload as Record<string, unknown>;
    return subtype === TURN_YIELDED ||
      subtype === TURN_YIELD_RESUMED ||
      subtype === "turn_ran_long" ||
      subtype === TURN_WORKER_DRAINED
      ? [{ ...(payload as object), turn: sequence }]
      : [];
  });
}

async function sessionOf(sessionId: string) {
  const [row] = await db
    .select({ admission: sessions.admissionState, status: sessions.status })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row;
}

async function attemptState(worker: Running) {
  const [row] = await db
    .select({ state: attempts.state })
    .from(attempts)
    .where(eq(attempts.id, worker.scope.attempt_id));
  return row?.state;
}

async function inputReceipt(sessionId: string) {
  const [row] = await db
    .select({ status: receipts.status, error: receipts.error })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "create_session"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    );
  return row;
}

describe("asking a running turn to stop before its next tool", () => {
  test("a turn asked to stop is handed the stop on every poll until it ends", async () => {
    const worker = await runningTurn();
    expect((await poll(worker)).control).toBeNull();

    expect(await worker.ask()).toBe("requested");

    for (const _ of [1, 2]) {
      expect((await poll(worker)).control).toMatchObject({
        kind: "boundary_stop",
        target_turn_id: worker.scope.turn_id,
        reason: "yield",
      });
    }
    // The heartbeat's hint is what makes an idle poller ask.
    const beat = await gateway.heartbeat(worker.token, {
      ...worker.scope,
      attempt_state: "running",
    });
    expect(beat.control_pending).toBe(true);
  });

  test("a worker that does not know the stop is never sent one, and its turn runs on", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");

    expect((await poll(worker, {})).control).toBeNull();

    const [turn] = await turnsOf(worker.sessionId);
    expect(turn?.status).toBe("running");
    expect(turn?.boundaryStopDeclinedAt).not.toBeNull();
    // Declined for good: a later poll that could read it gets none either.
    expect((await poll(worker)).control).toBeNull();
    expect(await worker.ask()).toBe("moved_on");
  });

  test("a worker that declines is not asked again, and its turn runs on", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");
    expect((await poll(worker)).control?.kind).toBe("boundary_stop");

    const declined = await poll(worker, {
      capabilities: KNOWS,
      declined: worker.scope.turn_id ?? "",
    });

    expect(declined.control).toBeNull();
    const [turn] = await turnsOf(worker.sessionId);
    expect(turn?.status).toBe("running");
    expect(turn?.boundaryStopDeclinedAt).not.toBeNull();
    expect((await poll(worker)).control).toBeNull();
    expect(await worker.ask()).toBe("moved_on");
  });

  test("a turn already asked, a worker on its way out and a turn that ended are not asked", async () => {
    const asked = await runningTurn();
    expect(await asked.ask()).toBe("requested");
    expect(await asked.ask()).toBe("moved_on");

    const drained = await runningTurn();
    await db
      .update(workerLaunches)
      .set({ drainRequestedAt: new Date() })
      .where(eq(workerLaunches.executionId, drained.executionId));
    expect(await drained.ask()).toBe("moved_on");

    const going = await runningTurn();
    await db
      .update(attempts)
      .set({ state: "draining" })
      .where(eq(attempts.id, going.scope.attempt_id));
    expect(await going.ask()).toBe("moved_on");

    const ended = await runningTurn();
    await gateway.finalize(ended.principal, {
      ...ended.scope,
      finalize_key: `${ended.scope.attempt_id}:${ended.scope.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: "error",
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    expect(await ended.ask()).toBe("moved_on");
    const [turn] = await turnsOf(ended.sessionId);
    expect(turn?.boundaryStopRequestedAt).toBeNull();
  });

  test("a turn awaiting a person's answer is not asked to stop", async () => {
    const worker = await runningTurn();
    await gateway.registerPending(worker.principal, {
      ...worker.scope,
      request_id: `req_${crypto.randomUUID()}`,
      input_hash: "a".repeat(64),
      request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      announce: { tool_use_id: `toolu_${crypto.randomUUID()}`, tool: "Bash" },
    });

    expect(await worker.ask()).toBe("awaiting_input");
    expect((await poll(worker)).control).toBeNull();
  });

  test("a session with a turn no checkpoint covers is not asked to stop", async () => {
    const worker = await runningTurn();
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "background_writer" })
      .where(eq(sessions.id, worker.sessionId));

    expect(await worker.ask()).toBe("uncovered");
  });

  test("a session that is not active is not asked to stop", async () => {
    const worker = await runningTurn();
    await db
      .update(sessions)
      .set({ admissionState: "pausing", pauseReason: "awaiting_input" })
      .where(eq(sessions.id, worker.sessionId));

    expect(await worker.ask()).toBe("moved_on");
  });
});

describe("a turn stopped at a boundary", () => {
  test("ends interrupted as slot_yielded with its checkpoint, and a turn of the same owner is queued to carry it on, in line from when it stopped", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");
    // The stopped turn joined the line well before it stopped.
    const joined = new Date(Date.now() - 30 * 60_000);
    await db
      .update(turns)
      .set({ queueSince: joined })
      .where(eq(turns.id, worker.turnRowId));

    const finalized = await finalizeStopped(worker, true);

    expect(finalized.status).toBe("interrupted");
    expect(finalized.checkpoint_revision).toBe(0);
    const [stopped, carried, ...rest] = await turnsOf(worker.sessionId);
    expect(rest).toEqual([]);
    expect(stopped).toMatchObject({
      status: "interrupted",
      terminalReason: TURN_SLOT_YIELDED_REASON,
      outcomeUnknown: false,
    });
    expect(carried).toMatchObject({
      status: "queued",
      message: BOUNDARY_STOP_CONTINUATION_MESSAGE,
      requesterKind: stopped?.requesterKind ?? null,
      requesterId: stopped?.requesterId ?? null,
      queueOwner: stopped?.queueOwner ?? null,
      queueSource: stopped?.queueSource ?? null,
    });
    expect(carried?.requesterAuth).toMatchObject({
      carried_from: {
        turn: String(stopped?.sequence),
        reason: "boundary_stop",
      },
    });
    // In line from when it stopped, not from when the stopped turn joined.
    expect(carried?.queueSince?.getTime()).toBeGreaterThanOrEqual(
      stopped?.endedAt?.getTime() ?? Number.POSITIVE_INFINITY,
    );
    expect(carried?.queueSince?.getTime()).toBeGreaterThan(joined.getTime());
    expect(await sessionOf(worker.sessionId)).toEqual({
      admission: "active",
      status: "queued",
    });
    // A stop for a slot is no failure of the input.
    expect(await inputReceipt(worker.sessionId)).toEqual({
      status: "succeeded",
      error: null,
    });
    expect(await attemptState(worker)).toBe("draining");
  });

  const BY_ITSELF = [
    [TURN_SLOT_YIELDED_REASON, "user"],
    ["worker_drained", "user"],
    [TURN_SLOT_YIELDED_REASON, "routine"],
  ] as const;
  for (const [reason, asker] of BY_ITSELF) {
    test(`${asker}, ${reason}: on the next worker the turn that carries on counts who asked for the session's earlier turns`, async () => {
      for (const [kind, expected] of [
        ["guest", "session_outside"],
        ["member", "inside"],
      ] as const) {
        const worker = await runningTurn();
        await db
          .update(turns)
          .set({ requesterKind: asker, sentByPerson: asker === "user" })
          .where(eq(turns.id, worker.turnRowId));
        await ranBefore(worker.sessionId, kind);
        const requesters = async (attemptId: string) =>
          (
            await attemptRequestersOf(db as unknown as Database, {
              sessionId: worker.sessionId,
              attemptId,
            })
          ).attemptRequesters;
        expect(await requesters(worker.scope.attempt_id)).toBe("inside");
        if (reason === TURN_SLOT_YIELDED_REASON) await worker.ask();
        await finalizeStopped(worker, true, reason);
        const second = await nextWorker(worker);
        const next = await gateway.nextInput(second.principal, second.scope);
        expect(next.input?.turn_id).toBe("2");
        expect(await requesters(second.scope.attempt_id)).toBe(expected);
      }
    });
  }

  test("a person's turn that yields comes back as no person's turn", async () => {
    const worker = await runningTurn();
    await db
      .update(turns)
      .set({ sentByPerson: true })
      .where(eq(turns.id, worker.turnRowId));
    expect(await worker.ask()).toBe("requested");

    await finalizeStopped(worker, true);

    const [stopped, carried] = await turnsOf(worker.sessionId);
    expect(stopped?.sentByPerson).toBe(true);
    expect(carried?.sentByPerson).toBe(false);
  });

  test("its worker is handed nothing more and told to go, and the turn that carries on runs on the next worker without a person", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");
    await finalizeStopped(worker, true);

    const after = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(after.input).toBeNull();
    expect(after.draining).toBe(true);

    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
    const [signalled] = await db
      .select({ sessionId: unassignedSessions.sessionId })
      .from(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, worker.sessionId));
    expect(signalled).toBeDefined();
    expect((await sessionOf(worker.sessionId))?.admission).toBe("active");

    const next = await launchSession(db, { sessionId: worker.sessionId });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: next.executionId,
        execution_generation: next.generation,
        credential: { kind: "launch_nonce", nonce: next.nonce },
      },
    );
    const second = workerOf(claimed, next.executionId);
    const delivered = await gateway.nextInput(second.principal, second.scope);
    expect(delivered.input?.turn_id).toBe("2");
    expect(delivered.input?.message).toBe(
      `${NEW_WORKER_LINE}\n\n${BOUNDARY_STOP_CONTINUATION_MESSAGE}`,
    );
  });

  test("a turn its session already had queued runs before the turn that carries on", async () => {
    const worker = await runningTurn();
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: OWNER,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      sessionId: worker.sessionId,
      message: "said while the long turn ran",
    });
    expect(appended.outcome).toBe("accepted");
    expect(await worker.ask()).toBe("requested");

    await finalizeStopped(worker, true);

    const queued = await db
      .select({ message: turns.message })
      .from(queueMessages)
      .innerJoin(turns, eq(turns.id, queueMessages.turnId))
      .where(eq(queueMessages.sessionId, worker.sessionId))
      .orderBy(queueMessages.id);
    expect(queued.map((row) => row.message)).toEqual([
      "said while the long turn ran",
      BOUNDARY_STOP_CONTINUATION_MESSAGE,
    ]);
  });

  test("a capture that fails after the cut carries the turn on in the same worker", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");

    const finalized = await finalizeStopped(worker, false);

    expect(finalized.status).toBe("interrupted");
    expect(finalized.checkpoint_revision).toBeNull();
    const [stopped] = await turnsOf(worker.sessionId);
    expect(stopped).toMatchObject({
      status: "interrupted",
      terminalReason: TURN_SLOT_YIELDED_REASON,
      outcomeUnknown: false,
    });
    expect((await sessionOf(worker.sessionId))?.admission).toBe("active");
    // The slot stays: the worker is not told to go, and takes the turn.
    expect(await attemptState(worker)).toBe("running");
    const next = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(next.draining).toBeUndefined();
    expect(next.input?.message).toBe(BOUNDARY_STOP_CONTINUATION_MESSAGE);
  });

  test("the turn that carries on is handed out with the language its person asked in, and is kept without it", async () => {
    const worker = await runningTurn();
    await db
      .update(turns)
      .set({ message: "예약 표에 한 줄 넣어 줘" })
      .where(eq(turns.id, worker.turnRowId));
    expect(await worker.ask()).toBe("requested");
    await finalizeStopped(worker, false);

    const next = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(next.input?.message).toBe(
      `${BOUNDARY_STOP_CONTINUATION_MESSAGE}\n\n${askedInLine("ko")}`,
    );
    const [, carried] = await turnsOf(worker.sessionId);
    expect(carried?.message).toBe(BOUNDARY_STOP_CONTINUATION_MESSAGE);
  });

  test("the session's stream says the turn yielded, naming the turn that carries on, and says so again when that turn starts", async () => {
    const worker = await runningTurn();
    // The start of a turn nothing was carried into says nothing.
    expect(await yieldRecords(worker.sessionId)).toEqual([]);
    expect(await worker.ask()).toBe("requested");

    await finalizeStopped(worker, false);

    const yielded = {
      type: "system",
      subtype: TURN_YIELDED,
      continued_by: "2",
      turn: 1,
    };
    expect(await yieldRecords(worker.sessionId)).toEqual([yielded]);

    await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });

    expect(await yieldRecords(worker.sessionId)).toEqual([
      yielded,
      {
        type: "system",
        subtype: TURN_YIELD_RESUMED,
        yielded_turn: "1",
        turn: 2,
      },
    ]);
    // Handed out again, the same turn is not said to start twice.
    await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(await yieldRecords(worker.sessionId)).toHaveLength(2);
  });

  test("an interrupted turn with another reason and no checkpoint is still refused", async () => {
    const worker = await runningTurn();

    await expect(
      gateway.finalize(worker.principal, {
        ...worker.scope,
        finalize_key: `${worker.scope.attempt_id}:${worker.scope.turn_id}`,
        final_source_sequence: 0,
        terminal: {
          status: "interrupted",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: null,
      }),
    ).rejects.toMatchObject({ code: "CHECKPOINT_UNAVAILABLE" });
  });

  test("a person's stop of the same turn stands: nothing carries it on", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");
    const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      targetTurnId: worker.scope.turn_id ?? "",
    });
    expect(accepted.outcome).toBe("accepted");
    // The person's stop goes first; the ask waits behind it.
    expect((await poll(worker)).control?.kind).toBe("interrupt");

    await finalizeStopped(worker, true);

    const all = await turnsOf(worker.sessionId);
    expect(all.map((turn) => turn.status)).toEqual(["interrupted"]);
    expect(await yieldRecords(worker.sessionId)).toEqual([]);
    expect((await sessionOf(worker.sessionId))?.status).toBe("idle");
    expect(await attemptState(worker)).toBe("running");
  });

  test("a turn that ended on its own after the ask is left as it ended", async () => {
    const worker = await runningTurn();
    expect(await worker.ask()).toBe("requested");

    await gateway.finalize(worker.principal, {
      ...worker.scope,
      finalize_key: `${worker.scope.attempt_id}:${worker.scope.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: "error",
        result: null,
        usage: null,
      },
      checkpoint: null,
    });

    const all = await turnsOf(worker.sessionId);
    expect(all.map((turn) => [turn.status, turn.terminalReason])).toEqual([
      ["failed", "error"],
    ]);
    expect((await poll(worker)).control).toBeNull();
    const [latest] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId))
      .orderBy(desc(turns.sequence));
    expect(latest?.status).toBe("failed");
  });
});

describe("a turn its worker stopped because it ran long", () => {
  test("ends interrupted as ran_long with its checkpoint though the platform asked nothing: a turn of the same owner carries it on, its worker stays and takes it, and nothing failed", async () => {
    const worker = await runningTurn();

    const finalized = await finalizeStopped(worker, true, "ran_long");

    expect(finalized.status).toBe("interrupted");
    expect(finalized.checkpoint_revision).toBe(0);
    const [stopped, carried, ...rest] = await turnsOf(worker.sessionId);
    expect(rest).toEqual([]);
    expect(stopped).toMatchObject({
      status: "interrupted",
      terminalReason: "ran_long",
      outcomeUnknown: false,
      boundaryStopRequestedAt: null,
      boundaryStopReason: null,
    });
    expect(carried).toMatchObject({
      status: "queued",
      message: LONG_RUN_CONTINUATION_MESSAGE,
      requesterKind: stopped?.requesterKind ?? null,
      requesterId: stopped?.requesterId ?? null,
      queueOwner: stopped?.queueOwner ?? null,
      queueSource: stopped?.queueSource ?? null,
    });
    expect(carried?.requesterAuth).toMatchObject({
      carried_from: {
        turn: String(stopped?.sequence),
        reason: "boundary_stop",
      },
    });
    // Not a failure of the input, and not counted as one.
    expect(await inputReceipt(worker.sessionId)).toEqual({
      status: "succeeded",
      error: null,
    });
    // Nobody waited for its slot: the worker is not told to go.
    expect(await attemptState(worker)).toBe("running");
    const next = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(next.draining).toBeUndefined();
    expect(next.input?.turn_id).toBe("2");
    expect(next.input?.message).toBe(LONG_RUN_CONTINUATION_MESSAGE);
    expect(next.input?.message).toStartWith(
      "This work ran for a long time, so it was paused between two steps and now goes on. Nothing is wrong.",
    );
  });

  test("the session's stream says why the turn went on, naming the turn that carries it on, and says nothing of a yield", async () => {
    const worker = await runningTurn();

    await finalizeStopped(worker, true, "ran_long");
    await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });

    expect(await yieldRecords(worker.sessionId)).toEqual([
      { type: "system", subtype: "turn_ran_long", continued_by: "2", turn: 1 },
    ]);
  });

  test("a capture that fails after the cut is no refusal: the turn is carried on in the same worker all the same", async () => {
    const worker = await runningTurn();

    const finalized = await finalizeStopped(worker, false, "ran_long");

    expect(finalized.status).toBe("interrupted");
    expect(finalized.checkpoint_revision).toBeNull();
    expect(await attemptState(worker)).toBe("running");
    const next = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(next.input?.message).toBe(LONG_RUN_CONTINUATION_MESSAGE);
  });

  test("a turn its session already had queued runs before the turn that carries on", async () => {
    const worker = await runningTurn();
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: OWNER,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      sessionId: worker.sessionId,
      message: "said while the long turn ran",
    });
    expect(appended.outcome).toBe("accepted");

    await finalizeStopped(worker, true, "ran_long");

    const all = await turnsOf(worker.sessionId);
    expect(all.map((turn) => [turn.sequence, turn.status])).toEqual([
      [1, "interrupted"],
      [2, "queued"],
      [3, "queued"],
    ]);
    expect(all[2]?.message).toBe(LONG_RUN_CONTINUATION_MESSAGE);
    // The person who wrote while the long turn ran is answered first.
    const next = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(next.input?.message).toBe("said while the long turn ran");
  });

  test("a person's stop of the same turn stands: nothing carries it on", async () => {
    const worker = await runningTurn();
    const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      targetTurnId: worker.scope.turn_id ?? "",
    });
    expect(accepted.outcome).toBe("accepted");

    await finalizeStopped(worker, true, "ran_long");

    const all = await turnsOf(worker.sessionId);
    expect(all.map((turn) => turn.status)).toEqual(["interrupted"]);
    expect(await yieldRecords(worker.sessionId)).toEqual([]);
  });
});

describe("a turn its worker stopped because the worker was told to stop", () => {
  test("each stop at a boundary moves the turn and its attempt as its row says", async () => {
    // reason, checkpointed → the turn that carries on, the attempt's state,
    // the stream record. Only a slot given up with a checkpoint sends the
    // worker away; a worker told to stop is on its way out either way, and
    // ends at a boundary only with one (the tests below).
    // biome-ignore format: a transition table reads one row a line
    const table = [
      ["slot_yielded", true, BOUNDARY_STOP_CONTINUATION_MESSAGE, "draining", TURN_YIELDED],
      ["slot_yielded", false, BOUNDARY_STOP_CONTINUATION_MESSAGE, "running", TURN_YIELDED],
      ["ran_long", true, LONG_RUN_CONTINUATION_MESSAGE, "running", "turn_ran_long"],
      ["ran_long", false, LONG_RUN_CONTINUATION_MESSAGE, "running", "turn_ran_long"],
      ["worker_drained", true, DRAIN_CONTINUATION_MESSAGE, "draining", TURN_WORKER_DRAINED],
    ] as const;
    const seen: unknown[] = [];
    for (const [reason, checkpointed, message, state, subtype] of table) {
      const worker = await runningTurn();
      const finalized = await finalizeStopped(worker, checkpointed, reason);
      const [stopped, carried, ...rest] = await turnsOf(worker.sessionId);
      const records = await yieldRecords(worker.sessionId);
      seen.push([
        reason,
        checkpointed,
        finalized.status,
        stopped?.terminalReason,
        carried?.status,
        carried?.message,
        rest.length,
        await attemptState(worker),
        records.map((record) => record.subtype),
        (await inputReceipt(worker.sessionId))?.status,
      ]);
      expect(seen.at(-1)).toEqual([
        reason,
        checkpointed,
        "interrupted",
        reason,
        "queued",
        message,
        0,
        state,
        [subtype],
        "succeeded",
      ]);
    }
    expect(seen).toHaveLength(table.length);
  });

  test("with its checkpoint the worker is handed nothing more, and the turn that carries on runs on the next worker, told why", async () => {
    const worker = await runningTurn();

    await finalizeStopped(worker, true, "worker_drained");

    const after = await gateway.nextInput(worker.principal, {
      ...worker.scope,
      turn_id: null,
    });
    expect(after.input).toBeNull();
    expect(after.draining).toBe(true);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
    expect((await sessionOf(worker.sessionId))?.admission).toBe("active");

    const next = await launchSession(db, { sessionId: worker.sessionId });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: next.executionId,
        execution_generation: next.generation,
        credential: { kind: "launch_nonce", nonce: next.nonce },
      },
    );
    const second = workerOf(claimed, next.executionId);
    const delivered = await gateway.nextInput(second.principal, second.scope);
    expect(delivered.input?.turn_id).toBe("2");
    expect(delivered.input?.message).toStartWith(
      `${NEW_WORKER_LINE}\n\nThis work was paused between two steps because the machine it ran on was shutting down, and now goes on in another one. Nothing is wrong.`,
    );
    expect(await yieldRecords(worker.sessionId)).toEqual([
      {
        type: "system",
        subtype: TURN_WORKER_DRAINED,
        continued_by: "2",
        turn: 1,
      },
    ]);
  });

  test("an end with no checkpoint is refused: the turn goes down with its worker, whose own input is not replaced by a continuation", async () => {
    const worker = await runningTurn();
    const [asked] = await turnsOf(worker.sessionId);

    await expect(
      finalizeStopped(worker, false, "worker_drained"),
    ).rejects.toMatchObject({ code: "CHECKPOINT_UNAVAILABLE" });
    expect(
      (await turnsOf(worker.sessionId)).map((turn) => turn.status),
    ).toEqual(["running"]);
    // As the failing worker does on its way out, with the turn still open.
    await gateway.release(worker.principal, {
      ...worker.scope,
      turn_id: null,
      reason: "received SIGTERM",
      stop_kind: "drain",
    });
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });

    const all = await turnsOf(worker.sessionId);
    expect(all[0]).toMatchObject({
      status: "failed",
      terminalReason: "worker_gone",
    });
    // Nothing waits on a recovery decision, and the request is still there to
    // go on from, as after any worker that went away.
    expect((await sessionOf(worker.sessionId))?.admission).toBe("active");
    expect(all.map((turn) => turn.message)).toEqual([asked?.message ?? ""]);
    expect(await yieldRecords(worker.sessionId)).toEqual([]);
  });

  test("whatever the leaving worker does late, and whenever it is replaced, one worker at a time holds the turn that carries on, and its checkpoint is not written over once it is replaced", async () => {
    const late = fc.constantFrom(
      "asks_for_input",
      "finalizes_again",
      "commits_late",
      "is_gone",
      "is_replaced",
    );
    await assertProperty(
      fc.asyncProperty(fc.array(late, { maxLength: 6 }), async (actions) => {
        const old = await runningTurn();
        await finalizeStopped(old, true, "worker_drained");
        const pointer = async () =>
          (
            await db
              .select({ revision: sessions.checkpointRevision })
              .from(sessions)
              .where(eq(sessions.id, old.sessionId))
          )[0]?.revision ?? null;
        let gone = false;
        let replaced = false;
        // Every run ends on the case that matters: replaced, then a commit.
        const ending = ["is_gone", "is_replaced", "commits_late"] as const;
        for (const action of [...actions, ...ending]) {
          const before = await pointer();
          if (action === "asks_for_input") {
            const handed = await gateway
              .nextInput(old.principal, { ...old.scope, turn_id: null })
              .then((next) => next.input)
              .catch(() => null);
            expect(handed).toBeNull();
          } else if (action === "finalizes_again") {
            await finalizeStopped(old, true, "worker_drained").catch(
              () => undefined,
            );
            expect(await pointer()).toBe(before);
          } else if (action === "commits_late") {
            await gateway
              .commitCheckpoint(old.principal, {
                ...old.scope,
                turn_id: old.scope.turn_id ?? "",
                checkpoint: {
                  revision: (before ?? 0) + 1,
                  manifest_ref: `sessions/${old.sessionId}/checkpoints/000000000${(before ?? 0) + 1}/${old.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
                  manifest_sha256: "e".repeat(64),
                },
              })
              .catch(() => undefined);
            if (replaced) expect(await pointer()).toBe(before);
          } else if (action === "is_gone") {
            await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic(
              {
                executionId: old.executionId,
                now: new Date(),
              },
            );
            gone = true;
          } else if (gone && !replaced) {
            const next = await launchSession(db, {
              sessionId: old.sessionId,
            });
            const claimed = await gateway.bootstrapClaim(
              { kind: "bootstrap" },
              {
                execution_id: next.executionId,
                execution_generation: next.generation,
                credential: { kind: "launch_nonce", nonce: next.nonce },
              },
            );
            const second = workerOf(claimed, next.executionId);
            await gateway.nextInput(second.principal, second.scope);
            replaced = true;
          }
          const all = await turnsOf(old.sessionId);
          expect(all).toHaveLength(2);
          const running = all.filter((turn) => turn.status === "running");
          expect(running.length).toBeLessThanOrEqual(replaced ? 1 : 0);
          expect(running[0]?.attemptId).not.toBe(old.scope.attempt_id);
        }
      }),
      { runs: 25 },
    );
  }, 120_000);

  test("a reason the control host does not know, as one from before it reads a drained turn, ends interrupted with its checkpoint and nothing carries it on", async () => {
    const worker = await runningTurn();

    const finalized = await finalizeStopped(
      worker,
      true,
      `not_known_${crypto.randomUUID().slice(0, 8)}`,
    );

    expect(finalized.status).toBe("interrupted");
    const all = await turnsOf(worker.sessionId);
    expect(all.map((turn) => turn.status)).toEqual(["interrupted"]);
    expect(await yieldRecords(worker.sessionId)).toEqual([]);
  });
});
