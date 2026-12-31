import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
} from "@werft-ai/contracts";
import type { ErrorCode } from "@werft-ai/contracts/errors";
import {
  guestUse,
  type SessionCatalog,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { fromDbNow } from "../db-clock.ts";
import {
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  createPostgresSessionUnitOfWork as createSurfaceSessionUnitOfWork,
} from "../index.ts";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import {
  recordBudgetAccountRefusal,
  recordSessionLimitRefusal,
} from "../limits/exchange-budget.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  attempts,
  deletedSources,
  editedSources,
  installationConfig,
  sessions,
  turns,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { withoutLastTurn } from "../testing/last-turn.ts";
import { launchSession } from "../testing/launches.ts";
import { idOf, person } from "../testing/people.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { attemptRequestersOf } from "./attempt-requesters.ts";
import {
  CONTINUED_TRACE_LINE,
  CUT_OFF_INPUT_LINE,
  EDITED_INPUT_LINE,
  LEFT_TRACE_LINE,
  LEFT_TRACES_LINE,
  NEW_WORKER_LINE,
  stoppedInputLines,
} from "./cut-off-input.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./cut-turn-retry-since.ts";
import { LAST_TURN_LINE } from "./last-turn-error.ts";

/**
 * The turn right after one its worker's lost lease cut off is handed the
 * cut-off turn's input first: that input came after the checkpoint the next
 * turn starts from.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000c");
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
const PREPENDED = `${CUT_OFF_INPUT_LINE}\n\nfirst input\n\nThe new request:\n\nsecond input`;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  // Every turn here began after the time the cut-turn-retry-since command writes.
  await db.insert(installationConfig).values({
    key: CUT_TURN_RETRY_SINCE_KEY,
    value: sql`to_jsonb(clock_timestamp() - interval '1 minute')`,
  });
  // So the stored setting is what is read.
  guestUse.open = true;
});

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

/** A session whose first turn ("first input") a claimed worker is running. */
async function runningTurn() {
  const worker = await claimedSession(db, gateway, OWNER, {
    capabilities: { egress_start_bind: true },
  });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return worker;
}

/** Its calls all went out with its token, so its records can be trusted. */
const heldItsToken = (worker: { scope: { attempt_id: string } }) =>
  db
    .update(workerCredentials)
    .set({ startBoundAt: new Date() })
    .where(
      and(
        eq(workerCredentials.attemptId, worker.scope.attempt_id),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );

/**
 * The worker gives its lease up and the scheduler sees it gone. The first
 * turn was asked for by a key since deleted, so it is not run again by itself
 * (cut-turn-retry.ts) and a turn after it is what goes on from it.
 */
async function cutOff(worker: {
  executionId: string;
  sessionId: string;
  scope: { attempt_id: string };
}) {
  await db
    .update(turns)
    .set({
      actorId: null,
      requesterKind: "api_key",
      requesterId: crypto.randomUUID(),
    })
    .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 1)));
  await db
    .update(attempts)
    .set({ leaseExpiresAt: fromDbNow(-1_000) })
    .where(eq(attempts.id, worker.scope.attempt_id));
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
    endReason: WORKER_LEASE_LOST_END_REASON,
  });
}

/** A new worker on the session, as the scheduler launches the next one. */
async function nextWorker(sessionId: string) {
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
  return workerOf(claimed, executionId);
}

/** The input, without the lines on the worker and the turn before. */
async function delivered(worker: Awaited<ReturnType<typeof nextWorker>>) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const message = withoutLastTurn(
    next.input.message.replace(`${NEW_WORKER_LINE}\n\n`, ""),
  );
  return { ...next.input, message };
}

const send = async (sessionId: string, message: string, principal = OWNER) => {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
};

async function recordOf(sessionId: string, sequence: number) {
  const [row] = await db
    .select({
      turn: turns.prependedTurn,
      skipped: turns.prependSkipReason,
      message: turns.message,
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  return row;
}

const publicTurn = (sessionId: string, turnId: string) =>
  createPostgresSessionReader(db).getTurn(OWNER.ownerId, sessionId, turnId);

/** Gives the cut-off first turn a direct source the next delivery reads. */
async function sourceOfFirstTurn(sessionId: string, source: object) {
  await db
    .update(turns)
    .set({ sources: { direct: [source], inherited: [] } as never })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
}

type RefusedTurn = { sessionId: string; attemptId: string; turnId: string };

describe("a turn starts with why the one before it did not finish", () => {
  const afterEnd = async (
    end: Partial<Pick<typeof turns.$inferSelect, "status" | "terminalReason">> &
      Partial<Pick<typeof turns.$inferSelect, "errorCode">>,
    before:
      | ((turn: RefusedTurn) => Promise<unknown>)
      | "purged" = async () => {},
  ) => {
    const worker = await runningTurn();
    if (before !== "purged") {
      await before({
        sessionId: worker.sessionId,
        attemptId: worker.scope.attempt_id,
        turnId: "1",
      });
    }
    await cutOff(worker);
    await send(worker.sessionId, "second input");
    const next = await nextWorker(worker.sessionId);
    // Only a turn no checkpoint covers keeps the next worker out, so the end
    // is written once that worker is in.
    await db
      .update(turns)
      .set(end)
      .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 1)));
    if (before === "purged") {
      await db.execute(
        sql`DELETE FROM events WHERE session_id = ${worker.sessionId}::uuid`,
      );
    }
    const said = async () =>
      (await gateway.nextInput(next.principal, next.scope)).input?.message;
    const message = await said();
    expect(await said()).toBe(message);
    if (!message?.startsWith(LAST_TURN_LINE)) return null;
    return JSON.parse(message.split("\n")[1] ?? "").error;
  };

  test.each<[string, ErrorCode | null, string, string]>([
    ["worker_gone", null, "turn_cut_off", "check_first"],
    ["worker_ownership_lost", null, "turn_cut_off", "check_first"],
    [
      "storage_unavailable",
      "BACKEND_UNAVAILABLE",
      "turn_not_saved",
      "check_first",
    ],
    ["emergency_stopped", "SESSION_STOPPED", "turn_stopped", "check_first"],
    ["conversation_hidden", "SESSION_STOPPED", "turn_stopped", "check_first"],
    ["api_error", "PROVIDER_BUSY", "provider_busy", "retry_later"],
    ["api_error", "PROVIDER_REFUSED", "provider_refused", "ask_person"],
    ["turn_stalled", null, "turn_stalled", "check_first"],
    ["turn_timeout", null, "turn_timed_out", "check_first"],
    // Nothing the table has a code of, and a code worded for a refused call.
    ["api_error", null, "turn_failed", "check_first"],
    ["permission_revoked", "FORBIDDEN", "turn_failed", "check_first"],
  ])("%s, %s", async (terminalReason, errorCode, code, next) => {
    const error = await afterEnd({ terminalReason, errorCode });
    expect(error).toMatchObject({ code, next });
    expect(error.message).not.toContain("{");
  });

  const agentBudget =
    (over: Partial<Parameters<typeof recordBudgetAccountRefusal>[1]> = {}) =>
    (turn: RefusedTurn) =>
      recordBudgetAccountRefusal(db, { ...turn, owner: "agent", ...over });
  /** Something the turn's engine said, which refuses nothing. */
  const said = ({ sessionId }: RefusedTurn) =>
    db.execute(sql`
      INSERT INTO events (session_id, turn_id, type, payload)
      SELECT session_id, id, 'text', '{"text": "On it."}' FROM turns
      WHERE session_id = ${sessionId}::uuid AND sequence = 1`);
  const short = { reserveCostUsd: 1, budgetLeftUsd: 0.5 };
  test.each<[string, ((turn: RefusedTurn) => Promise<unknown>) | "purged"]>([
    ["budget_exceeded", agentBudget()],
    ["budget_zero", agentBudget({ budgetZero: true })],
    ["budget_too_small", agentBudget(short)],
    ["budget_held", agentBudget({ ...short, budgetHeld: true })],
    [
      "session_limit",
      (turn) => recordSessionLimitRefusal(db, { ...turn, limit: "spend" }),
    ],
    [
      "model_price_unknown",
      (turn) =>
        recordSessionLimitRefusal(db, {
          ...turn,
          limit: "unknown_price_tokens",
        }),
    ],
    // The session's own total ended it, and no call was refused.
    ["session_limit", (turn) => said(turn)],
    ["turn_out_of_budget", "purged"],
    // The refusal went into the archive, with some of its events left.
    [
      "turn_out_of_budget",
      async (turn) => {
        await said(turn);
        await db.insert(schema.sessionEventArchives).values({
          sessionId: turn.sessionId,
          fromId: 0,
          throughId: 0,
          objectKey: "chunk",
          versionId: "1",
          sha256: "0",
          eventCount: 1,
          bytes: 1,
          lastCreatedAt: sql`now()`,
          lastOccurredAt: sql`now()`,
        });
      },
    ],
  ])("a budget that ended it is named: %s", async (code, refused) => {
    const error = await afterEnd(
      { terminalReason: "budget_exceeded", errorCode: "BUDGET_EXCEEDED" },
      refused,
    );
    expect(error.code).toBe(code);
    expect(error.message).not.toContain("{");
  });

  test("one whose end is not known says so", async () => {
    expect(await afterEnd({ status: "outcome_unknown" })).toMatchObject({
      code: "recovery_required",
      reason: "unknown",
    });
  });

  test.each(["completed", "interrupted", "cancelled"])(
    "not one that ended %s",
    async (status) => {
      expect(await afterEnd({ status, terminalReason: null })).toBeNull();
    },
  );
});

describe("the turn right after a cut-off turn", () => {
  test("a message sent after the cut gets the cut-off input first, recorded on the turn", async () => {
    const worker = await runningTurn();
    await cutOff(worker);
    await send(worker.sessionId, "second input");

    const input = await delivered(await nextWorker(worker.sessionId));
    expect(input.turn_id).toBe("2");
    expect(input.message).toBe(PREPENDED);
    // The turn as sent stays as typed; only the record names the cut turn.
    expect(await recordOf(worker.sessionId, 2)).toEqual({
      turn: 1,
      skipped: null,
      message: "second input",
    });
    expect(await publicTurn(worker.sessionId, "2")).toMatchObject({
      message: "second input",
      prepended_turn_id: "1",
    });
    expect(await publicTurn(worker.sessionId, "1")).toMatchObject({
      prepended_turn_id: null,
    });
  });

  test("a message that waited behind the turn gets it too", async () => {
    const worker = await runningTurn();
    await send(worker.sessionId, "second input");
    await cutOff(worker);

    const input = await delivered(await nextWorker(worker.sessionId));
    expect(input.turn_id).toBe("2");
    expect(input.message).toBe(PREPENDED);
  });

  test("a redelivery gives the same input, the cut-off one once", async () => {
    const worker = await runningTurn();
    await cutOff(worker);
    await send(worker.sessionId, "second input");
    const next = await nextWorker(worker.sessionId);

    const { queued_at: queuedAt, ...first } = await delivered(next);
    const again = await delivered(next);
    // Only the first hand-out says when the turn was queued.
    expect(queuedAt).toBeDefined();
    expect(again).toEqual(first);
    expect(again.message.split(CUT_OFF_INPUT_LINE)).toHaveLength(2);
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: null,
    });
  });

  test("a turn after the next one gets nothing put first", async () => {
    const worker = await runningTurn();
    await send(worker.sessionId, "second input");
    await send(worker.sessionId, "third input");
    await cutOff(worker);
    const next = await nextWorker(worker.sessionId);
    expect((await delivered(next)).message).toBe(PREPENDED);
    await gateway.finalize(next.principal, {
      ...next.scope,
      turn_id: "2",
      finalize_key: `${next.scope.attempt_id}:2`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });

    const third = await delivered(next);
    expect(third.turn_id).toBe("3");
    expect(third.message).toBe("third input");
    expect(await recordOf(worker.sessionId, 3)).toMatchObject({
      turn: null,
      skipped: null,
    });
  });

  test("the continuation ([Continue]) runs the cut-off input alone", async () => {
    const worker = await runningTurn();
    await cutOff(worker);
    await heldItsToken(worker);
    expect(await publicTurn(worker.sessionId, "1")).not.toHaveProperty(
      "may_have_reached_outside",
    );
    const continued = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: { ...OWNER, requestId: crypto.randomUUID() },
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "continue:1",
      message: "",
      continueTurn: 1,
      limits: LIMITS,
    });
    expect(continued.outcome).toBe("accepted");

    const input = await delivered(await nextWorker(worker.sessionId));
    expect(input.turn_id).toBe("2");
    expect(input.message).toBe("first input");
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "continuation",
    });
    expect(await publicTurn(worker.sessionId, "2")).toMatchObject({
      prepended_turn_id: null,
    });
  });
});

describe("a turn its worker ended for an object store it could not reach", () => {
  /** The worker closes its own turn, lets the session go, and is seen gone. */
  async function storageCut(worker: Awaited<ReturnType<typeof runningTurn>>) {
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: `${worker.scope.attempt_id}:1`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: TURN_STORAGE_UNAVAILABLE_REASON,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: "Transcript mirror lost a batch to a storage outage",
    });
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
  }

  const stateOf = async (sessionId: string) =>
    (
      await db
        .select({
          admissionState: sessions.admissionState,
          pending: sessions.checkpointPendingReason,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
    )[0];

  test("the session goes on taking input, and the next message gets the cut-off input first", async () => {
    const worker = await runningTurn();
    await storageCut(worker);

    // No recovery decision and nothing that holds input back: the turn ran
    // uncovered by a checkpoint, as any cut-off turn did.
    expect(await stateOf(worker.sessionId)).toEqual({
      admissionState: "active",
      pending: null,
    });
    await send(worker.sessionId, "second input");
    const input = await delivered(await nextWorker(worker.sessionId));
    expect(input.turn_id).toBe("2");
    expect(input.message).toBe(PREPENDED);
    expect(await publicTurn(worker.sessionId, "2")).toMatchObject({
      prepended_turn_id: "1",
    });
  });

  test("[Continue] runs its input again", async () => {
    const worker = await runningTurn();
    await storageCut(worker);
    await heldItsToken(worker);
    const continued = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: { ...OWNER, requestId: crypto.randomUUID() },
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "continue:1",
      message: "",
      continueTurn: 1,
      limits: LIMITS,
    });
    expect(continued.outcome).toBe("accepted");

    const input = await delivered(await nextWorker(worker.sessionId));
    expect(input.message).toBe("first input");
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "continuation",
    });
  });

  /** The turn let a call out to an allowed address before the store went away. */
  const leftTrace = (sessionId: string) =>
    db
      .update(turns)
      .set({ forwardAllowedAt: new Date() })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));

  test("with a trace of reaching outside and nothing saved, a reply is told of the request before it, which is not run again, and the skip says why", async () => {
    const worker = await runningTurn();
    await leftTrace(worker.sessionId);
    await storageCut(worker);
    expect(await publicTurn(worker.sessionId, "1")).toMatchObject({
      may_have_reached_outside: true,
    });

    await send(worker.sessionId, "second input");
    const next = await nextWorker(worker.sessionId);
    const input = await delivered(next);
    expect(input.turn_id).toBe("2");
    const told = `${LEFT_TRACE_LINE}\n\nfirst input\n\nThe new request:\n\nsecond input`;
    expect(input.message).toBe(told);
    expect((await delivered(next)).message).toBe(told);
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "left_trace",
    });
    expect(await publicTurn(worker.sessionId, "2")).toMatchObject({
      prepended_turn_id: null,
    });
  });

  const goOnWith = async (sessionId: string, turn: number) => {
    const continued = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: { ...OWNER, requestId: crypto.randomUUID() },
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: `continue:${turn}`,
      message: "",
      continueTurn: turn,
      limits: LIMITS,
    });
    expect(continued.outcome).toBe("accepted");
  };

  test("with a trace of reaching outside and nothing saved, [Continue] runs its input again, told to look first on every delivery", async () => {
    const worker = await runningTurn();
    await leftTrace(worker.sessionId);
    await storageCut(worker);
    await goOnWith(worker.sessionId, 1);

    const next = await nextWorker(worker.sessionId);
    const told = `${CONTINUED_TRACE_LINE}\n\nfirst input`;
    expect((await delivered(next)).message).toBe(told);
    expect((await delivered(next)).message).toBe(told);
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "continuation",
    });
  });

  test("a [Continue] cut off with no trace of its own still says what the run before it may have done", async () => {
    const worker = await runningTurn();
    await leftTrace(worker.sessionId);
    await storageCut(worker);
    await goOnWith(worker.sessionId, 1);
    const second = await nextWorker(worker.sessionId);
    await delivered(second);
    await gateway.finalize(second.principal, {
      ...second.scope,
      turn_id: "2",
      finalize_key: `${second.scope.attempt_id}:2`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: TURN_STORAGE_UNAVAILABLE_REASON,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    await gateway.release(second.principal, {
      ...second.scope,
      reason: "Transcript mirror lost a batch to a storage outage",
    });
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: second.executionId,
      now: new Date(),
    });
    expect(await publicTurn(worker.sessionId, "2")).toMatchObject({
      may_have_reached_outside: true,
    });
    await goOnWith(worker.sessionId, 2);
    const { message } = await delivered(await nextWorker(worker.sessionId));
    expect(message).toBe(`${CONTINUED_TRACE_LINE}\n\nfirst input`);
  });
});

/** Puts the session in a workspace of its own, which delete marks name. */
async function inWorkspace(sessionId: string) {
  const workspaceId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  return workspaceId;
}

const PLACE = { team_id: "T1", channel_id: "C1", ts: "1700000000.000100" };
const markDeleted = (workspaceId: string) =>
  db.insert(deletedSources).values({
    workspaceId,
    teamId: PLACE.team_id,
    channelId: PLACE.channel_id,
    ts: PLACE.ts,
    deletedAt: new Date(),
    reason: "slack_deleted" as never,
  });

describe("the place in line of a [Continue]", () => {
  test("a continue of a cut-off turn is whoever pressed it", async () => {
    const worker = await runningTurn();
    await cutOff(worker);
    // The cut-off turn stood in another owner's line.
    await db
      .update(turns)
      .set({
        queueOwner: `user:${crypto.randomUUID()}`,
        queueSource: "routine:r-1",
      } as Partial<typeof turns.$inferInsert>)
      .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 1)));
    const continued = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: { ...OWNER, requestId: crypto.randomUUID() },
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "continue:1",
      message: "",
      continueTurn: 1,
      limits: LIMITS,
    });
    expect(continued.outcome).toBe("accepted");
    const [session] = await db
      .select({ agentId: agentReleases.agentId })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .where(eq(sessions.id, worker.sessionId));
    const [turn] = await db
      .select({ owner: turns.queueOwner, source: turns.queueSource })
      .from(turns)
      .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 2)));
    // A call with no login is the session's agent's.
    expect(turn).toEqual({
      owner: `agent:${session?.agentId}`,
      source: "chat",
    } as never);
  });
});

describe("a cut-off input that cannot be given again", () => {
  test("deleted after the first delivery: a redelivery leaves it out, the record stays", async () => {
    const worker = await runningTurn();
    await send(worker.sessionId, "second input");
    const workspaceId = await inWorkspace(worker.sessionId);
    await sourceOfFirstTurn(worker.sessionId, PLACE);
    await cutOff(worker);
    const next = await nextWorker(worker.sessionId);
    expect((await delivered(next)).message).toBe(
      `${CUT_OFF_INPUT_LINE}\n\nfirst input\n\nThe new request:\n\nsecond input`,
    );

    await markDeleted(workspaceId);
    expect((await delivered(next)).message).toBe("second input");
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: null,
    });
  });

  test("deleted in Slack or by an owner: left out, recorded, and a redelivery leaves it out too", async () => {
    const worker = await runningTurn();
    await send(worker.sessionId, "second input");
    const workspaceId = await inWorkspace(worker.sessionId);
    await sourceOfFirstTurn(worker.sessionId, PLACE);
    await markDeleted(workspaceId);
    await cutOff(worker);
    const next = await nextWorker(worker.sessionId);

    expect((await delivered(next)).message).toBe("second input");
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "deleted_source",
    });
    // Even once the mark is gone, the redelivery decides as the first did.
    await db.delete(deletedSources);
    expect((await delivered(next)).message).toBe("second input");
  });

  test("a web input no longer readable where it is kept: left out and recorded", async () => {
    const worker = await runningTurn();
    await send(worker.sessionId, "second input");
    await sourceOfFirstTurn(worker.sessionId, {
      input_id: crypto.randomUUID(),
    });
    await cutOff(worker);
    const next = await nextWorker(worker.sessionId);

    expect((await delivered(next)).message).toBe("second input");
    expect(await recordOf(worker.sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "unreadable_web_input",
    });
    expect((await delivered(next)).message).toBe("second input");
  });
});

describe("a cut-off routine's run", () => {
  /** Puts the session in its agent's workspace, with the guest setting so. */
  async function setGuests(sessionId: string, enabled: boolean) {
    const [agent] = await db
      .select({ workspaceId: agents.workspaceId })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(sessions.id, sessionId));
    if (!agent) throw new Error("the session names no agent");
    const { workspaceId } = agent;
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, sessionId));
    await db
      .update(workspaces)
      .set({
        settings: sql`jsonb_set(settings, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean))`,
      })
      .where(eq(workspaces.id, workspaceId));
    return workspaceId;
  }

  const routineRunBy = (kind: string) => ({
    actorId: null,
    requesterKind: "routine",
    requesterId: crypto.randomUUID(),
    requesterAuth: { method: "routine", slack_user_kind: kind } as never,
  });

  /** A member's message in the session, waiting for its next worker. */
  async function memberSends(sessionId: string, message: string) {
    const workspaceId = await workspaceOf(sessionId);
    const member = {
      ...(await person(db, workspaceId, "owner")),
      ownerId: OWNER.ownerId,
    };
    await send(sessionId, message, member);
  }

  async function workspaceOf(sessionId: string): Promise<string> {
    const [row] = await db
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!row?.workspaceId) throw new Error("the session is in no workspace");
    return row.workspaceId;
  }

  const setTurn = (
    sessionId: string,
    sequence: number,
    set: Partial<typeof turns.$inferInsert>,
  ) =>
    db
      .update(turns)
      .set(set)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));

  /** A session whose first turn, such a routine's run, was cut off. */
  async function runCutOff(kind: string, enabled: boolean) {
    const worker = await runningTurn();
    await setGuests(worker.sessionId, enabled);
    await cutOff(worker);
    await setTurn(worker.sessionId, 1, routineRunBy(kind));
    return worker.sessionId;
  }

  test("is put first while the setting lets it run, and left out while not", async () => {
    for (const kind of ["guest", "external", "unknown"]) {
      const open = await runCutOff(kind, true);
      await memberSends(open, "second input");
      expect((await delivered(await nextWorker(open))).message).toBe(PREPENDED);

      const closed = await runCutOff(kind, false);
      await memberSends(closed, "second input");
      const next = await nextWorker(closed);
      const given = await delivered(next);
      expect(given.message).toBe("second input");
      expect(await recordOf(closed, 2)).toMatchObject({
        turn: null,
        skipped: null,
      });
      // The turn left out stays in the history as it was.
      expect(await recordOf(closed, 1)).toMatchObject({
        message: "first input",
      });
      // So the turn it would have come with counts as the member's alone.
      expect(
        await attemptRequestersOf(db, {
          sessionId: closed,
          attemptId: next.scope.attempt_id,
        }),
      ).toMatchObject({
        requesterSlackKind: null,
        attemptRequesters: "inside",
      });
      // Read as the turn starts: turned on later, it adds and runs nothing.
      await setGuests(closed, true);
      expect((await delivered(next)).message).toBe("second input");
      const all = await db
        .select({ sequence: turns.sequence })
        .from(turns)
        .where(eq(turns.sessionId, closed));
      expect(all).toHaveLength(2);
    }
  });

  test("one the setting does not hold is put first whatever it is", async () => {
    const sessionId = await runCutOff("member", false);
    await memberSends(sessionId, "second input");
    expect((await delivered(await nextWorker(sessionId))).message).toBe(
      PREPENDED,
    );
  });

  test("the setting is read when the next turn starts, not when it was sent", async () => {
    const sessionId = await runCutOff("guest", true);
    await memberSends(sessionId, "second input");
    await setGuests(sessionId, false);
    expect((await delivered(await nextWorker(sessionId))).message).toBe(
      "second input",
    );
  });

  /** A person's cut-off turn, the run cut off after it, and a reply. */
  async function runCutOffBehind(run: Partial<typeof turns.$inferInsert> = {}) {
    const worker = await runningTurn();
    const { sessionId } = worker;
    await setGuests(sessionId, false);
    await cutOff(worker);
    await memberSends(sessionId, "the run's input");
    const after = await nextWorker(sessionId);
    expect((await delivered(after)).message).toContain("first input");
    await setTurn(sessionId, 2, routineRunBy("guest"));
    await cutOff({ ...after, sessionId });
    if (Object.keys(run).length > 0) await setTurn(sessionId, 2, run);
    await memberSends(sessionId, "second input");
    return sessionId;
  }

  test("what was cut off before it still goes first, alone", async () => {
    const sessionId = await runCutOffBehind();
    const next = await nextWorker(sessionId);
    for (const _delivery of ["first", "again"]) {
      expect((await delivered(next)).message).toBe(PREPENDED);
    }
    expect(await recordOf(sessionId, 3)).toMatchObject({
      turn: 1,
      skipped: null,
    });
  });

  test("what was cut off before it is not run again where it reached outside or was stopped", async () => {
    const stopped = await runCutOffBehind({
      terminalReason: TURN_EMERGENCY_STOPPED_REASON,
    });
    expect((await delivered(await nextWorker(stopped))).message).toBe(
      `${stoppedInputLines("emergency")[0]}\n\nfirst input\n\nThe new request:\n\nsecond input`,
    );

    const reached = await runCutOffBehind({ forwardAllowedAt: new Date() });
    expect((await delivered(await nextWorker(reached))).message).toBe(
      `${LEFT_TRACES_LINE}\n\nfirst input\n\n---\n\nthe run's input\n\nThe new request:\n\nsecond input`,
    );
    expect(await recordOf(reached, 3)).toMatchObject({
      turn: 2,
      skipped: "left_trace",
    });
  });
});

describe("a cut-off input whose message was edited", () => {
  const LEFT_OUT = `${EDITED_INPUT_LINE}\n\nThe new request:\n\nsecond input`;
  const markEdited = (workspaceId: string, markedAt?: Date) =>
    db.insert(editedSources).values({
      workspaceId,
      teamId: PLACE.team_id,
      channelId: PLACE.channel_id,
      ts: PLACE.ts,
      editedAt: new Date(),
      ...(markedAt === undefined ? {} : { markedAt }),
    });

  let asker: typeof OWNER;

  /**
   * A session in its agent's workspace, which `asker` may send to, whose
   * cut-off first turn came from PLACE.
   */
  async function cutOffFromPlace() {
    const worker = await runningTurn();
    const { sessionId } = worker;
    const [agent] = await db
      .select({ workspaceId: agents.workspaceId })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(sessions.id, sessionId));
    if (!agent) throw new Error("the session names no agent");
    const { workspaceId } = agent;
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, sessionId));
    asker = {
      ...(await person(db, workspaceId, "owner")),
      ownerId: OWNER.ownerId,
    };
    await sourceOfFirstTurn(sessionId, PLACE);
    await cutOff(worker);
    return { sessionId, workspaceId };
  }

  const continueOf = async (
    sessionId: string,
    continueTurn: number,
    channel?: "web" | "slack",
  ) => {
    const { outcome } = await createSurfaceSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: { ...asker, requestId: crypto.randomUUID() },
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: `continue:${continueTurn}`,
      message: "",
      continueTurn,
      limits: LIMITS,
      ...(channel === undefined ? {} : { channel }),
    });
    return outcome;
  };

  test("the next turn is told it was left out, with neither text, on every delivery", async () => {
    const { sessionId, workspaceId } = await cutOffFromPlace();
    await markEdited(workspaceId);
    await send(sessionId, "second input", asker);
    const next = await nextWorker(sessionId);

    expect((await delivered(next)).message).toBe(LEFT_OUT);
    expect(await recordOf(sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: "edited_source",
    });
    expect((await delivered(next)).message).toBe(LEFT_OUT);
  });

  test("edited after the first delivery: a redelivery leaves it out, the record stays", async () => {
    const { sessionId, workspaceId } = await cutOffFromPlace();
    await send(sessionId, "second input", asker);
    const next = await nextWorker(sessionId);
    expect((await delivered(next)).message).toBe(PREPENDED);

    await markEdited(workspaceId);
    expect((await delivered(next)).message).toBe(LEFT_OUT);
    expect(await recordOf(sessionId, 2)).toMatchObject({
      turn: 1,
      skipped: null,
    });
  });

  test("edited before the turn took it: that text goes on", async () => {
    const { sessionId, workspaceId } = await cutOffFromPlace();
    await markEdited(workspaceId, new Date(Date.now() - 3_600_000));
    expect(await continueOf(sessionId, 1)).toBe("accepted");
  });

  test("a message two turns took is judged from the first of them", async () => {
    const { sessionId, workspaceId } = await cutOffFromPlace();
    const hours = (ago: number) => new Date(Date.now() - ago * 3_600_000);
    await db
      .update(turns)
      .set({ createdAt: hours(2) })
      .where(eq(turns.sessionId, sessionId));
    await send(sessionId, "second input", asker);
    await db
      .update(turns)
      .set({
        status: "failed",
        terminalReason: "worker_ownership_lost",
        sources: { direct: [PLACE], inherited: [] } as never,
        endedAt: new Date(),
      })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    await markEdited(workspaceId, hours(1));
    expect(await continueOf(sessionId, 2)).toBe("source_edited");
    await sourceOfFirstTurn(sessionId, { ...PLACE, ts: "1700000000.999999" });
    expect(await continueOf(sessionId, 2)).toBe("accepted");
  });

  test("[Continue] is refused, and with no edit it is not", async () => {
    const { sessionId, workspaceId } = await cutOffFromPlace();
    await markEdited(workspaceId);
    expect(await continueOf(sessionId, 1)).toBe("source_edited");
    await db.delete(editedSources);
    expect(await continueOf(sessionId, 1)).toBe("accepted");
  });

  for (const ranAgainBy of ["continuation", "retry"] as const) {
    test(`a ${ranAgainBy} cut off in its turn is judged by the message it ran again`, async () => {
      const { sessionId, workspaceId } = await cutOffFromPlace();
      expect(await continueOf(sessionId, 1)).toBe("accepted");
      await db
        .update(turns)
        .set({
          status: "failed",
          terminalReason: "worker_ownership_lost",
          prependSkipReason: ranAgainBy,
          endedAt: new Date(),
        })
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
      await markEdited(workspaceId);
      expect(await continueOf(sessionId, 2)).toBe("source_edited");
      await db.delete(editedSources);
      expect(await continueOf(sessionId, 2)).toBe("accepted");
    });
  }

  describe("what a turn is read with is what a press on the web comes to", () => {
    type Cut = Awaited<ReturnType<typeof cutOffFromPlace>>;
    const first = (
      { sessionId }: Cut,
      set: Partial<typeof turns.$inferInsert>,
    ) =>
      db
        .update(turns)
        .set(set)
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    const ofRoutine = (cut: Cut, kind: "member" | "guest" | "unknown") =>
      first(cut, {
        actorId: null,
        requesterKind: "routine",
        requesterId: crypto.randomUUID(),
        requesterAuth: { method: "routine", slack_user_kind: kind } as never,
      });
    const session = (
      { sessionId }: Cut,
      set: Partial<typeof sessions.$inferInsert>,
    ) => db.update(sessions).set(set).where(eq(sessions.id, sessionId));
    const agent = (
      { workspaceId }: Cut,
      set: Partial<typeof agents.$inferInsert>,
    ) => db.update(agents).set(set).where(eq(agents.workspaceId, workspaceId));
    const byPerson = (cut: Cut) =>
      first(cut, { actorId: idOf(asker), requesterKind: "user" });

    const CASES: [
      name: string,
      arrange: (cut: Cut) => Promise<unknown>,
      refused: string | null,
      onWeb: string,
      inSlack: string,
    ][] = [
      ["a person's", byPerson, null, "accepted", "accepted"],
      [
        "a member's routine's",
        (cut) => ofRoutine(cut, "member"),
        null,
        "accepted",
        "accepted",
      ],
      [
        "a routine's whose writer is a guest",
        (cut) => ofRoutine(cut, "guest"),
        "writer_unnamed",
        "writer_unnamed",
        "accepted",
      ],
      [
        "a routine's whose writer is not known",
        (cut) => ofRoutine(cut, "unknown"),
        "writer_unnamed",
        "writer_unnamed",
        "accepted",
      ],
      [
        "one that names no one",
        async () => {},
        "writer_unnamed",
        "writer_unnamed",
        "accepted",
      ],
      [
        "one whose message was edited",
        async (cut) => {
          await byPerson(cut);
          await markEdited(cut.workspaceId);
        },
        "source_edited",
        "source_edited",
        "source_edited",
      ],
      [
        "one that carries a message deleted since",
        async (cut) => {
          await byPerson(cut);
          await first(cut, {
            sources: { direct: [], inherited: [PLACE] } as never,
          });
          await markDeleted(cut.workspaceId);
        },
        "source_deleted",
        "source_deleted",
        "source_deleted",
      ],
      [
        "of a session started over",
        async (cut) => {
          await byPerson(cut);
          await session(cut, { contextRestartRequestedAt: new Date() });
        },
        "context_restarted",
        "superseded",
        "superseded",
      ],
      [
        "of an agent with a budget of 0",
        async (cut) => {
          await byPerson(cut);
          const [row] = await db
            .select({ id: agents.id })
            .from(agents)
            .where(eq(agents.workspaceId, cut.workspaceId));
          if (!row) throw new Error("no agent");
          await saveBudgetLimit(
            db,
            cut.workspaceId,
            { kind: "agent", agentId: row.id },
            { costUsd: 0 },
          );
        },
        "agent_budget_zero",
        "agent_budget_zero",
        "agent_budget_zero",
      ],
      [
        "of a deleted agent",
        async (cut) => {
          await byPerson(cut);
          await agent(cut, { status: "archived" });
        },
        "agent_deleted",
        "agent_deleted",
        "agent_deleted",
      ],
      [
        "of an agent under an emergency stop",
        async (cut) => {
          await byPerson(cut);
          await agent(cut, {
            status: "paused",
            emergencyStoppedAt: new Date(),
            emergencyStoppedBy: idOf(asker),
            emergencyStopReason: "stop",
          });
        },
        "emergency_stopped",
        "emergency_stopped",
        "emergency_stopped",
      ],
      [
        "of a session whose requester was deactivated",
        async (cut) => {
          await byPerson(cut);
          await session(cut, { takeoverRequiredAt: new Date() });
        },
        "requester_inactive",
        "awaiting_takeover",
        "awaiting_takeover",
      ],
      [
        "of a session that cannot be saved",
        async (cut) => {
          await byPerson(cut);
          await session(cut, { checkpointPendingReason: "of a newer release" });
        },
        "checkpoint_unavailable",
        "checkpoint_unavailable",
        "checkpoint_unavailable",
      ],
      [
        "of a session that does another agent's work",
        async (cut) => {
          await byPerson(cut);
          await session(cut, { handedByAgentId: crypto.randomUUID() });
        },
        "handed_work",
        "handed_work",
        "handed_work",
      ],
    ];
    test.each(CASES)("%s", async (_name, arrange, refused, onWeb, inSlack) => {
      const cut = await cutOffFromPlace();
      await arrange(cut);
      expect((await publicTurn(cut.sessionId, "1"))?.continue_refused).toBe(
        refused as never,
      );
      expect(await continueOf(cut.sessionId, 1, "web")).toBe(onWeb as never);
      // Taken once already, the same press answers again.
      expect(await continueOf(cut.sessionId, 1, "slack")).toBe(
        (onWeb === "accepted" ? "replayed" : inSlack) as never,
      );
    });

    test("one a later turn goes on from, or whose own message was deleted, is read with nothing to press", async () => {
      const behind = await cutOffFromPlace();
      await byPerson(behind);
      await send(behind.sessionId, "second input", asker);
      const deleted = await cutOffFromPlace();
      await byPerson(deleted);
      await markDeleted(deleted.workspaceId);
      for (const { sessionId } of [behind, deleted]) {
        const read = await publicTurn(sessionId, "1");
        expect(read && "continue_refused" in read).toBe(false);
      }
    });

    test("the turn that goes on from a routine's is the presser's", async () => {
      const cut = await cutOffFromPlace();
      await ofRoutine(cut, "member");
      expect(await continueOf(cut.sessionId, 1, "web")).toBe("accepted");
      expect(await publicTurn(cut.sessionId, "2")).toMatchObject({
        message: "first input",
        created_by: { user_id: idOf(asker) },
        requester: { kind: "user", id: idOf(asker) },
      });
    });
  });
});
