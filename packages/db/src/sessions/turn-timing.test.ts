import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type FinalizeRequest,
  listTurnsResponseSchema,
  turnDetailSchema,
} from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import * as schema from "../schema.ts";
import { turns, workerLaunches } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";
import { turnTimingOf } from "./turn-timing.ts";

const OWNER = testCaller("00000000-0000-4000-8000-00000000002d");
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
const CONTEXT = {
  tokens: 150_000,
  window: 200_000,
  model: "claude-sonnet-5",
  compacted_from_tokens: 180_000,
  compaction: { threshold_tokens: 167_000, max_tokens: 200_000 },
};
const PHASES = {
  run: 3_000,
  model: 1_500,
  tool: 1_000,
  approval_wait: 400,
  wrap_up: 100,
};
const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 3) + seconds * 1_000);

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

/** Turn 1 delivered to a worker launched for it, finalized with `reported`. */
async function finalizedTurn(
  reported: Partial<FinalizeRequest["terminal"]> = {},
) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: "1",
    finalize_key: `${worker.scope.attempt_id}:1`,
    final_source_sequence: 0,
    terminal: {
      status: "completed",
      reason: null,
      result: null,
      usage: null,
      ...reported,
    },
    checkpoint: null,
  });
  return worker;
}

/** Pins the clock readings the timing is made of to whole seconds. */
async function pinTimes(
  worker: { sessionId: string; executionId: string },
  times: {
    created: number;
    launched: number;
    started: number;
    ended: number | null;
  },
) {
  await db
    .update(turns)
    .set({
      createdAt: at(times.created),
      startedAt: at(times.started),
      endedAt: times.ended === null ? null : at(times.ended),
    })
    .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 1)));
  await db
    .update(workerLaunches)
    .set({ createdAt: at(times.launched) })
    .where(eq(workerLaunches.executionId, worker.executionId));
}

const reader = () => createPostgresSessionReader(db);

describe("a turn's context and timing", () => {
  test("a finalized turn reads its context and where its time went, the parts adding up to the whole", async () => {
    const worker = await finalizedTurn({ context: CONTEXT, phases_ms: PHASES });
    await pinTimes(worker, { created: 0, launched: 2, started: 5, ended: 8.5 });

    const turn = await reader().getTurn(OWNER.ownerId, worker.sessionId, "1");
    expect(turn?.context).toEqual(CONTEXT);
    expect(turn?.timing).toEqual({
      queued_ms: 2_000,
      startup_ms: 3_000,
      model_ms: 1_500,
      tool_ms: 1_000,
      approval_wait_ms: 400,
      // The worker's wrap-up and the 500 ms from delivery to the end it did
      // not account for: the finalize.
      finishing_ms: 600,
      total_ms: 8_500,
    });
    expect(() => turnDetailSchema.parse(turn)).not.toThrow();

    const page = await reader().listTurns(OWNER.ownerId, worker.sessionId, {
      limit: 10,
    });
    expect(page?.items[0]?.timing).toEqual(turn?.timing ?? null);
    expect(page?.items[0]?.context).toEqual(CONTEXT);
    expect(() => listTurnsResponseSchema.parse(page)).not.toThrow();
  });

  test("a turn from a worker that reported neither has no context, and only the control plane's parts of its time", async () => {
    const worker = await finalizedTurn();
    await pinTimes(worker, { created: 0, launched: 2, started: 5, ended: 9 });

    const turn = await reader().getTurn(OWNER.ownerId, worker.sessionId, "1");
    expect(turn?.context).toBeNull();
    expect(turn?.timing).toEqual({
      queued_ms: 2_000,
      startup_ms: 3_000,
      model_ms: null,
      tool_ms: null,
      approval_wait_ms: null,
      finishing_ms: null,
      total_ms: 9_000,
    });
  });

  test("a turn a worker already running took had no startup", async () => {
    const worker = await finalizedTurn({ phases_ms: PHASES });
    await pinTimes(worker, {
      created: 10,
      launched: 2,
      started: 11,
      ended: 15,
    });

    const turn = await reader().getTurn(OWNER.ownerId, worker.sessionId, "1");
    expect(turn?.timing).toMatchObject({
      queued_ms: 1_000,
      startup_ms: 0,
      finishing_ms: 1_100,
      total_ms: 5_000,
    });
  });

  test("a running turn has only its queue and startup; one no worker took has no timing", async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "second input",
      limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    });
    expect(appended.outcome).toBe("accepted");
    await pinTimes(worker, {
      created: 0,
      launched: 1,
      started: 4,
      ended: null,
    });

    const page = await reader().listTurns(OWNER.ownerId, worker.sessionId, {
      limit: 10,
    });
    const [running, queued] = page?.items ?? [];
    expect(running?.timing).toEqual({
      queued_ms: 1_000,
      startup_ms: 3_000,
      model_ms: null,
      tool_ms: null,
      approval_wait_ms: null,
      finishing_ms: null,
      total_ms: null,
    });
    expect(running?.context).toBeNull();
    expect(queued?.timing).toBeNull();
  });

  test("a worker that counted more than the control plane saw from delivery to the end adds no negative remainder", () => {
    const timing = turnTimingOf(
      {
        createdAt: at(0),
        startedAt: at(0),
        endedAt: at(1),
        resultJson: { phases_ms: PHASES },
      },
      null,
    );
    expect(timing?.finishing_ms).toBe(PHASES.wrap_up);
  });

  test("what a newer build stored in a shape this one cannot read reads as none", async () => {
    const worker = await finalizedTurn({ context: CONTEXT, phases_ms: PHASES });
    await pinTimes(worker, { created: 0, launched: 2, started: 5, ended: 9 });
    await db.execute(sql`
      UPDATE turns
      SET result_json = result_json
        || '{"context": {"tokens": "many"}, "phases_ms": {"run": -1}}'::jsonb
      WHERE session_id = ${worker.sessionId}::uuid`);

    const turn = await reader().getTurn(OWNER.ownerId, worker.sessionId, "1");
    expect(turn?.context).toBeNull();
    expect(turn?.timing).toMatchObject({ queued_ms: 2_000, model_ms: null });
  });
});
