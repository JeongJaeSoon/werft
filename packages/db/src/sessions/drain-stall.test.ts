import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { TURN_DRAIN_HELD } from "@werft-ai/contracts";
import { egressClientAddressOf, type SessionCatalog } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, max, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  events,
  queueMessages,
  receipts,
  sessions,
  turns,
} from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./cut-turn-retry-since.ts";
import { createPostgresEgressForwardBinding } from "./egress-token-address.ts";
import { lastCutOffTurn, turnsForStatus } from "./session-lookups.ts";

/**
 * A turn that drains keep cutting before any tool finishes is carried on
 * three times and then waits for a person.
 */

const OWNER = testCaller("00000000-0000-4000-8000-0000000000d7");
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
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

/** A control host of its own: nothing it counts is carried in memory. */
const host = () =>
  testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
  });

type Worker = Awaited<ReturnType<typeof claimedSession>>;

/** The session's first worker, its first turn running. */
async function start() {
  const gateway = host();
  const worker = await claimedSession(db, gateway, OWNER);
  return run(worker, gateway);
}

async function run(worker: Worker, gateway = host()) {
  const next = await gateway.nextInput(worker.principal, {
    ...worker.scope,
    turn_id: null,
  });
  if (!next.input) throw new Error("no input delivered");
  return { ...worker, turn: next.input.turn_id };
}

type Running = Awaited<ReturnType<typeof run>>;

/** A tool result of the running turn; `notRun` is one the cut refused. */
async function toolResult(
  worker: Running,
  result: { isError?: boolean; notRun?: true } = {},
) {
  // As an appended engine event is stored: the neutral fields beside the
  // engine's own payload.
  await db.insert(events).values({
    sessionId: worker.sessionId,
    turnId: (await turnRow(worker)).id,
    type: "tool_result",
    payload: { type: "user" },
    neutral: {
      tool_result: {
        tool_call_id: crypto.randomUUID(),
        is_error: result.isError ?? false,
        text: "output",
        ...(result.notRun ? { not_run: true } : {}),
      },
    },
    occurredAt: new Date(),
  });
}

async function turnRow(worker: Running) {
  const [row] = await db
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, worker.sessionId),
        eq(turns.sequence, Number(worker.turn)),
      ),
    );
  if (!row) throw new Error("no such turn");
  return row;
}

/** The running turn's worker is told to stop and saves the cut turn. */
async function drain(worker: Running) {
  await host().finalize(worker.principal, {
    ...worker.scope,
    turn_id: worker.turn,
    finalize_key: `${worker.scope.attempt_id}:${worker.turn}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: "worker_drained",
      result: null,
      usage: null,
    },
    checkpoint: {
      revision: await checkpointRevision(worker),
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "d".repeat(64),
    },
  });
}

/** The next free revision, retired checkpoints counted. */
async function checkpointRevision(worker: Running) {
  const [row] = await db
    .select({ revision: max(schema.checkpoints.revision) })
    .from(schema.checkpoints)
    .where(eq(schema.checkpoints.sessionId, worker.sessionId));
  return (row?.revision ?? -1) + 1;
}

/** The running turn ends well. */
async function complete(worker: Running) {
  await host().finalize(worker.principal, {
    ...worker.scope,
    turn_id: worker.turn,
    finalize_key: `${worker.scope.attempt_id}:${worker.turn}`,
    final_source_sequence: 0,
    terminal: {
      status: "completed",
      reason: null,
      result: "done",
      usage: null,
    },
    checkpoint: {
      revision: await checkpointRevision(worker),
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "e".repeat(64),
    },
  });
}

async function say(sessionId: string) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    sessionId,
    message: "go on",
  });
  expect(appended.outcome).toBe("accepted");
}

/** `replace`, with the egress bind a retry of a cut turn asks for. */
async function replaceBound(worker: Running) {
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  const next = await launchSession(db, { sessionId: worker.sessionId });
  const gateway = host();
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: next.executionId,
      execution_generation: next.generation,
      credential: { kind: "launch_nonce", nonce: next.nonce },
      capabilities: { egress_start_bind: true },
    },
  );
  const taken = {
    ...workerOf(claimed, next.executionId),
    sessionId: worker.sessionId,
  };
  const [credential] = await db
    .select({ tokenHash: schema.workerCredentials.tokenHash })
    .from(schema.workerCredentials)
    .where(
      and(
        eq(schema.workerCredentials.attemptId, taken.scope.attempt_id),
        eq(schema.workerCredentials.purpose, "egress_report"),
      ),
    );
  const address = egressClientAddressOf("10.0.3.2");
  if (!credential || !address) throw new Error("no egress bind");
  await createPostgresEgressForwardBinding(db).start({
    tokenHash: credential.tokenHash,
    client: address,
  });
  return run(taken, gateway);
}

/** The old worker goes and another one takes the session's next turn. */
async function replace(worker: Running) {
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  const next = await launchSession(db, { sessionId: worker.sessionId });
  const gateway = host();
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: next.executionId,
      execution_generation: next.generation,
      credential: { kind: "launch_nonce", nonce: next.nonce },
    },
  );
  return run(
    {
      ...workerOf(claimed, next.executionId),
      sessionId: worker.sessionId,
    },
    gateway,
  );
}

/** Drains the turn and `times` continuations of it, no tool finishing. */
async function drainedTimes(worker: Running, times: number) {
  let current = worker;
  for (let n = 0; n < times; n += 1) {
    await drain(current);
    current = await replace(current);
  }
  return current;
}

const turnsOf = (sessionId: string) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

async function held(sessionId: string) {
  const rows = await db
    .select({ sequence: turns.sequence })
    .from(events)
    .innerJoin(turns, eq(turns.id, events.turnId))
    .where(
      and(
        eq(events.sessionId, sessionId),
        sql`${events.payload}->>'subtype' = ${TURN_DRAIN_HELD}`,
      ),
    );
  return rows.map((row) => row.sequence);
}

describe("a turn drains cut before any tool finished", () => {
  test("held for a person, its repository commands are not judged", async () => {
    const third = await drainedTimes(await start(), 3);
    await db.insert(schema.sessionRepositoryCommands).values({
      sessionId: third.sessionId,
      repositoryId: "sample-app",
      turnId: (await turnRow(third)).id,
      attemptId: third.scope.attempt_id,
      moment: "session_start",
      configCommit: "c1",
      configHash: "a".repeat(64),
      canReport: true,
    });

    await drain(third);

    expect(await held(third.sessionId)).toEqual([4]);
    expect(await db.select().from(schema.sessionRepositoryCommands)).toEqual([
      expect.objectContaining({ outcome: null }),
    ]);
  });

  test("is carried on three times, and the fourth drain leaves the session waiting for a person", async () => {
    const third = await drainedTimes(await start(), 3);
    expect(third.turn).toBe("4");
    expect(await held(third.sessionId)).toEqual([]);

    await drain(third);

    const all = await turnsOf(third.sessionId);
    expect(all).toHaveLength(4);
    expect(all[3]).toMatchObject({
      status: "interrupted",
      terminalReason: "worker_drained",
    });
    expect(await held(third.sessionId)).toEqual([4]);
    const [session] = await db
      .select({
        admission: sessions.admissionState,
        status: sessions.status,
      })
      .from(sessions)
      .where(eq(sessions.id, third.sessionId));
    expect(session).toEqual({ admission: "active", status: "idle" });
    const [attempt] = await db
      .select({ state: attempts.state })
      .from(attempts)
      .where(eq(attempts.id, third.scope.attempt_id));
    expect(attempt?.state).toBe("draining");
    expect(
      await db
        .select()
        .from(queueMessages)
        .where(eq(queueMessages.sessionId, third.sessionId)),
    ).toEqual([]);
    const failed = await db
      .select({ status: receipts.status })
      .from(receipts)
      .where(
        and(
          sql`${receipts.targetRef}->>'session_id' = ${third.sessionId}`,
          eq(receipts.status, "failed"),
        ),
      );
    expect(failed).toEqual([]);
  });

  test("reads as cut off, in the session and in the list, only while held", async () => {
    const flags = async (sessionId: string) => {
      const reader = createPostgresSessionReader(db);
      const detail = await reader.getSession(OWNER.ownerId, sessionId);
      const listed = async (value: "true" | "false") =>
        (
          await reader.listSessions(
            OWNER.ownerId,
            { limit: 10, last_turn_cut_off: value },
            { userId: null, apiKeyId: OWNER.ownerId, agentIds: [] },
          )
        ).items.map((row) => row.id);
      const cut = await listed("true");
      const rest = await listed("false");
      expect(cut.includes(sessionId as never)).toBe(
        detail?.last_turn_cut_off ?? false,
      );
      expect(rest.includes(sessionId as never)).toBe(
        !detail?.last_turn_cut_off,
      );
      return detail?.last_turn_cut_off;
    };
    const third = await drainedTimes(await start(), 3);
    // Carried on by itself three times: nothing waits.
    expect(await flags(third.sessionId)).toBe(false);

    await drain(third);
    expect(await flags(third.sessionId)).toBe(true);
    // What its thread's status says, and what a bare mention there takes.
    expect(await turnsForStatus(db, third.sessionId)).toMatchObject({
      lastInterrupted: true,
    });
    expect(await lastCutOffTurn(db, third.sessionId)).toBeNull();

    await say(third.sessionId);
    expect(await flags(third.sessionId)).toBe(false);
    expect(await turnsForStatus(db, third.sessionId)).toMatchObject({
      lastInterrupted: false,
    });
  });

  test("a tool that finished, with an error too, starts the count over", async () => {
    const second = await drainedTimes(await start(), 2);
    await toolResult(second, { isError: true });

    const later = await drainedTimes(second, 3);

    expect(later.turn).toBe("6");
    expect(await held(later.sessionId)).toEqual([]);
  });

  test("a tool the cut refused is no progress", async () => {
    const third = await drainedTimes(await start(), 3);
    await toolResult(third, { isError: true, notRun: true });

    await drain(third);

    expect(await held(third.sessionId)).toEqual([4]);
  });

  test("the session's thread is told once, of the turn that was held", async () => {
    const told = spyOn(slackSessionThreadNotices, "enqueueDrainHeldNotice");
    try {
      const third = await drainedTimes(await start(), 3);
      expect(told).not.toHaveBeenCalled();

      await drain(third);
      await drain(third).catch(() => undefined);

      expect(told.mock.calls.map(([, input]) => input)).toEqual([
        { sessionId: third.sessionId, turnSequence: 4 },
      ]);
    } finally {
      told.mockRestore();
    }
  });

  test("a person's message goes on from there, counted from zero", async () => {
    const third = await drainedTimes(await start(), 3);
    await drain(third);
    await say(third.sessionId);

    const answered = await replace(third);
    expect(answered.turn).toBe("5");
    const later = await drainedTimes(answered, 3);

    expect(later.turn).toBe("8");
    expect(await held(later.sessionId)).toEqual([4]);
  });

  test("a person's turn between a cut and its continuation starts the count over", async () => {
    const third = await drainedTimes(await start(), 2);
    await say(third.sessionId);
    // Turn 3 is cut; its continuation queues behind the person's turn.
    await drain(third);
    const person = await replace(third);
    await toolResult(person);
    await complete(person);
    const continuation = await run(person);

    await drain(continuation);

    expect(await held(continuation.sessionId)).toEqual([]);
  });

  test("a cut turn run again after its worker vanished is counted from zero", async () => {
    await db.insert(schema.installationConfig).values({
      key: CUT_TURN_RETRY_SINCE_KEY,
      value: sql`to_jsonb(clock_timestamp() - interval '1 minute')`,
    });
    const third = await drainedTimes(await start(), 2);
    await drain(third);
    const fourth = await replaceBound(third);
    await toolResult(fourth);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: fourth.executionId,
      now: new Date(),
    });
    await db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, fourth.sessionId));
    const retried = await replaceBound(fourth);

    await drain(retried);

    expect(await held(retried.sessionId)).toEqual([]);
  });

  test("a turn start_fresh runs again is counted from zero", async () => {
    const third = await drainedTimes(await start(), 3);
    await host().finalize(third.principal, {
      ...third.scope,
      turn_id: third.turn,
      finalize_key: `${third.scope.attempt_id}:${third.turn}`,
      final_source_sequence: 0,
      terminal: {
        status: "outcome_unknown",
        reason: "engine_lost",
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    // start_fresh runs a turn again only where nothing was committed.
    await db
      .delete(schema.checkpoints)
      .where(eq(schema.checkpoints.sessionId, third.sessionId));
    await db
      .update(sessions)
      .set({ checkpointRevision: null, executionId: null, podId: null })
      .where(eq(sessions.id, third.sessionId));
    const [session] = await db
      .select({ revision: sessions.revision })
      .from(sessions)
      .where(eq(sessions.id, third.sessionId));
    const decided = await createPostgresSessionControl(db).decideRecoveryAtomic(
      {
        principal: OWNER,
        sessionId: third.sessionId,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: session?.revision ?? -1,
          reason: "go on",
        },
        now: new Date(),
      },
    );
    expect(decided.outcome).toBe("accepted");
    const again = await replace(third);
    expect(again.turn).toBe("5");

    await drain(again);

    expect(await held(again.sessionId)).toEqual([]);
  });

  test.each([
    ["ended some other way", { terminalReason: "slot_yielded" }],
    [
      "was carried on for some other reason",
      { requesterAuth: { carried_from: { turn: "1", reason: "other" } } },
    ],
  ])("a turn of the run that %s ends the run", async (_name, change) => {
    const third = await drainedTimes(await start(), 3);
    await db
      .update(turns)
      .set(change)
      .where(and(eq(turns.sessionId, third.sessionId), eq(turns.sequence, 2)));

    await drain(third);

    expect(await held(third.sessionId)).toEqual([]);
  });
});
