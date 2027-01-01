import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentMcpServerSettings,
  agentReleases,
  agents,
  agentVersions,
  receipts,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../../testing/spec-pins.ts";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
} from "./agent-workspace-mcp.ts";

// About 1 MiB of tool names each: two fit in what a session carries, three do not.
const BIG_TOOLS = Array.from({ length: 9_000 }, (_, n) => ({
  name: `t${n}`.padEnd(100, "x"),
  description: null,
}));

describe("the order servers ride in, as the database reads it", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  const day = (n: number) => new Date(Date.now() - n * 86_400_000);

  async function server(
    workspaceId: string,
    name: string,
    createdAt: Date,
    more: Partial<typeof workspaceMcpServers.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id,
      workspaceId,
      name,
      url: `https://${name}.example.com/mcp`,
      authKind: "none",
      toolDefault: "allow_all",
      tools: BIG_TOOLS,
      createdAt,
      ...more,
    });
    return id;
  }

  async function called(
    workspaceId: string,
    agentId: string,
    serverId: string,
    createdAt: Date,
    status: "accepted" | "failed" = "accepted",
  ) {
    await db.insert(receipts).values({
      id: randomUUID(),
      ownerId: workspaceId,
      operation: "call_mcp",
      targetRef: { session_id: randomUUID(), turn_id: null, request_id: null },
      status,
      result: { agent_id: agentId, workspace_server_id: serverId, tool: "x" },
      createdAt,
    });
  }

  async function setup() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "m",
        capabilities: { tools: null, mcp: null, forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
      policyPins: {},
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
    return { workspaceId, agentId, releaseId };
  }

  test("the agent's own, then its later accepted call of the last 30 days, then the oldest; other agents' and refused calls count for nothing", async () => {
    const { workspaceId, agentId, releaseId } = await setup();
    const own = await server(workspaceId, "own", day(10));
    // Called last, and registered after the one called before it.
    const recent = await server(workspaceId, "recent", day(100));
    const earlier = await server(workspaceId, "earlier", day(300));
    // Called by this agent only 40 days ago, refused yesterday, and called
    // yesterday by another agent.
    const oldest = await server(workspaceId, "oldest", day(400));
    const big = await server(workspaceId, "big", day(500), {
      tools: [{ name: "one", description: null }],
      toolsIncomplete: "too_large",
    });
    const slow = await server(workspaceId, "slow", day(600), {
      tools: [{ name: "one", description: null }],
      toolsIncomplete: "unfinished",
    });
    const small = await server(workspaceId, "small", day(1), {
      tools: [{ name: "search", description: null }],
    });
    await db.insert(agentMcpServerSettings).values({
      agentId,
      workspaceId,
      serverId: own,
      state: "on",
      stateAt: new Date(),
    });
    await called(workspaceId, agentId, recent, day(2));
    await called(workspaceId, agentId, earlier, day(5));
    await called(workspaceId, agentId, oldest, day(40));
    await called(workspaceId, agentId, oldest, day(1), "failed");
    await called(workspaceId, randomUUID(), oldest, day(1));

    const start = await captureWorkspaceMcpStart(db, releaseId, null);
    expect(start?.servers.map((entry) => entry.name)).toEqual([
      "own",
      "recent",
    ]);
    expect(start?.left_out).toEqual([
      { id: earlier, name: "earlier", tools: 9_000, reason: "session_full" },
      { id: slow, name: "slow", tools: 1, reason: "tools_unfinished" },
      { id: big, name: "big", tools: 1, reason: "server_too_large" },
      { id: oldest, name: "oldest", tools: 9_000, reason: "session_full" },
      { id: small, name: "small", tools: 1, reason: "session_full" },
    ]);
    expect(await captureWorkspaceMcpStart(db, releaseId, null)).toEqual(start);

    const tab = await createPostgresAgentWorkspaceMcpStore(db).list(
      workspaceId,
      agentId,
    );
    if (tab === null) throw new Error("the agent was not found");
    expect(
      tab.map((row) => [row.name, row.sessionLeftOut ?? null, row.toolCount]),
    ).toEqual([
      ["big", "server_too_large", 1],
      ["earlier", "session_full", 9_000],
      ["oldest", "session_full", 9_000],
      ["own", null, 9_000],
      ["recent", null, 9_000],
      ["slow", "tools_unfinished", 1],
      ["small", "session_full", 1],
    ]);
  }, 120_000);
});
