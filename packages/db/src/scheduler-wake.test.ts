import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  SCHEDULER_WAKE_CHANNEL,
} from "./index.ts";
import * as schema from "./schema.ts";
import { enqueueWithin } from "./sessions/enqueue.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import {
  claimedSession,
  newPartitionedSession,
  resumedSession,
} from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * What wakes the scheduler's pass loop: a session joining the line for a
 * worker, and a worker giving its binding up. Each notice leaves with the
 * transaction that did it, and only if that commits.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000b");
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
let gateway: WorkerGateway;
/** Payloads heard on the scheduler's channel, in order. */
let woken: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  woken = [];
  await client.listen(SCHEDULER_WAKE_CHANNEL, (payload) => {
    woken.push(payload);
  });
});

afterEach(async () => {
  await client.close();
});

// PGlite hands notices over after the statement that committed them.
const heard = async () => {
  await client.query("SELECT 1");
  return woken;
};

async function append(sessionId: string, message: string) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: { storageLimitBytes: 1e15 },
  });
  expect(appended.outcome).toBe("accepted");
}

const waiting = async (sessionId: string) =>
  (
    await db
      .select()
      .from(schema.unassignedSessions)
      .where(eq(schema.unassignedSessions.sessionId, sessionId))
  ).length === 1;

describe("the scheduler's wake", () => {
  test("a session's first input puts it in line for a worker and wakes the scheduler", async () => {
    await newPartitionedSession(db, "wake");
    expect(await heard()).toEqual(["queued"]);
  });

  test("input for a session a worker holds wakes that worker, not the scheduler", async () => {
    const claimed = await claimedSession(db, gateway, OWNER);
    woken.length = 0;
    await append(claimed.sessionId, "second input");
    expect(await heard()).toEqual([]);
  });

  test("input put in line by a transaction that rolls back wakes no one", async () => {
    const { sessionId } = await newPartitionedSession(db, "rollback");
    woken.length = 0;
    const rolledBack = db.transaction(async (tx) => {
      await enqueueWithin(tx, { sessionId, payload: { message: "undone" } });
      throw new Error("rolled back");
    });
    await expect(rolledBack).rejects.toThrow("rolled back");
    expect(await heard()).toEqual([]);
  });

  test("a worker's release wakes the scheduler to reclaim its execution and slot", async () => {
    const claimed = await claimedSession(db, gateway, OWNER);
    woken.length = 0;
    await gateway.release(claimed.principal, {
      ...claimed.scope,
      turn_id: null,
      reason: "loop ended",
    });
    expect(await heard()).toEqual(["released"]);
  });

  test("input left by a worker that is gone puts its session back in line and wakes the scheduler", async () => {
    const claimed = await claimedSession(db, gateway, OWNER);
    await gateway.nextInput(claimed.principal, claimed.scope);
    await append(claimed.sessionId, "second input");
    woken.length = 0;
    await confirmExecutionGone(db, claimed.executionId);
    expect(await waiting(claimed.sessionId)).toBe(true);
    expect(await heard()).toEqual(["queued"]);
  });

  test("a worker that failed to start leaves its session in line for the next interval", async () => {
    const claimed = await claimedSession(db, gateway, OWNER);
    woken.length = 0;
    await confirmExecutionGone(db, claimed.executionId);
    expect(await waiting(claimed.sessionId)).toBe(true);
    expect(await heard()).toEqual([]);
  });

  test("a resumed session joins the line and wakes the scheduler", async () => {
    const claimed = await claimedSession(db, gateway, OWNER);
    await gateway.nextInput(claimed.principal, claimed.scope);
    await confirmExecutionGone(db, claimed.executionId);
    woken.length = 0;
    await resumedSession(db, OWNER, claimed.sessionId);
    expect(await waiting(claimed.sessionId)).toBe(true);
    expect(await heard()).toEqual(["queued"]);
  });
});
