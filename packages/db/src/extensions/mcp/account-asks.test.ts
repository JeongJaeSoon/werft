import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type McpAskChoice,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray, sql } from "drizzle-orm";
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
import {
  type AccountNeedOf,
  accountAskCarriedOut,
  chooseAsBefore,
  createPostgresMcpAccountAskStore,
  dropAccountNeed,
  dropOldAccountNeeds,
  insertAccountNeed,
  openAccountAsk,
} from "./account-asks.ts";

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
      authKind: "bearer",
      toolDefault: "allow_all",
    });
    const need = { sessionId, turn: 1, serverId };
    const of: AccountNeedOf = {
      workspaceId,
      agentId,
      requesterUserId: userId,
      slack: {
        requesterSlackUserId: "U0ASKED",
        teamId: "T0TEAM",
        channelId: "C0ROOM",
        threadTs: "1700.0001",
      },
    };
    return { need, of, workspaceId, agentId, sessionId, serverId, userId };
  }

  const rowsOf = (sessionId: string) =>
    db
      .select()
      .from(mcpAccountAsks)
      .where(eq(mcpAccountAsks.sessionId, sessionId));

  /** What a turn needs, kept. */
  async function needed(made: Awaited<ReturnType<typeof world>>) {
    await insertAccountNeed(db, made.need, made.of);
    const [row] = await rowsOf(made.sessionId);
    if (row === undefined) throw new Error("no need was kept");
    return row.id;
  }

  /** The need, asked with these buttons. */
  async function asked(
    made: Awaited<ReturnType<typeof world>>,
    offered: readonly McpAskChoice[] = ["allow", "decline"],
  ) {
    const id = await needed(made);
    expect(await openAccountAsk(db, id, offered)).toBe(true);
    return id;
  }

  test("a need is kept once for a turn and server, offers nothing and takes no press", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const made = await world();
    const id = await needed(made);
    await insertAccountNeed(db, made.need, made.of);
    expect(await rowsOf(made.sessionId)).toMatchObject([
      { id, state: "needed", offered: [] },
    ]);
    expect((await store.forPress(id))?.standing).toBe("expired");
    expect(await store.choose({ id, choice: "allow" })).toBe(false);
  });

  test("nothing is kept for a server that takes no person's account, or is another workspace's", async () => {
    const made = await world();
    const other = await world();
    await insertAccountNeed(
      db,
      { ...made.need, serverId: other.serverId },
      made.of,
    );
    for (const set of [
      { connectionLayers: ["workspace" as const, "agent" as const] },
      { connectionLayers: null, authKind: "none" as const },
    ]) {
      await db
        .update(workspaceMcpServers)
        .set(set)
        .where(eq(workspaceMcpServers.id, made.serverId));
      await insertAccountNeed(db, made.need, made.of);
    }
    expect(await rowsOf(made.sessionId)).toEqual([]);
  });

  test("a need turns into a question, a choice made before, or nothing, once", async () => {
    const opened = await asked(await world());
    expect(await openAccountAsk(db, opened, ["allow"])).toBe(false);
    expect(await chooseAsBefore(db, opened, "allow")).toBe(false);
    await dropAccountNeed(db, opened);

    const before = await world();
    const again = await needed(before);
    expect(await chooseAsBefore(db, again, "review")).toBe(true);
    expect(await rowsOf(before.sessionId)).toMatchObject([
      { state: "chosen", chosen: "review", carriedOutAt: null },
    ]);

    const none = await world();
    const dropped = await needed(none);
    await dropAccountNeed(db, dropped);
    expect(await openAccountAsk(db, dropped, ["allow"])).toBe(false);
    expect(await rowsOf(none.sessionId)).toMatchObject([{ state: "dropped" }]);

    const store = createPostgresMcpAccountAskStore(db);
    expect((await store.forPress(opened))?.standing).toBe("open");
  });

  test("a need nobody could be asked about for a day is dropped, a newer one and a question stay", async () => {
    const [old, fresh, open] = [await world(), await world(), await world()];
    const oldId = await needed(old);
    await needed(fresh);
    const openId = await asked(open);
    for (const id of [oldId, openId]) {
      await db
        .update(mcpAccountAsks)
        .set({
          openedAt: sql`clock_timestamp() - interval '2 days'`,
          expiresAt: sql`clock_timestamp() - interval '1 second'`,
        })
        .where(eq(mcpAccountAsks.id, id));
    }
    await dropOldAccountNeeds(db);
    expect(await rowsOf(old.sessionId)).toMatchObject([{ state: "dropped" }]);
    expect(await rowsOf(fresh.sessionId)).toMatchObject([{ state: "needed" }]);
    expect(await rowsOf(open.sessionId)).toMatchObject([{ state: "open" }]);
  });

  test("what was chosen is marked done once, and an unanswered question never", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const made = await world();
    const id = await asked(made);
    await accountAskCarriedOut(db, id);
    expect((await rowsOf(made.sessionId))[0]?.carriedOutAt).toBeNull();
    await store.choose({ id, choice: "allow" });
    await accountAskCarriedOut(db, id);
    const done = (await rowsOf(made.sessionId))[0]?.carriedOutAt;
    expect(done).toBeInstanceOf(Date);
    await accountAskCarriedOut(db, id);
    expect((await rowsOf(made.sessionId))[0]?.carriedOutAt).toEqual(
      done ?? null,
    );
  });

  test("a question opens for a day, offers what it was given, and reads its turn's requester", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const made = await world();
    const { workspaceId, agentId, userId } = made;
    const id = await asked(made, ["allow", "review", "decline"]);

    expect(await store.forPress(id)).toEqual({
      workspaceId: parseWorkspaceId(workspaceId),
      agentId: parseAgentId(agentId),
      serverName: "linear",
      requesterUserId: parseUserId(userId),
      slack: made.of.slack,
      offered: ["allow", "review", "decline"],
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

  test("a turn a key asked has no person as its requester", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const read = await store.forPress(await asked(await world("key")));
    expect(read?.turnRequesterUserId).toBeNull();
  });

  test("a choice is taken once; a second, or one the card did not offer, is not", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const made = await world();
    const id = await asked(made);

    expect(await store.choose({ id, choice: "review" })).toBe(false);
    expect((await store.forPress(id))?.standing).toBe("open");
    expect(await store.choose({ id, choice: "allow" })).toBe(true);
    expect(await store.choose({ id, choice: "decline" })).toBe(false);
    expect((await store.forPress(id))?.standing).toBe("chosen");
    expect(await rowsOf(made.sessionId)).toMatchObject([
      { chosen: "allow", chosenAt: expect.any(Date), carriedOutAt: null },
    ]);
  });

  test("past its day by the database's clock, one that waits for an account takes no choice, and one to use it still does", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const waits = await asked(await world(), ["decline"]);
    const asks = await asked(await world());
    await db
      .update(mcpAccountAsks)
      .set({
        openedAt: sql`clock_timestamp() - interval '2 days'`,
        expiresAt: sql`clock_timestamp() - interval '1 second'`,
      })
      .where(inArray(mcpAccountAsks.id, [waits, asks]));

    expect((await store.forPress(waits))?.standing).toBe("expired");
    expect(await store.choose({ id: waits, choice: "decline" })).toBe(false);
    expect((await store.forPress(waits))?.standing).toBe("expired");
    expect((await store.forPress(asks))?.standing).toBe("open");
    expect(await store.choose({ id: asks, choice: "allow" })).toBe(true);
  });

  test("the table refuses an offer outside its choices, an empty one, and a choice the state does not say", async () => {
    const id = await needed(await world());
    await expect(
      openAccountAsk(db, id, ["workspace" as never]),
    ).rejects.toThrow();
    await expect(openAccountAsk(db, id, [])).rejects.toThrow();
    expect(await openAccountAsk(db, id, ["allow"])).toBe(true);
    await expect(
      db
        .update(mcpAccountAsks)
        .set({ state: "chosen" })
        .where(eq(mcpAccountAsks.id, id))
        .execute(),
    ).rejects.toThrow();
    const other = await world();
    const { slack, ...of } = other.of;
    if (slack === null) throw new Error("not of Slack");
    await expect(
      insertAccountNeed(db, other.need, {
        ...of,
        slack: { ...slack, channelId: "<!channel>" },
      }),
    ).rejects.toThrow();
    // Of Slack whole, or of the web with none of it.
    await expect(
      insertAccountNeed(db, other.need, {
        ...of,
        slack: { ...slack, threadTs: null as never },
      }),
    ).rejects.toThrow();
    expect(
      await insertAccountNeed(db, other.need, { ...of, slack: null }),
    ).toBe(true);
  });

  test("a question goes with its server, and with its session", async () => {
    const store = createPostgresMcpAccountAskStore(db);
    const first = await world();
    const byServer = await asked(first);
    await db
      .delete(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, first.serverId));
    expect(await store.forPress(byServer)).toBeNull();

    const second = await world();
    await asked(second);
    await db.delete(turns).where(eq(turns.sessionId, second.sessionId));
    await db.delete(sessions).where(eq(sessions.id, second.sessionId));
    expect(await rowsOf(second.sessionId)).toEqual([]);
  });
});
