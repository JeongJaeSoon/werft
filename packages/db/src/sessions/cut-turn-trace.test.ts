import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import { createPostgresGitHubMcpStore } from "../github/mcp-egress.ts";
import { createPostgresWorkspaceMcpEgressStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  sessions,
  turns,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { cutTurnTrace } from "./cut-turn-trace.ts";
import { createPostgresEgressForwardMark } from "./forward-allowed-turn.ts";
import { recordMcpRefusal } from "./mcp-egress.ts";
import { insertPrincipalReceipt } from "./receipt-writes.ts";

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

/** A session whose worker runs turn 1, and whether that turn left a trace. */
async function running(ownerId: string = crypto.randomUUID()) {
  const worker = await claimedSession(db, gateway, { ownerId });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const session = {
    ownerId,
    sessionId: worker.sessionId,
    attemptId: worker.scope.attempt_id,
  };
  return {
    ...session,
    trace: (turnSequence = 1) =>
      cutTurnTrace(db, {
        ownerId,
        sessionId: session.sessionId,
        turnSequence,
      }),
  };
}

type Running = Awaited<ReturnType<typeof running>>;

/** The record a GitHub tool that writes at once leaves before its call. */
async function githubWrite(session: Running) {
  const recorded = await createPostgresGitHubMcpStore(db).recordToolCall({
    ownerId: session.ownerId,
    sessionId: session.sessionId,
    attemptId: session.attemptId,
    tool: "dispatch_workflow",
    requestId: "req-1",
    actor: ACTOR,
  });
  expect(recorded.outcome).toBe("recorded");
}

/** A workspace MCP server of the session's agent's workspace, connected. */
async function connectedServer(session: Running): Promise<string> {
  const [agent] = await db
    .select({ workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, session.sessionId));
  if (!agent) throw new Error("the session has no agent");
  const adminId = crypto.randomUUID();
  await db.insert(users).values({
    id: adminId,
    email: `${adminId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "admin",
  });
  const serverId = crypto.randomUUID();
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: agent.workspaceId,
    name: `tracker-${serverId.slice(0, 8)}`,
    url: `https://${serverId}.example.com/mcp`,
    authKind: "bearer",
    toolDefault: "allow_all",
    tools: [{ name: "create", description: null }],
  });
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: "workspace",
    state: "active",
    generation: 2,
    connectedByUserId: adminId,
    connectedAt: new Date(),
  });
  return serverId;
}

/** The record the egress proxy leaves before a workspace MCP tool call. */
async function workspaceCall(session: Running, turnId: string | null = "1") {
  const recorded = await createPostgresWorkspaceMcpEgressStore(db).recordCall({
    id: crypto.randomUUID(),
    ownerId: session.ownerId,
    sessionId: session.sessionId,
    turnId,
    actor: null,
    result: {
      attempt_id: session.attemptId,
      agent_id: "agent-1",
      release_id: "rel-1",
      server_id: "tracker",
      workspace_server_id: await connectedServer(session),
      connection_generation: 2,
      connection_owner: "workspace",
      connection_auth_kind: "bearer",
      tool: "create",
      place: ["web"],
    },
  });
  expect(recorded).toBe("recorded");
}

describe("whether a turn left a trace of having reached outside (PGlite)", () => {
  test("a turn that called nothing outside left none", async () => {
    const session = await running();
    expect(await session.trace()).toBeNull();
  });

  test("a turn marked for a call let out to an allowed address left one; unmarked, none", async () => {
    const session = await running();
    expect(await session.trace()).toBeNull();
    expect(await createPostgresEgressForwardMark(db).mark(session)).toBe(
      "marked",
    );
    expect(await session.trace()).toBe("turn_marked");
  });

  test("a turn with a GitHub write tool's record left one; before the record, none", async () => {
    const session = await running();
    expect(await session.trace()).toBeNull();
    await githubWrite(session);
    expect(await session.trace()).toBe("call_mcp");
  });

  test("a turn with a workspace MCP call's record left one; before the record, none", async () => {
    const session = await running();
    expect(await session.trace()).toBeNull();
    await workspaceCall(session);
    expect(await session.trace()).toBe("call_mcp");
  });

  test("another session's record, the same owner's and the same turn number, is not this turn's", async () => {
    const ownerId = crypto.randomUUID();
    const session = await running(ownerId);
    const other = await running(ownerId);
    await githubWrite(other);
    await workspaceCall(other);
    expect(await other.trace()).toBe("call_mcp");
    expect(await session.trace()).toBeNull();
  });

  test("another session's mark is not this turn's", async () => {
    const ownerId = crypto.randomUUID();
    const session = await running(ownerId);
    const other = await running(ownerId);
    expect(await createPostgresEgressForwardMark(db).mark(other)).toBe(
      "marked",
    );
    expect(await session.trace()).toBeNull();
  });

  test("a record of another turn of the session, or of no turn, is not this turn's", async () => {
    const session = await running();
    // Turn 2 of the session, queued behind the running one.
    await db.insert(turns).values({
      sessionId: session.sessionId,
      sequence: 2,
      message: "the next turn",
      status: "queued",
      attemptId: session.attemptId,
    });
    // Turn 1 runs: its records name turn 1.
    await githubWrite(session);
    await workspaceCall(session, null);
    expect(await session.trace(1)).toBe("call_mcp");
    expect(await session.trace(2)).toBeNull();
  });

  test("a call between turns names no turn and is no turn's trace", async () => {
    const session = await running();
    await workspaceCall(session, null);
    expect(await session.trace()).toBeNull();
  });

  test("a refused call left none", async () => {
    const session = await running();
    await recordMcpRefusal(db, {
      id: crypto.randomUUID(),
      code: "FORBIDDEN",
      ownerId: session.ownerId,
      sessionId: session.sessionId,
      turnId: "1",
      status: "failed",
      actor: null,
      result: {
        attempt_id: session.attemptId,
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "tracker",
        reason: "tool_not_allowed",
        tool: "create",
      },
      message: "the tool is not allowed",
    });
    expect(await session.trace()).toBeNull();
  });

  // The accepted receipts of the same shape, naming the same turn, that are
  // no call out: written in one transaction, as their routes write them.
  test("an accepted append_message receipt naming the turn is no call out", async () => {
    const session = await running();
    await db.transaction((tx) =>
      insertPrincipalReceipt(tx as unknown as Database, null, {
        id: crypto.randomUUID(),
        ownerId: session.ownerId,
        operation: "append_message",
        targetRef: {
          session_id: session.sessionId,
          turn_id: "1",
          request_id: null,
        },
        status: "accepted",
        result: null,
      }),
    );
    expect(await session.trace()).toBeNull();
  });

  test("an accepted interrupt receipt naming the turn is no call out", async () => {
    const session = await running();
    await db.transaction((tx) =>
      insertPrincipalReceipt(tx as unknown as Database, null, {
        id: crypto.randomUUID(),
        ownerId: session.ownerId,
        operation: "interrupt",
        targetRef: {
          session_id: session.sessionId,
          turn_id: "1",
          request_id: null,
        },
        status: "accepted",
        result: null,
      }),
    );
    expect(await session.trace()).toBeNull();
  });

  test("another owner's read finds no record of the turn", async () => {
    const session = await running();
    await githubWrite(session);
    expect(
      await cutTurnTrace(db, {
        ownerId: crypto.randomUUID(),
        sessionId: session.sessionId,
        turnSequence: 1,
      }),
    ).toBeNull();
  });

  test("a turn that is not found is not known to have reached nothing", async () => {
    const session = await running();
    expect(await session.trace(9)).toBe("turn_unknown");
  });

  /** Turn 2 of the session, running on `attemptId`, turn 1 ended. */
  async function nextTurn(session: Running, attemptId: string | null) {
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, session.sessionId));
    await db.insert(turns).values({
      sessionId: session.sessionId,
      sequence: 2,
      message: "the next turn",
      status: "running",
      attemptId,
    });
  }

  test("a turn after one whose call was let out, on the same attempt, carries the attempt's mark", async () => {
    const session = await running();
    expect(await createPostgresEgressForwardMark(db).mark(session)).toBe(
      "marked",
    );
    await nextTurn(session, session.attemptId);
    expect(await session.trace(1)).toBe("turn_marked");
    expect(await session.trace(2)).toBe("attempt_marked");
  });

  test("a call let out with no turn open marks the attempt, and the turn it runs next carries that mark", async () => {
    const ownerId = crypto.randomUUID();
    const worker = await claimedSession(db, gateway, { ownerId });
    const fence = {
      sessionId: worker.sessionId,
      attemptId: worker.scope.attempt_id,
    };
    expect(await createPostgresEgressForwardMark(db).mark(fence)).toBe(
      "no_turn",
    );
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    expect(
      await cutTurnTrace(db, {
        ownerId,
        sessionId: fence.sessionId,
        turnSequence: 1,
      }),
    ).toBe("attempt_marked");
  });

  test("a turn whose attempt is not found, or is another session's, is not known to have reached nothing", async () => {
    const session = await running();
    const other = await running();
    await nextTurn(session, other.attemptId);
    expect(await session.trace(2)).toBe("attempt_unknown");
    await db
      .update(turns)
      .set({ attemptId: crypto.randomUUID() })
      .where(eq(turns.sessionId, session.sessionId));
    expect(await session.trace(2)).toBe("attempt_unknown");
  });

  test("a turn with no attempt is not known to have reached nothing", async () => {
    const session = await running();
    await nextTurn(session, null);
    expect(await session.trace(2)).toBe("attempt_unknown");
  });

  test("a read that fails says no 'none': it throws", async () => {
    const session = await running();
    const failing = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "select") {
          return () => {
            throw new Error("canceling statement due to lock timeout");
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    await expect(
      cutTurnTrace(failing, {
        ownerId: session.ownerId,
        sessionId: session.sessionId,
        turnSequence: 1,
      }),
    ).rejects.toThrow("canceling statement due to lock timeout");
  });
});
