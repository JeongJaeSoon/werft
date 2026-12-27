import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle as drizzleNode } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import {
  confirmExecutionGone,
  launchSession,
  type TestLaunch,
} from "../testing/launches.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  fixtureRelease,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

/**
 * A model taken off its connection's list stops the sessions on it, and
 * nothing moves them to another model. The turn a worker holds runs to its
 * end; no turn starts after it. The stop says which model left, and what was
 * sent waits in line: once the model is listed again, the next message runs
 * the session from the oldest of them. The scenes run on PostgreSQL in CI, where
 * the stop's conditional writes (the launch let go only while it is still the
 * session's, the stop event and the thread's notice) meet real row locks, and
 * on PGlite without one.
 */

const OWNER = testCaller(crypto.randomUUID());
const LIMITS = { storageLimitBytes: 1e15 };
const NEWER = "claude-sonnet-5-5";
// Past any generation the database holds: only a host that has read the
// settings gives a session up.
const READ = { settings_generation: Number.MAX_SAFE_INTEGER };
const catalogOf = (models: string[]): SessionCatalog =>
  testSessionCatalog({
    provider: {
      kind: "litellm",
      endpoint: "https://litellm.invalid",
      auth: {
        kind: "api_key",
        value: "provider-key",
        ref: { stored: `connection:${TEST_CONNECTION_ID}` },
      },
    },
    models,
    repositories: {
      "sample-app": {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
    ...READ,
  });

type Opened = { db: Database; close: () => Promise<void> };

let db: Database;
let close: () => Promise<void>;
/** The model is on the list. */
let listed: WorkerGateway;
/** The model left the list; a newer one is still on it. */
let removed: WorkerGateway;

/** Each scene on a database of its own that `open` makes. */
function onDatabase(open: () => Promise<Opened>) {
  beforeEach(async () => {
    ({ db, close } = await open());
    listed = testWorkerGateway(db, catalogOf([TEST_MODEL, NEWER]));
    removed = testWorkerGateway(db, catalogOf([NEWER]));
  }, 60_000);

  afterEach(async () => {
    await close();
  }, 60_000);
}

async function queuedSession(): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

async function send(sessionId: string, message: string): Promise<void> {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
}

const bootstrap = (gateway: WorkerGateway, launch: TestLaunch) =>
  gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );

/** The scheduler's launch for the session, and its worker's claim. */
async function claim(gateway: WorkerGateway, sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await bootstrap(gateway, launch);
  return { claimed, worker: workerOf(claimed, launch.executionId) };
}

/**
 * The claim of `launch` refused, as the worker hears it, and the launch the
 * claim gave up seen gone, as the scheduler's next pass leaves it.
 */
async function stopped(gateway: WorkerGateway, launch: TestLaunch) {
  let refused: unknown;
  try {
    await bootstrap(gateway, launch);
  } catch (error) {
    refused = error;
  }
  if (refused === undefined) throw new Error("not refused");
  await confirmExecutionGone(db, launch.executionId);
  return refused as { status: number; code: string };
}

/** A launch for the session, its claim refused: its next turn did not start. */
const stoppedAtNextTurn = async (sessionId: string) =>
  stopped(removed, await launchSession(db, { sessionId }));

const REFUSED = { status: 409, code: "CATALOG_MISMATCH" };

/** The worker ends the turn it was handed. */
async function finish(worker: TestWorker, turnId: string, sessionId: string) {
  await listed.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision: 0,
      manifest_ref: `manifests/${sessionId}/0`,
      manifest_sha256: createHash("sha256").update(sessionId).digest("hex"),
    },
  });
}

/** What the session's reader and the next launch find. */
async function state(sessionId: string) {
  const [session] = await db
    .select({
      model: schema.sessions.model,
      status: schema.sessions.status,
      admission: schema.sessions.admissionState,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const turns = await db
    .select({ status: schema.turns.status })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(asc(schema.turns.sequence));
  const signals = await db
    .select({ sessionId: schema.unassignedSessions.sessionId })
    .from(schema.unassignedSessions)
    .where(eq(schema.unassignedSessions.sessionId, sessionId));
  const stops = (
    await db
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(eq(schema.events.sessionId, sessionId))
      .orderBy(asc(schema.events.id))
  )
    .map((event) => event.payload as Record<string, unknown>)
    .filter((payload) => payload.code === "MODEL_NOT_ALLOWED")
    .map(({ code, model, cause, connection_id }) => ({
      code,
      model,
      cause,
      connection_id,
    }));
  return {
    ...session,
    turns: turns.map((turn) => turn.status),
    inLine: signals.length === 1,
    stops,
  };
}

/** The notices in the session's thread, by key, and its turns' row ids. */
async function told(sessionId: string) {
  const turns = await db
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(asc(schema.turns.sequence));
  const notices = await db
    .select({
      kind: schema.slackOutbox.kind,
      dedupeKey: schema.slackOutbox.dedupeKey,
    })
    .from(schema.slackOutbox)
    .where(eq(schema.slackOutbox.sessionId, sessionId))
    .orderBy(asc(schema.slackOutbox.createdAt));
  return { turnIds: turns.map((turn) => turn.id), notices };
}

const STOP = {
  code: "MODEL_NOT_ALLOWED",
  model: TEST_MODEL,
  cause: "model_removed",
  connection_id: TEST_CONNECTION_ID,
};

const integration = testDatabaseUrl() ? describe : describe.skip;
const withoutPostgres = testDatabaseUrl() ? () => undefined : describe;

withoutPostgres("on PGlite", () => {
  onDatabase(async () => {
    const client = await migratedPGlite();
    return {
      db: drizzlePglite(client, { schema }),
      close: () => client.close(),
    };
  });
  modelRemoved();
});

integration("on PostgreSQL", () => {
  onDatabase(async () => {
    const database = await createTempDatabase({ prefix: "model_removed_it" });
    const pool = new Pool({ connectionString: database.url, max: 4 });
    return {
      db: drizzleNode(pool, { schema }),
      close: async () => {
        await pool.end();
        await database.drop();
      },
    };
  });
  modelRemoved();
});

function modelRemoved() {
  describe("a session whose model left its connection's list", () => {
    test("starts no next turn: the claim is refused, the stream says which model left which connection, and the session and its message stay", async () => {
      const sessionId = await queuedSession();
      expect(await stoppedAtNextTurn(sessionId)).toMatchObject(REFUSED);
      expect(await state(sessionId)).toEqual({
        // Not moved to the newer model the connection still lists.
        model: TEST_MODEL,
        status: "failed",
        admission: "active",
        turns: ["queued"],
        inLine: false,
        stops: [STOP],
      });
    });

    test("meets the stop again at each message sent while the model is off the list, and keeps them all", async () => {
      const sessionId = await queuedSession();
      const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
      await stoppedAtNextTurn(sessionId);
      await send(sessionId, "second input");
      expect(await stoppedAtNextTurn(sessionId)).toMatchObject(REFUSED);
      expect(await state(sessionId)).toMatchObject({
        model: TEST_MODEL,
        turns: ["queued", "queued"],
        inLine: false,
        stops: [STOP, STOP],
      });
      // Its thread is told once for each message that met the stop, not once.
      const { turnIds, notices } = await told(sessionId);
      const key = `model-not-allowed:${workspaceId}:${sessionId}:${linkId}`;
      expect(notices).toEqual([
        { kind: "model_notice", dedupeKey: `${key}:${turnIds[0]}` },
        { kind: "model_notice", dedupeKey: `${key}:${turnIds[1]}` },
      ]);
    });

    test("runs again once the model is listed: the next message runs the session from the message that waited", async () => {
      const sessionId = await queuedSession();
      await stoppedAtNextTurn(sessionId);
      await send(sessionId, "second input");
      const { claimed, worker } = await claim(listed, sessionId);
      expect(claimed.session_id).toBe(sessionId);
      expect(claimed.runtime_config.model).toBe(TEST_MODEL);
      const first = await listed.nextInput(worker.principal, worker.scope);
      expect(first.input?.message).toBe("first input");
      await finish(worker, first.input?.turn_id ?? "", sessionId);
      expect(
        (await listed.nextInput(worker.principal, worker.scope)).input?.message,
      ).toBe("second input");
      expect((await state(sessionId)).turns).toEqual(["completed", "running"]);
    });

    test("lets the turn its worker holds run to its end, its model calls granted, and hands that worker no other turn", async () => {
      const sessionId = await queuedSession();
      const { claimed, worker } = await claim(listed, sessionId);
      const held = await listed.nextInput(worker.principal, worker.scope);
      expect(held.input?.message).toBe("first input");
      await send(sessionId, "second input");
      // The model leaves the list while the turn runs.
      const { auth } = claimed.runtime_config.provider;
      expect(
        (
          await removed.authorizeEgress({
            token: auth.token,
            purpose: "provider",
          })
        ).session_id,
      ).toBe(sessionId);
      // A worker that asks again mid-turn gets the turn it holds, no other.
      expect(
        (await removed.nextInput(worker.principal, worker.scope)).input
          ?.turn_id,
      ).toBe(held.input?.turn_id);
      await finish(worker, held.input?.turn_id ?? "", sessionId);
      expect(
        await removed.nextInput(worker.principal, worker.scope),
      ).toMatchObject({ input: null, draining: true });
      expect(await state(sessionId)).toMatchObject({
        model: TEST_MODEL,
        turns: ["completed", "queued"],
        // Nothing was cut, so nothing is said until the next turn would start.
        stops: [],
      });
    });

    test("hands a worker that holds no turn nothing, and tells it to go", async () => {
      const sessionId = await queuedSession();
      const { worker } = await claim(listed, sessionId);
      expect(
        await removed.nextInput(worker.principal, worker.scope),
      ).toMatchObject({ input: null, draining: true });
      expect((await state(sessionId)).turns).toEqual(["queued"]);
      // The same poll on a host that lists the model hands the turn over.
      expect(
        (await listed.nextInput(worker.principal, worker.scope)).input?.message,
      ).toBe("first input");
    });

    test("stops at once while it awaits takeover, its thread told of the model once, and after the takeover runs from the message that waited once the model is listed", async () => {
      const sessionId = await queuedSession();
      const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
      const launch = await launchSession(db, { sessionId });
      // Its requester left between the launch and the worker's claim. A
      // takeover has no end, so the session is not left to wait for it.
      await db
        .update(schema.sessions)
        .set({ takeoverRequiredAt: new Date() })
        .where(eq(schema.sessions.id, sessionId));
      expect(await stopped(removed, launch)).toMatchObject({
        status: 409,
        code: "CATALOG_MISMATCH",
      });
      expect(await state(sessionId)).toEqual({
        model: TEST_MODEL,
        status: "failed",
        admission: "active",
        turns: ["queued"],
        inLine: false,
        stops: [STOP],
      });
      const { turnIds, notices } = await told(sessionId);
      expect(notices).toEqual([
        {
          kind: "model_notice",
          dedupeKey: `model-not-allowed:${workspaceId}:${sessionId}:${linkId}:${turnIds[0]}`,
        },
      ]);
      // Taken over, with the model still off the list: the same stop.
      await db
        .update(schema.sessions)
        .set({ takeoverRequiredAt: null })
        .where(eq(schema.sessions.id, sessionId));
      await send(sessionId, "second input");
      await stoppedAtNextTurn(sessionId);
      expect((await state(sessionId)).stops).toEqual([STOP, STOP]);
      await send(sessionId, "third input");
      const { worker } = await claim(listed, sessionId);
      expect(
        (await listed.nextInput(worker.principal, worker.scope)).input?.message,
      ).toBe("first input");
    });

    test("is left in line while its restore backoff runs on the database clock, though the claiming host's clock is past the backoff's end", async () => {
      const sessionId = await queuedSession();
      const launch = await launchSession(db, { sessionId });
      await db
        .update(schema.sessions)
        .set({ restoreRetryAt: sql`clock_timestamp() + interval '1 hour'` })
        .where(eq(schema.sessions.id, sessionId));
      const hostAhead = testWorkerGateway(db, catalogOf([NEWER]), {
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 60_000,
          sleep: async () => {},
          now: () => new Date(Date.now() + 2 * 3_600_000),
        },
      });
      await expect(bootstrap(hostAhead, launch)).rejects.toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });
      expect(await state(sessionId)).toEqual({
        model: TEST_MODEL,
        status: "queued",
        admission: "active",
        turns: ["queued"],
        inLine: true,
        stops: [],
      });
    });
  });
}
