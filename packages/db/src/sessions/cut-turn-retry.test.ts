import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type EgressClientAddress,
  egressClientAddressOf,
  emptyPermissionPolicy,
  guestUse,
  payloadHash,
  type SessionCatalog,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { dbNow, fromDbNow } from "../db-clock.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  apiKeys,
  attempts,
  events,
  installationConfig,
  memberships,
  receipts,
  routines,
  sessions,
  turns,
  unassignedSessions,
  users,
  workerCredentials,
  workspacePermissionPolicies,
} from "../schema.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { withoutLastTurn } from "../testing/last-turn.ts";
import { launchSession } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession, sendInput } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  CONTINUED_TRACE_LINE,
  CUT_OFF_INPUT_LINE,
  LEFT_TRACE_LINE,
  LEFT_TRACES_LINE,
  NEW_WORKER_LINE,
  NEXT_REQUEST_LINE,
} from "./cut-off-input.ts";
import { CUT_TURN_RUNS } from "./cut-turn-retry.ts";
import {
  CUT_TURN_RETRY_SINCE_KEY,
  cutTurnAfterRetrySince,
  markCutTurnRetrySince,
} from "./cut-turn-retry-since.ts";
import { cutTurnTokenHeld, cutTurnTrace } from "./cut-turn-trace.ts";
import { startupFailedAttention } from "./restore-failures.ts";

/**
 * A turn whose worker went away runs again by itself when nothing says it
 * reached outside: no mark of a call let out to an allowed address, no
 * accepted call_mcp receipt. CUT_TURN_RUNS runs of one input at most, each
 * after the startup backoff; a turn with a trace, one with input waiting
 * behind it, and one whose requester, agent or routine could not ask for it
 * now go to a person's [Continue] as before, as does one begun before every
 * control-host marked what a turn let out, and one whose worker's own bind
 * never held its token or whose token was revoked for another address. Who started the session is not
 * read. worker-ownership-lost.test.ts has the exits themselves.
 */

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
let owner: ReturnType<typeof testCaller>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  owner = testCaller(randomUUID());
  // Every control-host marked what a turn let out since a minute ago.
  await retrySince(sql`clock_timestamp() - interval '1 minute'`);
  // So the stored setting is what is read.
  guestUse.open = true;
});

/** The time the `cut-turn-retry-since` command writes, set to `at`. */
async function retrySince(at: SQL) {
  await db
    .insert(installationConfig)
    .values({ key: CUT_TURN_RETRY_SINCE_KEY, value: sql`to_jsonb(${at})` })
    .onConflictDoUpdate({
      target: installationConfig.key,
      set: { value: sql`to_jsonb(${at})` },
    });
}

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

type Run = Awaited<ReturnType<typeof claimedSession>> & { turnId: string };

const WORKER_ADDRESS = "10.0.3.2";
const BINDS = { egress_start_bind: true } as const;

function address(text: string): EgressClientAddress {
  const parsed = egressClientAddressOf(text);
  if (parsed === null) throw new Error(`${text} is no address`);
  return parsed;
}

/** The hash of the attempt's egress trace ID. */
async function reportToken(attemptId: string): Promise<Uint8Array> {
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  if (!credential) throw new Error("no egress_report credential");
  return credential.tokenHash;
}

/** The worker's own bind of its token, before its engine runs. */
async function startBind(attemptId: string, client = WORKER_ADDRESS) {
  return createPostgresEgressForwardBinding(db).start({
    tokenHash: await reportToken(attemptId),
    client: address(client),
  });
}

/**
 * A session whose first turn a claimed worker is running, its token held by
 * the worker's bind unless `bind` is false.
 */
async function firstRun({ bind = true } = {}): Promise<Run> {
  const worker = await claimedSession(db, gateway, owner, {
    capabilities: BINDS,
  });
  if (bind) await startBind(worker.scope.attempt_id);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return { ...worker, turnId: next.input.turn_id };
}

/** The worker gives its lease up and the scheduler sees it gone. */
async function cutOff(
  run: Pick<Run, "executionId" | "scope">,
  logs?: MemoryLogSink,
) {
  await db
    .update(attempts)
    .set({ leaseExpiresAt: fromDbNow(-1_000) })
    .where(eq(attempts.id, run.scope.attempt_id));
  await createPostgresWorkerUnitOfWork(
    db,
    logs ? { logger: new StructuredLogger({ sinks: [logs] }) } : {},
  ).confirmExecutionGoneAtomic({
    executionId: run.executionId,
    now: new Date(),
    endReason: WORKER_LEASE_LOST_END_REASON,
  });
}

/**
 * The worker went away with no word (killed, out of memory, its node gone),
 * its lease still live, and no person asked for the stop.
 */
async function goneAway(run: Pick<Run, "executionId">) {
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: run.executionId,
    now: new Date(),
  });
}

/** Once the backoff is over, the next worker takes the next queued turn. */
async function nextRun(sessionId: string): Promise<Run> {
  await db
    .update(sessions)
    .set({ restoreRetryAt: fromDbNow(-1_000) })
    .where(eq(sessions.id, sessionId));
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
      capabilities: BINDS,
    },
  );
  const worker = { ...workerOf(claimed, launch.executionId), sessionId };
  await startBind(worker.scope.attempt_id);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return { ...worker, turnId: next.input.turn_id };
}

async function complete(run: Run) {
  await gateway.finalize(run.principal, {
    ...run.scope,
    turn_id: run.turnId,
    finalize_key: `${run.scope.attempt_id}:${run.turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: null,
  });
}

/** A tool call of the turn that went out, recorded before it did. */
async function callMcpAccepted(sessionId: string, turnId: string) {
  await db.insert(receipts).values({
    id: randomUUID(),
    ownerId: owner.ownerId,
    operation: "call_mcp",
    status: "accepted",
    targetRef: { session_id: sessionId, turn_id: turnId },
  });
}

async function turnsOf(sessionId: string) {
  return db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      message: turns.message,
      prependedTurn: turns.prependedTurn,
      prependSkipReason: turns.prependSkipReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
}

async function sessionOf(sessionId: string) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

/** What the stream said of each lost turn: whether it runs again. */
async function lostStatuses(sessionId: string) {
  const rows = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.sessionId, sessionId), eq(events.type, "status")))
    .orderBy(asc(events.id));
  return rows
    .map((row) => row.payload as Record<string, unknown>)
    .filter((payload) => payload.code === "WORKER_OWNERSHIP_LOST")
    .map((payload) => ({
      phase: payload.phase,
      retry: payload.retry ?? null,
    }));
}

const FAILED = "failed";
const first = {
  sequence: 1,
  message: "first input",
  prependedTurn: null,
  prependSkipReason: null,
};
const retryOf = (cut: number, status: string) => ({
  sequence: cut + 1,
  status,
  message: "first input",
  prependedTurn: cut,
  prependSkipReason: "retry" as const,
});

describe("a cut-off turn that left no trace", () => {
  test("runs again by itself: one queued turn with its input, after a 30 s backoff, no startup failure said", async () => {
    const run = await firstRun();
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
      retryOf(1, "queued"),
    ]);
    // The public turn says so, for a screen to show the message once.
    const said = await Promise.all(
      ["1", "2"].map((turnId) =>
        createPostgresSessionReader(db).getTurn(
          owner.ownerId,
          run.sessionId,
          turnId,
        ),
      ),
    );
    expect(said.map((turn) => turn?.runs_again_turn_id)).toEqual([
      undefined,
      "1",
    ]);
    const session = await sessionOf(run.sessionId);
    expect(session.status).toBe("queued");
    expect(session.admissionState).toBe("active");
    expect(session.restoreFailureCount).toBe(0);
    expect(startupFailedAttention(session)).toBeNull();
    const wait =
      (session.restoreRetryAt?.getTime() ?? 0) - (await dbNow(db)).getTime();
    expect(wait).toBeGreaterThan(25_000);
    expect(wait).toBeLessThanOrEqual(30_000);
    // In line, but nothing launches before the backoff ends.
    const signals = await db
      .select({ sessionId: unassignedSessions.sessionId })
      .from(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, run.sessionId));
    expect(signals).toHaveLength(1);
    await expect(
      launchSession(db, { sessionId: run.sessionId }),
    ).rejects.toThrow("is not launchable");
    expect(await lostStatuses(run.sessionId)).toEqual([
      { phase: "queued", retry: "again" },
    ]);
    // The retry is the input's one continuation, accepted for no one.
    const [receipt] = await db
      .select({
        status: receipts.status,
        actor: receipts.actor,
        result: receipts.result,
      })
      .from(receipts)
      .where(
        and(
          eq(receipts.operation, "append_message"),
          sql`${receipts.targetRef}->>'session_id' = ${run.sessionId}`,
        ),
      );
    expect(receipt?.status).toBe("accepted");
    expect(receipt?.actor).toBeNull();
    expect((receipt?.result as { turn_id: string }).turn_id).toBe("2");
  });

  test("runs again with the authors of the posts the cut-off turn was given", async () => {
    const run = await firstRun();
    const given = [
      {
        kind: "slack_user" as const,
        team_id: "T0OPS",
        id: "U0GUEST",
        standing: "guest" as const,
      },
    ];
    await db
      .update(turns)
      .set({ textAuthors: given })
      .where(eq(turns.sessionId, run.sessionId));
    await cutOff(run);
    const kept = await db
      .select({ textAuthors: turns.textAuthors })
      .from(turns)
      .where(eq(turns.sessionId, run.sessionId));
    expect(kept).toEqual([{ textAuthors: given }, { textAuthors: given }]);
  });

  test("a worker that went away with no word (worker_gone) runs it again too", async () => {
    const run = await firstRun();
    await goneAway(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
      retryOf(1, "queued"),
    ]);
    const [cut] = await db
      .select({ terminalReason: turns.terminalReason })
      .from(turns)
      .where(and(eq(turns.sessionId, run.sessionId), eq(turns.sequence, 1)));
    expect(cut?.terminalReason).toBe("worker_gone");
    expect(await lostStatuses(run.sessionId)).toEqual([
      { phase: "queued", retry: "again" },
    ]);
  });

  test("a person's [Continue] of it answers with the retry, and makes no turn", async () => {
    const run = await firstRun();
    await cutOff(run);
    const pressed = await createPostgresSessionUnitOfWork(db).appendInputAtomic(
      {
        principal: { ...owner, requestId: randomUUID() },
        sessionId: run.sessionId,
        idempotencyKey: randomUUID(),
        // What the session service sends for a continuation.
        payloadHash: payloadHash({ continue_turn: 1 }),
        message: "",
        continueTurn: 1,
        limits: LIMITS,
      },
    );
    expect(pressed.outcome).toBe("replayed");
    expect(
      pressed.outcome === "replayed" ? pressed.response.turn_id : null,
    ).toBe("2");
    expect(await turnsOf(run.sessionId)).toHaveLength(2);
  });

  test("the retry's worker getting ready clears the backoff", async () => {
    const run = await firstRun();
    await cutOff(run);
    const again = await nextRun(run.sessionId);
    expect(again.turnId).toBe("2");
    const session = await sessionOf(run.sessionId);
    expect(session.restoreRetryAt).toBeNull();
    expect(session.restoreFailureCount).toBe(0);
  });

  test("the run that gets through goes on as any turn: the second run completes", async () => {
    const run = await firstRun();
    await cutOff(run);
    await complete(await nextRun(run.sessionId));

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
      retryOf(1, "completed"),
    ]);
  });

  test("the third run gets through: the second retry waits 60 s, then completes", async () => {
    const run = await firstRun();
    await cutOff(run);
    await cutOff(await nextRun(run.sessionId));
    const session = await sessionOf(run.sessionId);
    const wait =
      (session.restoreRetryAt?.getTime() ?? 0) - (await dbNow(db)).getTime();
    expect(wait).toBeGreaterThan(55_000);
    expect(wait).toBeLessThanOrEqual(60_000);
    await complete(await nextRun(run.sessionId));

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
      retryOf(1, FAILED),
      retryOf(2, "completed"),
    ]);
  });

  test(`after ${CUT_TURN_RUNS} runs cut off, none more: the last says the retries ended`, async () => {
    expect(CUT_TURN_RUNS).toBe(3);
    const run = await firstRun();
    await cutOff(run);
    await cutOff(await nextRun(run.sessionId));
    await cutOff(await nextRun(run.sessionId));

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
      retryOf(1, FAILED),
      retryOf(2, FAILED),
    ]);
    const session = await sessionOf(run.sessionId);
    expect(session.status).toBe("idle");
    expect(session.admissionState).toBe("active");
    expect(await lostStatuses(run.sessionId)).toEqual([
      { phase: "queued", retry: "again" },
      { phase: "queued", retry: "again" },
      { phase: "idle", retry: "gave_up" },
    ]);
    // A person can still go on from the last: the count refuses nothing.
    const pressed = await createPostgresSessionUnitOfWork(db).appendInputAtomic(
      {
        principal: { ...owner, requestId: randomUUID() },
        sessionId: run.sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: payloadHash({ continue_turn: 3 }),
        message: "",
        continueTurn: 3,
        limits: LIMITS,
      },
    );
    expect(pressed.outcome).toBe("accepted");
  });

  test("the thread hears once that it runs again, and of the last run with its button", async () => {
    const run = await firstRun();
    const { linkId } = await fixtureSessionThread(db, run.sessionId);
    // The thread opened the session: its first turn is the thread's.
    await db
      .update(schema.sessionLinks)
      .set({ createdAt: new Date(0) })
      .where(eq(schema.sessionLinks.id, linkId));
    await cutOff(run);
    await cutOff(await nextRun(run.sessionId));
    await cutOff(await nextRun(run.sessionId));

    const owed = await createPostgresSlackOutboxStore(db).unansweredTurns(10);
    expect(
      owed.map((turn) => ({
        turnId: turn.turnId,
        retry: turn.cutTurnRetry ?? null,
      })),
    ).toEqual([
      { turnId: 1, retry: "again" },
      { turnId: 3, retry: "gave_up" },
    ]);
  });
});

test("a web input's run again is not shown in its thread a second time", async () => {
  const run = await firstRun();
  const { linkId } = await fixtureSessionThread(db, run.sessionId);
  await db
    .update(schema.sessionLinks)
    .set({ createdAt: new Date(0) })
    .where(eq(schema.sessionLinks.id, linkId));
  await db
    .update(turns)
    .set({ channel: "web" })
    .where(eq(turns.sessionId, run.sessionId));
  await cutOff(run);
  expect(await turnsOf(run.sessionId)).toHaveLength(2);

  const shown =
    await createPostgresSlackOutboxStore(db).unpostedInstructions(10);
  expect(shown.map((turn) => turn.turnId)).toEqual([1]);
});

describe("a cut-off turn that is not run again by itself", () => {
  test("an accepted call_mcp receipt of the turn: no retry, the stream names none", async () => {
    const run = await firstRun();
    await callMcpAccepted(run.sessionId, run.turnId);
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
    ]);
    expect((await sessionOf(run.sessionId)).restoreRetryAt).toBeNull();
    expect(await lostStatuses(run.sessionId)).toEqual([
      { phase: "idle", retry: null },
    ]);
  });

  test("the turn's mark of a call let out to an allowed address: no retry", async () => {
    const run = await firstRun();
    await db
      .update(turns)
      .set({ forwardAllowedAt: new Date() })
      .where(eq(turns.sessionId, run.sessionId));
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
    ]);
  });

  test("a turn the trace check cannot find reads as one that left a trace", async () => {
    const run = await firstRun();
    expect(
      await cutTurnTrace(db, {
        ownerId: owner.ownerId,
        sessionId: run.sessionId,
        turnSequence: 99,
      }),
    ).toBe("turn_unknown");
    expect(
      await cutTurnTrace(db, {
        ownerId: owner.ownerId,
        sessionId: run.sessionId,
        turnSequence: 1,
      }),
    ).toBeNull();
  });

  test("a call_mcp receipt of another turn or another session is no trace of this one", async () => {
    const run = await firstRun();
    await callMcpAccepted(run.sessionId, "2");
    await callMcpAccepted(randomUUID(), run.turnId);
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toHaveLength(2);
  });

  test("a session not active (a pause draining) runs nothing again", async () => {
    const run = await firstRun();
    await db
      .update(sessions)
      .set({ admissionState: "pausing" })
      .where(eq(sessions.id, run.sessionId));
    await cutOff(run);

    expect(
      (await turnsOf(run.sessionId)).filter((turn) => turn.sequence > 1),
    ).toEqual([]);
  });
});

describe("the log line of a cut-off turn not run again", () => {
  const passedOver = (logs: MemoryLogSink) =>
    logs.records
      .filter((record) => record.event === "turn.cut_retry_passed_over")
      .map((record) => ({
        session: record.session_id,
        turn: record.turn_id,
        fields: record.fields,
      }));

  test("names the session, the turn and the trace it left; a turn run again leaves none", async () => {
    const run = await firstRun();
    const logs = new MemoryLogSink();
    await cutOff(run, logs);
    expect(passedOver(logs)).toEqual([]);

    const second = await nextRun(run.sessionId);
    await callMcpAccepted(run.sessionId, second.turnId);
    await cutOff(second, logs);
    expect(passedOver(logs)).toEqual([
      { session: run.sessionId, turn: "2", fields: { reason: "call_mcp" } },
    ]);
  });

  test("names the check it failed when no trace was read: runs used, the token not held", async () => {
    const run = await firstRun();
    await cutOff(run);
    await cutOff(await nextRun(run.sessionId));
    const logs = new MemoryLogSink();
    await cutOff(await nextRun(run.sessionId), logs);
    const unbound = await firstRun({ bind: false });
    await cutOff(unbound, logs);

    expect(passedOver(logs)).toEqual([
      { session: run.sessionId, turn: "3", fields: { reason: "runs_used" } },
      {
        session: unbound.sessionId,
        turn: "1",
        fields: { reason: "token_not_held" },
      },
    ]);
  });
});

describe("input that waited behind the cut-off turn", () => {
  async function cutWithInputBehind(trace: boolean) {
    const run = await firstRun();
    if (trace) await callMcpAccepted(run.sessionId, run.turnId);
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: owner,
      sessionId: run.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "second input",
      limits: LIMITS,
    });
    expect(appended.outcome).toBe("accepted");
    await cutOff(run);
    return { run, next: await nextRun(run.sessionId) };
  }

  test("goes on from it with no retry; with no trace, its input is put first", async () => {
    const { run, next } = await cutWithInputBehind(false);
    expect(next.turnId).toBe("2");
    const [delivered] = await db
      .select({
        prependedTurn: turns.prependedTurn,
        prependSkipReason: turns.prependSkipReason,
      })
      .from(turns)
      .where(and(eq(turns.sessionId, run.sessionId), eq(turns.sequence, 2)));
    expect(delivered).toEqual({ prependedTurn: 1, prependSkipReason: null });
    expect(await turnsOf(run.sessionId)).toHaveLength(2);
  });

  test("with a trace, its input is only told of: the skip says why, and only [Continue] runs it", async () => {
    const run = await firstRun();
    await callMcpAccepted(run.sessionId, run.turnId);
    await createPostgresSessionUnitOfWork(db).appendInputAtomic({
      principal: owner,
      sessionId: run.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "second input",
      limits: LIMITS,
    });
    await cutOff(run);
    await db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, run.sessionId));
    const launch = await launchSession(db, { sessionId: run.sessionId });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
    const worker = workerOf(claimed, launch.executionId);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input?.turn_id).toBe("2");
    expect(withoutLastTurn(next.input?.message ?? "")).toBe(
      `${LEFT_TRACE_LINE}\n\nfirst input\n\n${NEW_WORKER_LINE}\n\nThe new request:\n\nsecond input`,
    );
    const [delivered] = await db
      .select({
        prependedTurn: turns.prependedTurn,
        prependSkipReason: turns.prependSkipReason,
      })
      .from(turns)
      .where(and(eq(turns.sessionId, run.sessionId), eq(turns.sequence, 2)));
    expect(delivered).toEqual({
      prependedTurn: 1,
      prependSkipReason: "left_trace",
    });
  });
});

describe("a cut-off turn that left no trace of its own", () => {
  const append = async (
    sessionId: string,
    given: { message: string } | { continueTurn: number },
  ) => {
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: { ...owner, requestId: randomUUID() },
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: payloadHash(given),
      message: "",
      ...given,
      limits: LIMITS,
    });
    expect(appended.outcome).toBe("accepted");
  };
  const given = async (run: Run) => {
    const { input } = await gateway.nextInput(run.principal, run.scope);
    return withoutLastTurn(input?.message ?? "");
  };
  /** Turn 1, which left a trace unless `trace` is false, was cut off. */
  const tracedCut = async ({ trace = true, bind = true } = {}) => {
    const run = await firstRun({ bind });
    if (trace) await callMcpAccepted(run.sessionId, run.turnId);
    await cutOff(run);
    expect(await turnsOf(run.sessionId)).toHaveLength(1);
    return run.sessionId;
  };
  /** Then a person's [Continue] of it was cut off too. */
  const continuedCut = async (sessionId: string) => {
    await append(sessionId, { continueTurn: 1 });
    await cutOff(await nextRun(sessionId));
  };

  test("a [Continue] of one that did is not run again: a person is asked once more", async () => {
    const sessionId = await tracedCut();
    await continuedCut(sessionId);
    expect(await turnsOf(sessionId)).toHaveLength(2);

    await append(sessionId, { continueTurn: 2 });
    expect(await given(await nextRun(sessionId))).toEndWith(
      `${CONTINUED_TRACE_LINE}\n\nfirst input`,
    );
  });

  test("nor is one of a turn whose calls may have gone out unmarked", async () => {
    const sessionId = await tracedCut({ trace: false, bind: false });
    await continuedCut(sessionId);
    expect(await turnsOf(sessionId)).toHaveLength(2);
  });

  test("nor is one of a turn begun before every control-host marked what a turn let out", async () => {
    await retrySince(sql`clock_timestamp() + interval '1 hour'`);
    const sessionId = await tracedCut({ trace: false });
    await retrySince(sql`clock_timestamp()`);
    await continuedCut(sessionId);
    expect(await turnsOf(sessionId)).toHaveLength(2);

    await append(sessionId, { message: "second input" });
    expect(await given(await nextRun(sessionId))).toStartWith(
      `${LEFT_TRACE_LINE}\n\nfirst input`,
    );
  });

  test("a [Continue] of one that did, with a message behind it, is only told of", async () => {
    const sessionId = await tracedCut();
    await append(sessionId, { continueTurn: 1 });
    const second = await nextRun(sessionId);
    await append(sessionId, { message: "second input" });
    await cutOff(second);
    const message = await given(await nextRun(sessionId));
    expect(message).toStartWith(`${LEFT_TRACE_LINE}\n\nfirst input`);
    expect(message).toEndWith("The new request:\n\nsecond input");
    expect(message).not.toContain(CUT_OFF_INPUT_LINE);
  });

  test("a message told of one that did runs again told of it too, and so does what is sent after it", async () => {
    const sessionId = await tracedCut();
    await append(sessionId, { message: "go on" });
    await cutOff(await nextRun(sessionId));
    expect(await turnsOf(sessionId)).toHaveLength(3);
    const third = await nextRun(sessionId);
    const again = await given(third);
    expect(again).toStartWith(`${LEFT_TRACE_LINE}\n\nfirst input`);
    expect(again).toEndWith("The new request:\n\ngo on");

    await append(sessionId, { message: "third input" });
    await cutOff(third);
    const after = await given(await nextRun(sessionId));
    expect(after).toStartWith(`${LEFT_TRACE_LINE}\n\nfirst input`);
    expect(after).toEndWith(
      `${CUT_OFF_INPUT_LINE}\n\ngo on\n\nThe new request:\n\nthird input`,
    );
  });

  test("a [Continue] of a message told of one that did is told of it too", async () => {
    const sessionId = await tracedCut();
    await append(sessionId, { message: "go on" });
    const second = await nextRun(sessionId);
    await retrySince(sql`clock_timestamp() + interval '1 hour'`);
    await cutOff(second);
    expect(await turnsOf(sessionId)).toHaveLength(2);

    await append(sessionId, { continueTurn: 2 });
    const message = await given(await nextRun(sessionId));
    expect(message).toStartWith(`${LEFT_TRACE_LINE}\n\nfirst input`);
    expect(message).toEndWith("\n\ngo on");
  });

  test("a message told of one that left one too is cut off: the next is told of both, oldest first", async () => {
    const sessionId = await tracedCut();
    await append(sessionId, { message: "go on" });
    const second = await nextRun(sessionId);
    await callMcpAccepted(sessionId, second.turnId);
    await cutOff(second);
    expect(await turnsOf(sessionId)).toHaveLength(2);

    await append(sessionId, { message: "third input" });
    const message = await given(await nextRun(sessionId));
    expect(message).toStartWith(
      `${LEFT_TRACES_LINE}\n\nfirst input\n\n${NEXT_REQUEST_LINE}\n\ngo on\n\n`,
    );
    expect(message).toEndWith("The new request:\n\nthird input");
  });

  const beforeSince = async () => {
    await retrySince(sql`clock_timestamp() + interval '1 hour'`);
    return tracedCut({ trace: false });
  };
  test.each([
    ["it began before calls were marked", beforeSince],
    [
      "its calls may have gone out unmarked",
      () => tracedCut({ trace: false, bind: false }),
    ],
  ])("a [Continue] is told to look first where %s", async (_, cut) => {
    const sessionId = await cut();
    await append(sessionId, { continueTurn: 1 });
    expect(await given(await nextRun(sessionId))).toEndWith(
      `${CONTINUED_TRACE_LINE}\n\nfirst input`,
    );
  });
});

describe("an attempt whose calls may have gone out without its token", () => {
  const notRunAgain = async (sessionId: string) => {
    expect(await turnsOf(sessionId)).toEqual([{ ...first, status: FAILED }]);
    expect((await sessionOf(sessionId)).restoreRetryAt).toBeNull();
    expect(await lostStatuses(sessionId)).toEqual([
      { phase: "idle", retry: null },
    ]);
  };

  test("the worker's bind never held the token (it failed, or no answer came): no retry", async () => {
    const run = await firstRun({ bind: false });
    await cutOff(run);
    await notRunAgain(run.sessionId);
  });

  test("a worker without a token: no retry", async () => {
    const worker = await claimedSession(db, gateway, owner, {
      capabilities: {},
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    await cutOff(worker);
    await notRunAgain(worker.sessionId);
  });

  /** The receipt an older release left when it revoked the attempt's token. */
  const revokedByOlderRelease = (run: Run) =>
    db.insert(receipts).values({
      id: crypto.randomUUID(),
      ownerId: owner.ownerId,
      operation: "revoke_egress_token",
      targetRef: { session_id: run.sessionId, turn_id: null, request_id: null },
      status: "succeeded",
      result: {
        attempt_id: run.scope.attempt_id,
        reason: "source_address_changed",
        via: "start_bind",
      },
    });

  test("a stored `revoke_egress_token` receipt: no retry", async () => {
    const run = await firstRun();
    await revokedByOlderRelease(run);
    await cutOff(run);
    await notRunAgain(run.sessionId);
  });

  test("another session's revoked token says nothing of this attempt's", async () => {
    const run = await firstRun();
    const other = await firstRun();
    await revokedByOlderRelease(other);
    await cutOff(run);
    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
      retryOf(1, "queued"),
    ]);
  });

  test("a turn whose attempt is not found, or is another session's, is not taken as holding its token", async () => {
    const run = await firstRun();
    const other = await firstRun();
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, run.sessionId));
    if (!turn) throw new Error("no turn");
    const held = () =>
      cutTurnTokenHeld(db, {
        ownerId: owner.ownerId,
        sessionId: run.sessionId,
        turnRowId: turn.id,
      });
    expect(await held()).toBe(true);

    await db
      .update(turns)
      .set({ attemptId: other.scope.attempt_id })
      .where(eq(turns.id, turn.id));
    expect(await held()).toBe(false);

    await db
      .update(turns)
      .set({ attemptId: randomUUID() })
      .where(eq(turns.id, turn.id));
    expect(await held()).toBe(false);
  });
});

describe("a turn begun before every control-host marked what a turn let out", () => {
  const noTimeWritten = () =>
    db
      .delete(installationConfig)
      .where(eq(installationConfig.key, CUT_TURN_RETRY_SINCE_KEY));

  test("with no time written, nothing runs again and the stream names no retry", async () => {
    await noTimeWritten();
    const run = await firstRun();
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
    ]);
    expect((await sessionOf(run.sessionId)).restoreRetryAt).toBeNull();
    expect(await lostStatuses(run.sessionId)).toEqual([
      { phase: "idle", retry: null },
    ]);
  });

  test("a turn queued before the time, on an attempt begun after it, is not run again", async () => {
    const run = await firstRun();
    await db
      .update(turns)
      .set({ createdAt: sql`clock_timestamp() - interval '2 minutes'` })
      .where(eq(turns.sessionId, run.sessionId));
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
    ]);
  });

  test("a turn queued after the time, on an attempt begun before it, is not run again", async () => {
    const run = await firstRun();
    await db
      .update(attempts)
      .set({ startedAt: sql`clock_timestamp() - interval '2 minutes'` })
      .where(eq(attempts.id, run.scope.attempt_id));
    await cutOff(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { ...first, status: FAILED },
    ]);
  });

  test("a turn whose attempt is not found, or is another session's, is not taken as begun after it", async () => {
    const run = await firstRun();
    const other = await firstRun();
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, run.sessionId));
    if (!turn) throw new Error("no turn");
    expect(await cutTurnAfterRetrySince(db, turn.id)).toBe(true);

    await db
      .update(turns)
      .set({ attemptId: other.scope.attempt_id })
      .where(eq(turns.id, turn.id));
    expect(await cutTurnAfterRetrySince(db, turn.id)).toBe(false);

    await db
      .update(turns)
      .set({ attemptId: randomUUID() })
      .where(eq(turns.id, turn.id));
    expect(await cutTurnAfterRetrySince(db, turn.id)).toBe(false);
  });

  test("with no time written, the input that waited behind it is not put first: the skip says why", async () => {
    await noTimeWritten();
    const run = await firstRun();
    await createPostgresSessionUnitOfWork(db).appendInputAtomic({
      principal: owner,
      sessionId: run.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "second input",
      limits: LIMITS,
    });
    await cutOff(run);
    const next = await nextRun(run.sessionId);
    expect(next.turnId).toBe("2");
    const [delivered] = await db
      .select({
        prependedTurn: turns.prependedTurn,
        prependSkipReason: turns.prependSkipReason,
      })
      .from(turns)
      .where(and(eq(turns.sessionId, run.sessionId), eq(turns.sequence, 2)));
    expect(delivered).toEqual({
      prependedTurn: 1,
      prependSkipReason: "left_trace",
    });
  });

  test("the command's time moves to now each time it is written, never kept from before", async () => {
    await retrySince(sql`'2026-01-02T03:04:05Z'::timestamptz`);
    const written = await markCutTurnRetrySince(db);
    const [row] = await db
      .select({
        moved: sql<boolean>`(${installationConfig.value} #>> '{}')::timestamptz > '2026-01-02T03:04:05Z'::timestamptz`,
        same: sql<boolean>`(${installationConfig.value} #>> '{}') = ${written}`,
      })
      .from(installationConfig)
      .where(eq(installationConfig.key, CUT_TURN_RETRY_SINCE_KEY));
    expect(row).toEqual({ moved: true, same: true });
  });
});

/** The session's agent and its workspace, which the session is then in. */
async function agentOfSession(sessionId: string) {
  const [row] = await db
    .select({ agentId: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("the session names no agent");
  await db
    .update(sessions)
    .set({ workspaceId: row.workspaceId })
    .where(eq(sessions.id, sessionId));
  return row;
}

async function askedBy(
  sessionId: string,
  requester: {
    actorId?: string | null;
    requesterAuth?: unknown;
    requesterKind: string | null;
    requesterId: string | null;
  },
) {
  await db
    .update(turns)
    .set({ actorId: null, ...requester })
    .where(eq(turns.sessionId, sessionId));
}

/** A routine of the session's agent, on. */
async function routineIn(sessionId: string): Promise<string> {
  const { workspaceId, agentId } = await agentOfSession(sessionId);
  // One Slack app per agent: the second session posts through the first's.
  const installed = async () =>
    (
      await db
        .select({ installationId: schema.sessionLinks.installationId })
        .from(schema.sessionLinks)
        .where(eq(schema.sessionLinks.agentId, agentId))
    )[0];
  if ((await installed()) === undefined) {
    await fixtureSessionThread(db, sessionId);
  }
  const link = await installed();
  const routine = await createPostgresRoutineStore(db).create(
    routineInput({
      workspaceId,
      agentId,
      installationId: link?.installationId ?? "",
      sessionId,
    }),
  );
  return routine.id;
}

const routineRunBy = (requesterId: string, kind = "guest") => ({
  requesterKind: "routine",
  requesterId,
  requesterAuth: { method: "routine", slack_user_kind: kind },
});

async function setGuests(sessionId: string, enabled: boolean) {
  const { workspaceId } = await agentOfSession(sessionId);
  await db
    .update(schema.workspaces)
    .set({
      settings: sql`jsonb_set(settings, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean))`,
    })
    .where(eq(schema.workspaces.id, workspaceId));
}

type Asker = {
  name: string;
  /** Who asked for the running turn, made in the session's workspace. */
  ask: (sessionId: string) => Promise<() => Promise<unknown>>;
};

// Each requester as the turn row names it, and what takes away its right to
// ask: the retry is judged on the row alone, for whoever started the session.
const ASKERS: Asker[] = [
  {
    name: "an administrator denied submission after the first delivery",
    async ask(sessionId) {
      const { workspaceId } = await agentOfSession(sessionId);
      const caller = await person(db, workspaceId, "admin");
      const userId = caller.actor?.userId ?? "";
      await askedBy(sessionId, { requesterKind: "user", requesterId: userId });
      return () =>
        db.insert(workspacePermissionPolicies).values({
          workspaceId,
          revision: 1,
          changedBy: userId,
          policy: {
            ...emptyPermissionPolicy(workspaceId),
            assignments: [
              {
                target: { kind: "user", id: userId },
                roles: [],
                groups: [],
                permissions: [{ action: "session.submit", effect: "deny" }],
              },
            ],
          },
        });
    },
  },
  {
    name: "a person (user and membership)",
    async ask(sessionId) {
      const { workspaceId } = await agentOfSession(sessionId);
      const caller = await person(db, workspaceId, "admin");
      const userId = caller.actor?.userId ?? "";
      await askedBy(sessionId, {
        actorId: userId,
        requesterKind: "user",
        requesterId: userId,
      });
      return () =>
        db
          .update(memberships)
          .set({ disabledAt: new Date() })
          .where(eq(memberships.userId, userId));
    },
  },
  {
    name: "a person whose user is disabled",
    async ask(sessionId) {
      const { workspaceId } = await agentOfSession(sessionId);
      const caller = await person(db, workspaceId, "admin");
      const userId = caller.actor?.userId ?? "";
      await askedBy(sessionId, {
        actorId: userId,
        requesterKind: "user",
        requesterId: userId,
      });
      return () =>
        db
          .update(users)
          .set({ disabledAt: new Date() })
          .where(eq(users.id, userId));
    },
  },
  {
    name: "an agent's key",
    async ask(sessionId) {
      const { workspaceId, agentId } = await agentOfSession(sessionId);
      const keyId = randomUUID();
      await db.insert(apiKeys).values({
        id: keyId,
        keyHash: Buffer.from(randomUUID()),
        ownerId: workspaceId,
        workspaceId,
        kind: "agent",
        agentId,
        scopes: ["sessions:write"],
      });
      await askedBy(sessionId, {
        requesterKind: "api_key",
        requesterId: keyId,
      });
      return () =>
        db
          .update(apiKeys)
          .set({ revokedAt: new Date() })
          .where(eq(apiKeys.id, keyId));
    },
  },
  {
    name: "a person's recorded key that loses its write scope",
    async ask(sessionId) {
      const { workspaceId } = await agentOfSession(sessionId);
      const maker = await person(db, workspaceId, "admin");
      const userId = maker.actor?.userId ?? "";
      const keyId = randomUUID();
      await db.insert(apiKeys).values({
        id: keyId,
        keyHash: Buffer.from(randomUUID()),
        ownerId: workspaceId,
        workspaceId,
        kind: "personal",
        createdByUserId: userId,
        scopes: ["sessions:write"],
      });
      await askedBy(sessionId, {
        requesterKind: "user",
        requesterId: userId,
        requesterAuth: { method: "personal_key", api_key_id: keyId },
      });
      return () =>
        db
          .update(apiKeys)
          .set({ scopes: ["sessions:read"] })
          .where(eq(apiKeys.id, keyId));
    },
  },
  {
    name: "a personal key whose maker's membership is disabled",
    async ask(sessionId) {
      const { workspaceId } = await agentOfSession(sessionId);
      const maker = await person(db, workspaceId, "admin");
      const userId = maker.actor?.userId ?? "";
      const keyId = randomUUID();
      await db.insert(apiKeys).values({
        id: keyId,
        keyHash: Buffer.from(randomUUID()),
        ownerId: workspaceId,
        workspaceId,
        kind: "personal",
        createdByUserId: userId,
        scopes: ["sessions:write"],
      });
      await askedBy(sessionId, {
        requesterKind: "api_key",
        requesterId: keyId,
      });
      return () =>
        db
          .update(memberships)
          .set({ disabledAt: new Date() })
          .where(eq(memberships.userId, userId));
    },
  },
  {
    name: "a Slack bot taken off the agent's allowed list",
    async ask(sessionId) {
      const { agentId } = await agentOfSession(sessionId);
      const botUserId = `U${randomUUID()}`;
      await db
        .update(agents)
        .set({
          slackAllowedBotUserIds: sql`array_append(${agents.slackAllowedBotUserIds}, ${botUserId})`,
        })
        .where(eq(agents.id, agentId));
      await askedBy(sessionId, {
        requesterKind: "slack_bot",
        requesterId: botUserId,
      });
      return () =>
        db
          .update(agents)
          .set({
            slackAllowedBotUserIds: sql`array_remove(${agents.slackAllowedBotUserIds}, ${botUserId})`,
          })
          .where(eq(agents.id, agentId));
    },
  },
  {
    name: "a routine",
    async ask(sessionId) {
      const routineId = await routineIn(sessionId);
      await askedBy(sessionId, {
        requesterKind: "routine",
        requesterId: routineId,
      });
      return () =>
        db
          .update(routines)
          .set({ state: "paused", pausedReason: "person" })
          .where(eq(routines.id, routineId));
    },
  },
  {
    name: "a paused routine, in a run a person started",
    async ask(sessionId) {
      const routineId = await routineIn(sessionId);
      await askedBy(sessionId, {
        requesterKind: "routine",
        requesterId: routineId,
      });
      await db
        .update(routines)
        .set({ state: "paused", pausedReason: "person" })
        .where(eq(routines.id, routineId));
      await db.insert(schema.routineRuns).values({
        id: randomUUID(),
        routineId,
        scheduledAt: new Date(),
        manual: true,
        state: "open",
      });
      return () =>
        db
          .update(schema.routineRuns)
          .set({ state: "ended", endedAt: new Date() })
          .where(eq(schema.routineRuns.routineId, routineId));
    },
  },
  {
    name: "a routine that runs only under a setting",
    async ask(sessionId) {
      await setGuests(sessionId, true);
      await askedBy(sessionId, routineRunBy(await routineIn(sessionId)));
      return () => setGuests(sessionId, false);
    },
  },
  {
    name: "the agent itself (a push follow-up), whose agent is archived",
    async ask(sessionId) {
      const { agentId } = await agentOfSession(sessionId);
      await askedBy(sessionId, {
        requesterKind: "agent",
        requesterId: agentId,
      });
      return () =>
        db
          .update(agents)
          .set({ status: "archived" })
          .where(eq(agents.id, agentId));
    },
  },
];

describe("whoever the cut-off turn ran for", () => {
  for (const asker of ASKERS) {
    test(`${asker.name}: run again while they could ask, not once that is gone`, async () => {
      const kept = await firstRun();
      await asker.ask(kept.sessionId);
      await cutOff(kept);
      expect(await turnsOf(kept.sessionId)).toHaveLength(2);

      const lost = await firstRun();
      const takeAway = await asker.ask(lost.sessionId);
      await takeAway();
      await cutOff(lost);
      expect(await turnsOf(lost.sessionId)).toEqual([
        { ...first, status: FAILED },
      ]);
    });
  }

  test("a session a routine opened: what goes on from its run is not handed out while the setting is off, a person's own message is", async () => {
    const run = await firstRun();
    const { sessionId } = run;
    const { workspaceId } = await agentOfSession(sessionId);
    const routineId = await routineIn(sessionId);
    await askedBy(sessionId, routineRunBy(routineId));
    await complete(run);
    const waiting = async (
      set: Partial<typeof turns.$inferInsert>,
    ): Promise<number> => {
      const sequence = (await turnsOf(sessionId)).length + 1;
      const sender = await person(db, workspaceId, "admin");
      await sendInput(
        db,
        { ...sender, ownerId: owner.ownerId },
        sessionId,
        `turn ${sequence}`,
      );
      await db
        .update(turns)
        .set({ actorId: null, requesterAuth: null, ...set })
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)),
        );
      return sequence;
    };
    const statusOf = async (sequence: number) =>
      (await turnsOf(sessionId))[sequence - 1]?.status;
    // Saved by a member since: the run it had is still what it was given.
    await db
      .update(routines)
      .set({ instructionsByKind: "member" })
      .where(eq(routines.id, routineId));

    const { requesterAuth, ...asked } = routineRunBy(routineId);
    const goesOn = {
      requesterKind: "agent",
      requesterId: randomUUID(),
      requesterAuth: {
        method: "wait",
        wait_id: randomUUID(),
        root: {
          requester_kind: asked.requesterKind,
          requester_id: asked.requesterId,
          requester_auth: requesterAuth,
          via: [],
        },
      } as never,
    };
    await setGuests(sessionId, false);
    for (const set of [{ ...asked, requesterAuth } as never, goesOn]) {
      const sequence = await waiting(set);
      const next = await gateway.nextInput(run.principal, run.scope);
      expect(next.input).toBeNull();
      expect(await statusOf(sequence)).toBe("cancelled");
    }
    const member = await person(db, workspaceId, "admin");
    const own = await waiting({
      requesterKind: "user",
      requesterId: member.actor?.userId ?? "",
    });
    // The worker that had the routine's run is first asked to go.
    const change = await gateway.nextInput(run.principal, run.scope);
    expect(change).toMatchObject({
      input: null,
      stop_background_for: "worker_change",
    });
    expect(await statusOf(own)).toBe("queued");
    expect(
      (await gateway.nextInput(run.principal, run.scope)).input?.message,
    ).toContain(`turn ${own}`);
    expect(await statusOf(own)).toBe("running");
  });

  describe("the thread's notice of the cut-off turn", () => {
    /** What the one notice owed in the session's thread says of a routine. */
    async function noticeOf(sessionId: string) {
      await db
        .update(schema.sessionLinks)
        .set({ createdAt: new Date(0) })
        .where(eq(schema.sessionLinks.sessionId, sessionId));
      const owed = await createPostgresSlackOutboxStore(db).unansweredTurns(10);
      expect(owed).toHaveLength(1);
      return owed[0];
    }

    test("names the routine and whose it is, only where whoever goes on from it has to know", async () => {
      const run = await firstRun();
      const { sessionId } = run;
      const routineId = await routineIn(sessionId);
      const { workspaceId } = await agentOfSession(sessionId);
      const [routine] = await db
        .select({ name: routines.name })
        .from(routines)
        .where(eq(routines.id, routineId));
      const name = routine?.name ?? "";
      expect(name).not.toBe("");
      await callMcpAccepted(sessionId, run.turnId);
      await cutOff(run);

      const member = await person(db, workspaceId, "admin");
      const outside = { name, by: "unconfirmed" } as const;
      const guest = { name, by: "guest" } as const;
      const goesOn = {
        requesterKind: "agent",
        requesterId: randomUUID(),
        requesterAuth: {
          method: "wait",
          wait_id: randomUUID(),
          root: {
            requester_kind: "routine",
            requester_id: routineId,
            requester_auth: routineRunBy(routineId).requesterAuth,
            via: [],
          },
        },
      };
      for (const [asked, told] of [
        [routineRunBy(routineId), guest],
        [goesOn, guest],
        [routineRunBy(routineId, "external"), outside],
        [
          { ...routineRunBy(routineId), requesterAuth: { method: "routine" } },
          outside,
        ],
        [routineRunBy(randomUUID()), { ...guest, name: null }],
        [routineRunBy(routineId, "member"), undefined],
        [
          {
            requesterKind: "user",
            requesterId: member.actor?.userId ?? "",
            requesterAuth: { method: "slack_link", slack_user_kind: "guest" },
          },
          undefined,
        ],
      ] as const) {
        await askedBy(sessionId, asked);
        expect((await noticeOf(sessionId))?.outsideRoutine).toEqual(told);
      }

      // Whatever became of the routine since, the run is what it was.
      await askedBy(sessionId, routineRunBy(routineId));
      await db
        .update(routines)
        .set({
          state: "deleted",
          deletedAt: new Date(),
          instructionsByKind: "member",
        })
        .where(eq(routines.id, routineId));
      expect((await noticeOf(sessionId))?.outsideRoutine).toEqual(guest);
    });

    test("says that the turn may have done something outside only where it left a trace of it", async () => {
      const run = await firstRun();
      const { sessionId } = run;
      await fixtureSessionThread(db, sessionId);
      await callMcpAccepted(sessionId, run.turnId);
      await cutOff(run);
      expect(await noticeOf(sessionId)).toMatchObject({ reachedOutside: true });
      await db
        .update(receipts)
        .set({ status: "failed" })
        .where(eq(receipts.operation, "call_mcp"));
      expect(await noticeOf(sessionId)).not.toHaveProperty("reachedOutside");
    });

    test("says nothing of it where the turn runs again by itself", async () => {
      const run = await firstRun();
      const { sessionId } = run;
      await setGuests(sessionId, true);
      await askedBy(sessionId, routineRunBy(await routineIn(sessionId)));
      await cutOff(run);
      const notice = await noticeOf(sessionId);
      expect(notice?.cutTurnRetry).toBe("again");
      expect(notice?.outsideRoutine).toBeUndefined();
    });
  });

  test("an archived agent runs nothing again, whoever asked", async () => {
    const run = await firstRun();
    const { agentId } = await agentOfSession(run.sessionId);
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, agentId));
    await cutOff(run);
    expect(await turnsOf(run.sessionId)).toHaveLength(1);
  });
});
