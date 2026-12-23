import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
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
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import { attempts, installationConfig, sessions, turns } from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { ranAfter } from "./context-gap.ts";
import { CUT_OFF_INPUT_LINE, NEW_WORKER_LINE } from "./cut-off-input.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./cut-turn-retry-since.ts";

/**
 * A turn that ended before its input reached the engine ran nothing: it is
 * recorded without a checkpoint, and no checkpoint has to cover it, so a new
 * session whose first turn ended so goes on with its next worker.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000d");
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

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

type Worker = Awaited<ReturnType<typeof claimedSession>>;

/** A new session whose first turn ("first input") a claimed worker holds. */
async function firstTurnDelivered() {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return worker;
}

const ended = (
  worker: Pick<Worker, "principal" | "scope">,
  turnId: string,
  status: "interrupted" | "failed",
  reason: string | null,
) =>
  gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status, reason, result: null, usage: null },
    checkpoint: null,
  });

/** The worker's lease runs out and the scheduler sees it gone. */
async function gone(worker: {
  executionId: string;
  scope: { attempt_id: string };
}) {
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

/** The input, without the line every new worker's first one starts with. */
async function delivered(worker: Pick<Worker, "principal" | "scope">) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const message = next.input.message.replace(`${NEW_WORKER_LINE}\n\n`, "");
  return { ...next.input, message };
}

const send = async (sessionId: string, message: string) => {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
};

async function turnRow(sessionId: string, sequence: number) {
  const [row] = await db
    .select({ status: turns.status, reason: turns.terminalReason })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  return row;
}

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select({
      admission: sessions.admissionState,
      checkpointRevision: sessions.checkpointRevision,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row;
}

async function endedBeforeInput(
  status: "interrupted" | "failed",
  reason: string,
) {
  const worker = await firstTurnDelivered();

  expect(await ended(worker, "1", status, reason)).toEqual({
    turn_id: "1",
    status,
    checkpoint_revision: null,
  });
  expect(await turnRow(worker.sessionId, 1)).toEqual({ status, reason });
  expect(await sessionRow(worker.sessionId)).toEqual({
    admission: "active",
    checkpointRevision: null,
  });
  // The turn is no turn that ran, for what start_fresh would write off too.
  expect(await ranAfter(db as never, worker.sessionId, 0)).toBe(false);

  await send(worker.sessionId, "second input");
  await gone(worker);
  expect(await sessionRow(worker.sessionId)).toEqual({
    admission: "active",
    checkpointRevision: null,
  });
  const next = await nextWorker(worker.sessionId);
  const input = await delivered(next);
  expect(input.turn_id).toBe("2");
  expect(input.message).toBe("second input");
}

describe("a new session's first turn that ended before its input reached the engine", () => {
  test("interrupted interrupted_before_input is recorded with no checkpoint, and after its worker is gone the next one takes the next input", () =>
    endedBeforeInput("interrupted", "interrupted_before_input"));

  test("failed turn_timeout_before_input is recorded with no checkpoint, and after its worker is gone the next one takes the next input", () =>
    endedBeforeInput("failed", "turn_timeout_before_input"));

  test("a first turn that ran and ended failed turn_timeout with no checkpoint still leaves its session to recovery", async () => {
    const worker = await firstTurnDelivered();
    await ended(worker, "1", "failed", "turn_timeout");
    expect(await ranAfter(db as never, worker.sessionId, 0)).toBe(true);
    await send(worker.sessionId, "second input");

    await gone(worker);

    expect(await sessionRow(worker.sessionId)).toEqual({
      admission: "recovery_required",
      checkpointRevision: null,
    });
  });

  test("an interrupt with any other reason still has to bring its checkpoint", async () => {
    const worker = await firstTurnDelivered();

    await expect(ended(worker, "1", "interrupted", null)).rejects.toMatchObject(
      {
        status: 409,
        code: "CHECKPOINT_UNAVAILABLE",
      },
    );
    expect(await turnRow(worker.sessionId, 1)).toEqual({
      status: "running",
      reason: null,
    });
  });
});

describe("a turn that wrote events is never recorded as ended before its input", () => {
  async function wroteEvent() {
    const worker = await firstTurnDelivered();
    await gateway.appendEvents(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      batch_key: "assistant",
      events: [
        {
          event: "assistant",
          data: { type: "assistant", message: { content: [] } },
          source_sequence: 1,
          occurred_at: new Date().toISOString(),
        },
      ],
    });
    return worker;
  }

  const finalizeWith = (
    worker: Pick<Worker, "principal" | "scope">,
    status: "interrupted" | "failed" | "outcome_unknown",
    reason: string,
  ) =>
    gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: `${worker.scope.attempt_id}:1`,
      final_source_sequence: 1,
      terminal: { status, reason, result: null, usage: null },
      checkpoint: null,
    });

  for (const [status, reason] of [
    ["interrupted", "interrupted_before_input"],
    ["failed", "turn_timeout_before_input"],
  ] as const) {
    test(`${status} ${reason} is refused 409 CHECKPOINT_UNAVAILABLE, the turn stays running and the session active, and outcome_unknown is then taken`, async () => {
      const worker = await wroteEvent();

      await expect(finalizeWith(worker, status, reason)).rejects.toMatchObject({
        status: 409,
        code: "CHECKPOINT_UNAVAILABLE",
      });
      expect(await turnRow(worker.sessionId, 1)).toEqual({
        status: "running",
        reason: null,
      });
      expect(await sessionRow(worker.sessionId)).toEqual({
        admission: "active",
        checkpointRevision: null,
      });

      expect(
        await finalizeWith(worker, "outcome_unknown", "turn_timeout"),
      ).toMatchObject({ turn_id: "1", status: "outcome_unknown" });
      expect(await turnRow(worker.sessionId, 1)).toEqual({
        status: "outcome_unknown",
        reason: "turn_timeout",
      });
    });
  }
});

describe("an interrupt the worker took before its input went out", () => {
  test("its own status event on the turn does not make the turn one that ran", async () => {
    const worker = await firstTurnDelivered();
    await gateway.appendEvents(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      batch_key: "control",
      events: [
        {
          event: "status",
          data: { phase: "interrupting" },
          source_sequence: 1,
          occurred_at: new Date().toISOString(),
        },
      ],
    });

    expect(
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: "1",
        finalize_key: `${worker.scope.attempt_id}:1`,
        final_source_sequence: 1,
        terminal: {
          status: "interrupted",
          reason: "interrupted_before_input",
          result: null,
          usage: null,
        },
        checkpoint: null,
      }),
    ).toMatchObject({ turn_id: "1", status: "interrupted" });
    expect(await turnRow(worker.sessionId, 1)).toEqual({
      status: "interrupted",
      reason: "interrupted_before_input",
    });
  });
});

/**
 * The first turn began after the time the cut-turn-retry-since command
 * writes, and was asked for by a key since deleted: cut off, it is not run
 * again by itself (cut-turn-retry.ts), and a turn after it goes on from it.
 */
async function notRunAgainByItself(sessionId: string) {
  await db.insert(installationConfig).values({
    key: CUT_TURN_RETRY_SINCE_KEY,
    value: sql`to_jsonb(clock_timestamp() - interval '1 minute')`,
  });
  await db
    .update(turns)
    .set({
      actorId: null,
      requesterKind: "api_key",
      requesterId: crypto.randomUUID(),
    })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
}

describe("a cut-off input handed to a turn that never reached the engine", () => {
  test("goes to the turn after it instead", async () => {
    const worker = await firstTurnDelivered();
    await notRunAgainByItself(worker.sessionId);
    await gone(worker);
    await send(worker.sessionId, "second input");
    const next = await nextWorker(worker.sessionId);
    expect((await delivered(next)).message).toBe(
      `${CUT_OFF_INPUT_LINE}\n\nfirst input\n\nThe new request:\n\nsecond input`,
    );
    await ended(next, "2", "interrupted", "interrupted_before_input");
    await send(worker.sessionId, "third input");

    const third = await delivered(next);

    expect(third.turn_id).toBe("3");
    expect(third.message).toBe(
      `${CUT_OFF_INPUT_LINE}\n\nfirst input\n\nThe new request:\n\nthird input`,
    );
  });
});
