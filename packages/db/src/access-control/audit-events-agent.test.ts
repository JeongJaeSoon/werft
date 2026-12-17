import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { authzDecisions, receipts, workspaces } from "../schema.ts";
import { createPostgresAuditLogReader } from "./audit-events.ts";

describe("audit log reader: one agent's rows and MCP calls", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function workspace() {
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme" });
    return id;
  }

  async function decision(ownerId: string, agentId: string | null) {
    const id = randomUUID();
    await db.insert(authzDecisions).values({
      id,
      ownerId,
      principalKind: "user",
      principalId: randomUUID(),
      agentId,
      surface: { kind: "web" },
      action: "agent.manage",
      resourceKind: "agent",
      resourceId: agentId,
      outcome: "allow",
      reasonCode: "ok",
      policyVersion: "m17",
      requestId: `req-${id}`,
    });
    return id;
  }

  async function receipt(
    ownerId: string,
    fields: Partial<typeof receipts.$inferInsert>,
  ) {
    const id = randomUUID();
    await db.insert(receipts).values({
      id,
      ownerId,
      operation: "update_agent",
      targetRef: { resource: { kind: "agent", id: randomUUID() } },
      status: "succeeded",
      actor: null,
      requestId: null,
      ...fields,
    });
    return id;
  }

  const byAgent = (agentId: string) => ({
    principal: { kind: "user" as const, id: randomUUID() },
    actor_user_id: null,
    agent_id: agentId,
  });

  // An MCP call as the egress proxy records it for a session nobody created.
  const mcpCall = (agentId: string, tool?: string) => ({
    operation: "call_mcp",
    status: "accepted" as const,
    targetRef: { session_id: randomUUID(), turn_id: "1", request_id: null },
    result: {
      attempt_id: randomUUID(),
      agent_id: agentId,
      server_id: "linear",
      ...(tool === undefined ? {} : { tool }),
    },
  });

  // Another session receipt whose result names the session's agent.
  const sessionReceipt = (operation: string, agentId: string) => ({
    operation,
    targetRef: { session_id: randomUUID(), turn_id: "1", request_id: null },
    result: { agent_id: agentId, release_id: randomUUID() },
  });

  const reader = () => createPostgresAuditLogReader(db);

  test("agent_id keeps that agent's decisions, receipts and actorless session receipts, and nothing of another agent", async () => {
    const ownerId = await workspace();
    const mine = randomUUID();
    const other = randomUUID();
    const kept = [
      await decision(ownerId, mine),
      await receipt(ownerId, { actor: byAgent(mine) }),
      await receipt(ownerId, mcpCall(mine, "create_issue")),
      await receipt(ownerId, sessionReceipt("fetch_github_package", mine)),
      await receipt(ownerId, sessionReceipt("mint_github_token", mine)),
    ].sort();
    await decision(ownerId, other);
    await decision(ownerId, null);
    await receipt(ownerId, { actor: byAgent(other) });
    await receipt(ownerId, mcpCall(other, "create_issue"));
    await receipt(ownerId, sessionReceipt("fetch_package", other));
    // A result naming the agent speaks for it only on an MCP call.
    await receipt(ownerId, { result: { agent_id: mine } });
    // Another workspace's call naming the same agent.
    await receipt(await workspace(), mcpCall(mine, "create_issue"));

    for (const agentId of [mine, mine.toUpperCase()]) {
      const page = await reader().page(
        ownerId,
        { agent_id: agentId },
        undefined,
        50,
      );
      expect(page.items.map((row) => row.id).sort()).toEqual(kept);
      expect(page.items.map((row) => row.actor.agent_id)).toEqual([
        mine,
        mine,
        mine,
        mine,
        mine,
      ]);
      expect(await reader().count(ownerId, { agent_id: agentId }, 50)).toEqual({
        decision: 1,
        receipt: 4,
      });
    }
  });

  test("an MCP call lists its server and tool; a call naming no tool lists the server alone; no other row lists either", async () => {
    const ownerId = await workspace();
    const agentId = randomUUID();
    const call = await receipt(ownerId, mcpCall(agentId, "create_issue"));
    const toolless = await receipt(ownerId, {
      ...mcpCall(agentId),
      status: "failed",
    });
    // A result naming a server is no MCP call unless the operation says so.
    const other = await receipt(ownerId, {
      result: { server_id: "linear", tool: "create_issue" },
    });
    const decided = await decision(ownerId, agentId);

    const page = await reader().page(ownerId, {}, undefined, 50);
    const mcpOf = new Map(page.items.map((row) => [row.id, row.mcp]));
    expect(Object.fromEntries(mcpOf)).toEqual({
      [call]: { server: "linear", tool: "create_issue" },
      [toolless]: { server: "linear", tool: null },
      [other]: null,
      [decided]: null,
    });
  });
});
