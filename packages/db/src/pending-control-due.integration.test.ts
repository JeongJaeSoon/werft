import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createPendingRequestService,
  type SessionCatalog,
  workerTokenHash,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { waitsOn } from "./testing/lock-wait.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

// A pendingControl poll that reports nothing and has nothing waiting is
// answered without the session row lock, while another transaction holds
// it; one with something to hand over, or a fence to refuse, still waits
// for the lock and answers what the fenced read always answered.

const integration = testDatabaseUrl() ? describe : describe.skip;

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

integration("a pendingControl poll and the session row lock", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "pending_due_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function running() {
    const owner = await newWorkspaceAdmin(db);
    const gateway = testWorkerGateway(db, CATALOG, {
      pending: createPostgresWorkerPendingStore(db),
    });
    const worker = await claimedSession(db, gateway, owner);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    const turnId = next.input.turn_id;
    const poll = () =>
      gateway.pendingControl(worker.principal, {
        ...worker.scope,
        answers_after: 0,
      });
    const answered = async () => {
      const requestId = `req_${crypto.randomUUID()}`;
      await gateway.registerPending(worker.principal, {
        ...worker.scope,
        turn_id: turnId,
        request_id: requestId,
        input_hash: "a".repeat(64),
        request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      });
      await createPendingRequestService({
        authorization: databasePolicy(db),
        store: createPostgresPendingRequests(db),
      }).answer(owner, worker.sessionId, {
        idempotencyKey: crypto.randomUUID(),
        body: { request_id: requestId, kind: "permission", decision: "allow" },
      });
    };
    return { ...worker, poll, answered };
  }

  type Running = Awaited<ReturnType<typeof running>>;

  /** Holds the session and attempt rows as acquireFence takes them. */
  async function holding<T>(
    worker: Running,
    run: (blocker: number) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [
        worker.sessionId,
      ]);
      await client.query("SELECT 1 FROM attempts WHERE id = $1 FOR UPDATE", [
        worker.scope.attempt_id,
      ]);
      const { rows } = await client.query("SELECT pg_backend_pid() AS pid");
      const result = await run(rows[0]?.pid as number);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  test("with nothing to hand over is answered empty while another transaction holds the session", async () => {
    const worker = await running();
    // The bootstrap replay is closed by the first fenced call, which this
    // poll takes; the ones after it are the ones a running turn sends.
    await worker.poll();
    await holding(worker, async (blocker) => {
      let done = false;
      const polled = worker.poll().finally(() => {
        done = true;
      });
      expect(await waitsOn(db, blocker, () => done)).toBe(false);
      expect(await polled).toEqual({ control: null, answers: [] });
    });
  });

  test("with an answer to hand over waits for the lock and is handed it", async () => {
    const worker = await running();
    await worker.answered();
    let done = false;
    // In an object: returning the poll itself would wait for it under the
    // lock it waits on.
    const { polling } = await holding(worker, async (blocker) => {
      const polling = worker.poll().finally(() => {
        done = true;
      });
      polling.catch(() => {});
      expect(await waitsOn(db, blocker, () => done)).toBe(true);
      return { polling };
    });
    expect((await polling).answers).toHaveLength(1);
  });

  test("whose lease ran out waits for the lock and is told the lease expired", async () => {
    const worker = await running();
    await worker.poll();
    await db.execute(
      sql`UPDATE attempts SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = ${worker.scope.attempt_id}`,
    );
    let done = false;
    const polling = await holding(worker, async (blocker) => {
      const pending = worker.poll().finally(() => {
        done = true;
      });
      pending.catch(() => {});
      expect(await waitsOn(db, blocker, () => done)).toBe(true);
      return { pending };
    });
    await expect(polling.pending).rejects.toMatchObject({
      status: 409,
      code: "LEASE_EXPIRED",
    });
  });
  test("of an epoch moved on is answered stale at once while another transaction holds the session, where the fenced read waits for it", async () => {
    const worker = await running();
    await worker.poll();
    await db.execute(
      sql`UPDATE sessions SET lease_epoch = lease_epoch + 1 WHERE id = ${worker.sessionId}`,
    );
    const input = {
      fence: {
        sessionId: worker.sessionId,
        attemptId: worker.scope.attempt_id,
        leaseEpoch: worker.scope.lease_epoch,
        executionGeneration: worker.scope.execution_generation,
        authRevision: worker.scope.auth_revision,
      },
      answersAfter: 0,
      settled: [],
    };
    const store = createPostgresWorkerPendingStore(db);
    const { atomic } = await holding(worker, async (blocker) => {
      let atomicDone = false;
      const atomic = store.pendingControlAtomic(input).finally(() => {
        atomicDone = true;
      });
      expect(await waitsOn(db, blocker, () => atomicDone)).toBe(true);
      const started = performance.now();
      expect(
        await store.pendingControlQuiet({
          ...input,
          tokenHash: workerTokenHash(worker.token),
        }),
      ).toBe("stale");
      expect(performance.now() - started).toBeLessThan(1_000);
      // Still waiting on the lock the verdict did not need.
      expect(atomicDone).toBe(false);
      atomic.catch(() => {});
      return { atomic };
    });
    // Released as the blocker commits, and answering as it always did.
    expect(await atomic).toEqual({ outcome: "stale_epoch" });
  });
});
