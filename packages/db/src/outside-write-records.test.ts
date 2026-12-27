import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresGitHubMcpStore } from "./github/mcp-egress.ts";
import { createPostgresWorkspaceMcpEgressStore } from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { attempts, receipts, sessions } from "./schema.ts";
import type { TestWorker } from "./testing/gateway.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

// What a turn wrote outside, read from the records left before each call
// went out: a GitHub write tool's record under the
// attempt's fence, refused once the attempt is fenced out, and the
// workspace MCP call records.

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

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Running = TestWorker & {
  sessionId: string;
  ownerId: string;
  attemptId: string;
  turnId: number;
};

/** A session whose worker runs turn 1. */
async function running(): Promise<Running> {
  const ownerId = crypto.randomUUID();
  const worker = await claimedSession(db, gateway, { ownerId });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return {
    ...worker,
    ownerId,
    attemptId: worker.scope.attempt_id,
    turnId: Number(next.input.turn_id),
  };
}

function record(session: Running, tool = "dispatch_workflow") {
  return createPostgresGitHubMcpStore(db).recordToolCall({
    ownerId: session.ownerId,
    sessionId: session.sessionId,
    attemptId: session.attemptId,
    tool,
    requestId: "req-1",
    actor: ACTOR,
  });
}

async function callReceipts(session: Running) {
  return await db
    .select()
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, session.ownerId),
        eq(receipts.operation, "call_mcp"),
      ),
    );
}

describe("a GitHub write tool's record before the call", () => {
  test("is a call_mcp receipt on the attempt's running turn", async () => {
    const session = await running();
    const recorded = await record(session, "merge_pull_request");
    if (recorded.outcome !== "recorded") throw new Error(recorded.outcome);
    const [row] = await callReceipts(session);
    expect(row).toMatchObject({
      id: recorded.receiptId,
      status: "accepted",
      targetRef: {
        session_id: session.sessionId,
        turn_id: String(session.turnId),
        request_id: "req-1",
      },
      result: {
        attempt_id: session.attemptId,
        server_id: "github",
        tool: "merge_pull_request",
      },
      actor: ACTOR,
    });
  });

  test("an MCP call of the fenced attempt is refused and leaves no record", async () => {
    const session = await running();
    // What every fence does to the session: a new epoch.
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, session.sessionId));
    expect(await record(session)).toEqual({ outcome: "stale_epoch" });
    expect(await callReceipts(session)).toEqual([]);
  });

  test("an ended attempt, or another session's, records nothing", async () => {
    const session = await running();
    await db
      .update(attempts)
      .set({ state: "lost" })
      .where(eq(attempts.id, session.attemptId));
    expect(await record(session)).toEqual({ outcome: "stale_epoch" });
    const other = await running();
    expect(
      await createPostgresGitHubMcpStore(db).recordToolCall({
        ownerId: session.ownerId,
        sessionId: other.sessionId,
        attemptId: session.attemptId,
        tool: "dispatch_workflow",
        requestId: "req-1",
        actor: ACTOR,
      }),
    ).toEqual({ outcome: "stale_epoch" });
    expect(await callReceipts(session)).toEqual([]);
  });

  test("an attempt whose lease ran out on the database clock records nothing", async () => {
    const session = await running();
    await db
      .update(attempts)
      .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(attempts.id, session.attemptId));
    expect(await record(session)).toEqual({ outcome: "lease_expired" });
    expect(await callReceipts(session)).toEqual([]);
  });
});

describe("a workspace MCP call's record", () => {
  test("a call of the fenced attempt records nothing, before its connection is read", async () => {
    const session = await running();
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, session.sessionId));
    // No server or connection exists: the fence is judged first.
    expect(
      await createPostgresWorkspaceMcpEgressStore(db).recordCall({
        id: crypto.randomUUID(),
        ownerId: session.ownerId,
        sessionId: session.sessionId,
        turnId: String(session.turnId),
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
      }),
    ).toBe("fenced");
    expect(await callReceipts(session)).toEqual([]);
  });
});
