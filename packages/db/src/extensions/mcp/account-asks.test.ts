import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseSessionId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import type { McpAccountAskOpen } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentReleases,
  agentVersions,
  mcpAccountAsks,
  sessions,
  turns,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "../../testing/spec-pins.ts";
import { createPostgresMcpAccountAskStore } from "./account-asks.ts";

describe("MCP account questions as the database keeps them", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  /** A session's first turn, asked by `requester` (a person) or by a key. */
  async function world(requester: "person" | "key" = "person") {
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
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      workspaceId,
      agentReleaseId: releaseId,
      ...sessionPinColumns(),
    });
    const userId = randomUUID();
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "turn 1",
      status: "completed",
      requesterKind: requester === "person" ? "user" : "api_key",
      requesterId: requester === "person" ? userId : randomUUID(),
    });
    const serverId = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id: serverId,
      workspaceId,
      name: "linear",
      url: "https://linear.example.com/mcp",
      authKind: "none",
      toolDefault: "allow_all",
    });
    const ask: McpAccountAskOpen = {
      workspaceId: parseWorkspaceId(workspaceId),
      agentId: parseAgentId(agentId),
      serverId,
      sessionId: parseSessionId(sessionId),
      turn: 1,
      requesterUserId: parseUserId(userId),
      requesterSlackUserId: "U0ASKED",
      slack: { teamId: "T0TEAM", channelId: "C0ROOM", threadTs: "1700.0001" },
      offered: ["agent", "decline"],
    };
    return { ask, workspaceId, agentId, sessionId, serverId, userId };
  }

  test("a question opens for a day, offers what it was given, and reads its turn's requester", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask, workspaceId, agentId, userId } = await world();
    const id = await store.open(ask);

    expect(await store.forPress(id)).toEqual({
      workspaceId: parseWorkspaceId(workspaceId),
      agentId: parseAgentId(agentId),
      requesterUserId: parseUserId(userId),
      requesterSlackUserId: "U0ASKED",
      slack: { teamId: "T0TEAM", channelId: "C0ROOM", threadTs: "1700.0001" },
      offered: ["agent", "decline"],
      turnRequesterUserId: parseUserId(userId),
      standing: "open",
    });
    const [row] = await db
      .select({
        hours: sql<string>`(extract(epoch from ${mcpAccountAsks.expiresAt} - ${mcpAccountAsks.openedAt}) / 3600)::int::text`,
        state: mcpAccountAsks.state,
      })
      .from(mcpAccountAsks)
      .where(eq(mcpAccountAsks.id, id));
    expect(row).toEqual({ hours: "24", state: "open" });
    expect(await store.forPress(randomUUID())).toBeNull();
  });

  test("a question is not opened for a turn its session does not have", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask, sessionId } = await world();
    await expect(store.open({ ...ask, turn: 2 })).rejects.toThrow(
      /has no turn 2/,
    );
    const rows = await db
      .select({ id: mcpAccountAsks.id })
      .from(mcpAccountAsks)
      .where(eq(mcpAccountAsks.sessionId, sessionId));
    expect(rows).toEqual([]);
  });

  test("a question is not opened for a turn only another session has", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask } = await world();
    const other = await world();
    await db.insert(turns).values({
      sessionId: other.sessionId,
      sequence: 2,
      message: "turn 2",
      status: "completed",
      requesterKind: "user",
      requesterId: other.userId,
    });
    await expect(store.open({ ...ask, turn: 2 })).rejects.toThrow(
      /has no turn 2/,
    );
  });

  test("a turn a key asked has no person as its requester", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask } = await world("key");
    const read = await store.forPress(await store.open(ask));
    expect(read?.turnRequesterUserId).toBeNull();
  });

  test("a choice is taken once; a second, or one the card did not offer, is not", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask } = await world();
    const id = await store.open(ask);

    expect(
      await store.choose({ id, choice: "personal", remember: false }),
    ).toBe(false);
    expect((await store.forPress(id))?.standing).toBe("open");
    expect(await store.choose({ id, choice: "agent", remember: true })).toBe(
      true,
    );
    expect(await store.choose({ id, choice: "decline", remember: false })).toBe(
      false,
    );
    expect((await store.forPress(id))?.standing).toBe("chosen");
    const [row] = await db
      .select({
        chosen: mcpAccountAsks.chosen,
        remember: mcpAccountAsks.remember,
        at: sql<boolean>`${mcpAccountAsks.chosenAt} IS NOT NULL`,
      })
      .from(mcpAccountAsks)
      .where(eq(mcpAccountAsks.id, id));
    expect(row).toEqual({ chosen: "agent", remember: true, at: true });
  });

  test("a channel card offering allow, review and decline keeps them and takes review", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask } = await world();
    const id = await store.open({
      ...ask,
      offered: ["agent", "allow", "review", "decline"],
    });
    expect((await store.forPress(id))?.offered).toEqual([
      "agent",
      "allow",
      "review",
      "decline",
    ]);
    expect(await store.choose({ id, choice: "review", remember: false })).toBe(
      true,
    );
    const [row] = await db
      .select({ chosen: mcpAccountAsks.chosen })
      .from(mcpAccountAsks)
      .where(eq(mcpAccountAsks.id, id));
    expect(row).toEqual({ chosen: "review" });
  });

  test("a question past its time reads expired by the database's clock and takes no choice", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask } = await world();
    const id = await store.open(ask);
    await db
      .update(mcpAccountAsks)
      .set({
        openedAt: sql`clock_timestamp() - interval '2 days'`,
        expiresAt: sql`clock_timestamp() - interval '1 second'`,
      })
      .where(eq(mcpAccountAsks.id, id));

    expect((await store.forPress(id))?.standing).toBe("expired");
    expect(await store.choose({ id, choice: "agent", remember: false })).toBe(
      false,
    );
    expect((await store.forPress(id))?.standing).toBe("expired");
  });

  test("the table refuses an offer outside its choices, an empty one, and a choice the state does not say", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const { ask } = await world();
    await expect(
      store.open({ ...ask, offered: ["workspace" as never] }),
    ).rejects.toThrow();
    await expect(store.open({ ...ask, offered: [] })).rejects.toThrow();
    const id = await store.open(ask);
    await expect(
      db
        .update(mcpAccountAsks)
        .set({ state: "chosen" })
        .where(eq(mcpAccountAsks.id, id))
        .execute(),
    ).rejects.toThrow();
    await expect(
      store.open({
        ...ask,
        slack: { ...ask.slack, channelId: "<!channel>" },
      }),
    ).rejects.toThrow();
  });

  test("a question goes with its server, and with its session", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const first = await world();
    const byServer = await store.open(first.ask);
    await db
      .delete(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, first.serverId));
    expect(await store.forPress(byServer)).toBeNull();

    const second = await world();
    const bySession = await store.open(second.ask);
    await db.delete(turns).where(eq(turns.sessionId, second.sessionId));
    await db.delete(sessions).where(eq(sessions.id, second.sessionId));
    const [left] = await db
      .select({ n: sql<string>`count(*)::text` })
      .from(mcpAccountAsks)
      .where(eq(mcpAccountAsks.id, bySession));
    expect(left).toEqual({ n: "0" });
  });
});
