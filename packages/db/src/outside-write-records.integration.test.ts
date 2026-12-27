import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { SessionCatalog } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresGitHubMcpStore } from "./github/mcp-egress.ts";
import { createPostgresWorkspaceMcpEgressStore } from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { attempts, receipts, sessions } from "./schema.ts";
import { holdAttemptFence } from "./sessions/index.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { backendPid, waitsOn } from "./testing/lock-wait.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

// A GitHub write tool's record, and a workspace MCP call's, against a fence
// on another connection: they take the session row in the same order, so
// one waits for the other and the record is either before the epoch bump or
// not written.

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

const ACTOR = {
  principal: { kind: "api_key" as const, id: "key-1" },
  actor_user_id: null,
  agent_id: null,
};

integration("a write tool's record and the fence", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "outside_write_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function running() {
    const ownerId = crypto.randomUUID();
    const gateway = testWorkerGateway(db, CATALOG);
    const worker = await claimedSession(db, gateway, { ownerId });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    return {
      ownerId,
      sessionId: worker.sessionId,
      attemptId: worker.scope.attempt_id,
    };
  }

  type Running = Awaited<ReturnType<typeof running>>;

  const record = (session: Running) =>
    createPostgresGitHubMcpStore(db).recordToolCall({
      ...session,
      tool: "dispatch_workflow",
      requestId: "req-1",
      actor: ACTOR,
    });

  const recorded = (session: Running) =>
    db
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, session.ownerId),
          eq(receipts.operation, "call_mcp"),
        ),
      );

  test("a write tool's start record waits for the settle and is refused after it", async () => {
    const session = await running();
    let settled = false;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fencer = 0;
    const locked = new Promise<void>((resolve) => {
      void db
        .transaction(async (tx) => {
          fencer = await backendPid(tx);
          await tx
            .update(sessions)
            .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
            .where(eq(sessions.id, session.sessionId));
          resolve();
          await held;
        })
        .then(() => {});
    });
    await locked;
    const call = record(session).finally(() => {
      settled = true;
    });
    expect(await waitsOn(db, fencer, () => settled)).toBe(true);
    release();
    expect(await call).toEqual({ outcome: "stale_epoch" });
    expect(await recorded(session)).toEqual([]);
  });

  test("a record under way holds the fence's epoch bump until it is in", async () => {
    const session = await running();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holder = 0;
    const hold = new Promise<void>((resolve, reject) => {
      db.transaction(async (tx) => {
        holder = await backendPid(tx);
        expect(await holdAttemptFence(tx, session)).toBeNull();
        resolve();
        await held;
      }).catch(reject);
    });
    await hold;
    let bumped = false;
    const bump = db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, session.sessionId))
      .then(() => {
        bumped = true;
      });
    expect(await waitsOn(db, holder, () => bumped)).toBe(true);
    release();
    await bump;
    expect(await record(session)).toEqual({ outcome: "stale_epoch" });
  });

  test("the lease is judged on the database clock when the app's clock says otherwise", async () => {
    const session = await running();
    const now = Date.now();
    const hours = (n: number) => new Date(now + n * 3_600_000);
    try {
      // Held for an hour by the database's clock; long gone by an app clock
      // two hours ahead.
      await db
        .update(attempts)
        .set({ leaseExpiresAt: sql`clock_timestamp() + interval '1 hour'` })
        .where(eq(attempts.id, session.attemptId));
      setSystemTime(hours(2));
      expect((await record(session)).outcome).toBe("recorded");
      // Ran out a second ago by the database's clock; still held by an app
      // clock two hours behind.
      setSystemTime();
      await db
        .update(attempts)
        .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(attempts.id, session.attemptId));
      setSystemTime(hours(-2));
      expect(await record(session)).toEqual({ outcome: "lease_expired" });
    } finally {
      setSystemTime();
    }
    expect(await recorded(session)).toHaveLength(1);
  });

  test("a workspace MCP call's record waits for the settle and writes nothing after it", async () => {
    const session = await running();
    let settled = false;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fencer = 0;
    const locked = new Promise<void>((resolve) => {
      void db
        .transaction(async (tx) => {
          fencer = await backendPid(tx);
          await tx
            .update(sessions)
            .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
            .where(eq(sessions.id, session.sessionId));
          resolve();
          await held;
        })
        .then(() => {});
    });
    await locked;
    const call = createPostgresWorkspaceMcpEgressStore(db)
      .recordCall({
        id: crypto.randomUUID(),
        ownerId: session.ownerId,
        sessionId: session.sessionId,
        turnId: null,
        actor: null,
        result: {
          attempt_id: session.attemptId,
          agent_id: "agent-1",
          release_id: "rel-1",
          server_id: "tracker",
          workspace_server_id: crypto.randomUUID(),
          connection_generation: 1,
          connection_owner: "workspace",
          connection_auth_kind: "bearer",
          tool: "create",
          place: ["web"],
        },
      })
      .finally(() => {
        settled = true;
      });
    expect(await waitsOn(db, fencer, () => settled)).toBe(true);
    release();
    expect(await call).toBe("fenced");
    expect(await recorded(session)).toEqual([]);
  });
});
