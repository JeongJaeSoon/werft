import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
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
import { TURN_DRAIN_HELD } from "./boundary-stop.ts";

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
      revision: (await checkpointRevision(worker)) ?? 0,
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "d".repeat(64),
    },
  });
}

async function checkpointRevision(worker: Running) {
  const [row] = await db
    .select({ revision: sessions.checkpointRevision })
    .from(sessions)
    .where(eq(sessions.id, worker.sessionId));
  return row?.revision === null || row?.revision === undefined
    ? null
    : row.revision + 1;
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
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: OWNER,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      sessionId: third.sessionId,
      message: "go on",
    });
    expect(appended.outcome).toBe("accepted");

    const answered = await replace(third);
    expect(answered.turn).toBe("5");
    const later = await drainedTimes(answered, 3);

    expect(later.turn).toBe("8");
    expect(await held(later.sessionId)).toEqual([4]);
  });
});
