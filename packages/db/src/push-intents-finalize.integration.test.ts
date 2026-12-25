import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ReceiptActor } from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresCheckpointStore } from "./checkpoints/checkpoint-store.ts";
import { createPostgresGitHubMcpStore } from "./github/mcp-egress.ts";
import {
  createPostgresPushIntents,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { pushIntents, pushRequests, receipts, sessions } from "./schema.ts";
import {
  deliverTurn,
  finalizeTurn,
  testWorkerGateway,
  type TestWorker as Worker,
} from "./testing/gateway.ts";
import { claimLaunch, partitionedSession } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const ACTOR: ReceiptActor = {
  principal: { kind: "api_key", id: "key-writer" },
  actor_user_id: null,
  agent_id: null,
};

// A turn's end settles the intents it left deferred, and a pinned intent
// keeps its revision out of the checkpoint collector's reach.
integration("push intents at finalize and in the keep set", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let gateway: WorkerGateway;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "push_intent_final_it" });
    pool = new Pool({ connectionString: database.url, max: 12 });
    db = drizzle(pool, { schema });
    gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
      pending: createPostgresWorkerPendingStore(db),
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function runningTurn() {
    const partition = `push-intent-${crypto.randomUUID()}`;
    const ownerId = crypto.randomUUID();
    const sessionId = await partitionedSession(db, partition, {
      principal: { ownerId },
      message: "commit a file and push it",
    });
    const { worker } = await claimLaunch(db, gateway, sessionId);
    const turnId = await deliverTurn(gateway, worker);
    const rowId = await createPostgresGitHubMcpStore(db).runningTurn({
      sessionId,
      attemptId: worker.scope.attempt_id,
    });
    if (rowId === null) throw new Error("no running turn");
    return { ownerId, sessionId, worker, turnId, rowId };
  }

  const finalize = (
    worker: Worker,
    turnId: string,
    checkpointRevision: number | null,
    status?: "completed" | "failed",
  ) => finalizeTurn(gateway, worker, turnId, checkpointRevision, status);

  const ask = (t: Awaited<ReturnType<typeof runningTurn>>) =>
    createPostgresPushIntents(db).createDeferred({
      ownerId: t.ownerId,
      sessionId: t.sessionId,
      turnId: t.rowId,
      attemptId: t.worker.scope.attempt_id,
      repositoryId: "sample-app",
      targetBranch: `agent/${t.sessionId}`,
      actor: ACTOR,
      pushClass: "push.primary",
      policySource: "agent",
    });

  const intentOf = async (sessionId: string) => {
    const [row] = await db
      .select()
      .from(pushIntents)
      .where(eq(pushIntents.sessionId, sessionId));
    if (!row) throw new Error("no intent");
    return row;
  };

  test("a turn that completes with a checkpoint pins that revision on its intent", async () => {
    const t = await runningTurn();
    expect((await ask(t)).outcome).toBe("created");
    await finalize(t.worker, t.turnId, 0);
    expect(await intentOf(t.sessionId)).toMatchObject({
      status: "pinned",
      pinnedRevision: 0,
      refusalCode: null,
    });
  });

  test("a failed turn cancels its intent, whatever checkpoint it left", async () => {
    const t = await runningTurn();
    await ask(t);
    await finalize(t.worker, t.turnId, 0, "failed");
    expect(await intentOf(t.sessionId)).toMatchObject({
      status: "cancelled",
      refusalCode: "turn_ended_without_checkpoint",
      pinnedRevision: null,
    });
  });

  test("a turn that completes without a checkpoint cancels its intent", async () => {
    const t = await runningTurn();
    await ask(t);
    await finalize(t.worker, t.turnId, null);
    expect(await intentOf(t.sessionId)).toMatchObject({
      status: "cancelled",
      refusalCode: "turn_ended_without_checkpoint",
    });
  });

  test("an intent asked after the turn ended is refused, not left deferred", async () => {
    const t = await runningTurn();
    await finalize(t.worker, t.turnId, 0);
    expect(await ask(t)).toEqual({ outcome: "turn_not_running" });
  });

  test("a pinned revision stays in the keep set and blocks the closed-session settle", async () => {
    const t = await runningTurn();
    await ask(t);
    await finalize(t.worker, t.turnId, 0);
    const checkpoints = createPostgresCheckpointStore(db);
    expect(await checkpoints.readPushPinnedRevisions(t.sessionId)).toEqual([0]);

    await db
      .update(sessions)
      .set({
        admissionState: "closed",
        executionId: null,
        updatedAt: sql`now() - interval '2 days'`,
      })
      .where(eq(sessions.id, t.sessionId));
    expect(await checkpoints.settleCollection(t.sessionId)).toBe(false);

    await db
      .update(pushIntents)
      .set({
        status: "cancelled",
        refusalCode: "session_closed",
        settledAt: new Date(),
      })
      .where(eq(pushIntents.sessionId, t.sessionId));
    expect(await checkpoints.readPushPinnedRevisions(t.sessionId)).toEqual([]);
    expect(await checkpoints.settleCollection(t.sessionId)).toBe(true);
  });

  test("a snapshot never misses the revision while the intent becomes a request", async () => {
    const t = await runningTurn();
    await ask(t);
    await finalize(t.worker, t.turnId, 0);
    const checkpoints = createPostgresCheckpointStore(db);
    const intent = await intentOf(t.sessionId);
    const receiptId = crypto.randomUUID();
    const requestId = crypto.randomUUID();

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inTransaction: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      inTransaction = resolve;
    });
    // The transition: the request row and the intent's `requested` commit
    // together. A read in the middle sees the intent, one after sees the
    // request; neither sees nothing.
    const transition = db.transaction(async (tx) => {
      await tx.insert(receipts).values({
        id: receiptId,
        ownerId: t.ownerId,
        operation: "request_push",
        targetRef: { session_id: t.sessionId, turn_id: null, request_id: null },
        status: "succeeded",
        result: {},
        actor: ACTOR,
      });
      await tx.insert(pushRequests).values({
        id: requestId,
        ownerId: t.ownerId,
        sessionId: t.sessionId,
        repositoryId: "sample-app",
        checkpointRevision: 0,
        gitCommit: "d".repeat(40),
        targetBranch: `agent/${t.sessionId}`,
        requestedBy: ACTOR,
        requestReceiptId: receiptId,
        origin: "intent",
        flow: "actions",
      });
      await tx
        .update(pushIntents)
        .set({ status: "requested", pushRequestId: requestId })
        .where(eq(pushIntents.id, intent.id));
      inTransaction();
      await gate;
    });
    await entered;
    expect(await checkpoints.readPushPinnedRevisions(t.sessionId)).toEqual([0]);
    release();
    await transition;
    expect(await checkpoints.readPushPinnedRevisions(t.sessionId)).toEqual([0]);
    expect((await intentOf(t.sessionId)).status).toBe("requested");
  });
});
