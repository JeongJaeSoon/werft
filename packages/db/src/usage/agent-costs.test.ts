import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationCallState } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, agents, sessions, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// The agent list's 30-day cost: each agent's sessions and conversation calls
// from the window's first instant, as the usage breakdown by agent adds them.
describe("agent costs since a day", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const elsewhere = randomUUID();
  const busy = randomUUID();
  const free = randomUUID();
  const quiet = randomUUID();
  const talker = randomUUID();
  const gone = randomUUID();
  const foreign = randomUUID();
  const since = new Date("2026-11-18T00:00:00.000Z");
  const reader = () => createPostgresUsageReader(db);
  const costs = async (ids: readonly string[], owner = ws) =>
    Object.fromEntries(await reader().agentCosts(owner, ids, since));

  async function session(agentId: string, at: string, cost: number) {
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId: randomUUID(),
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
    });
    const [owner] = await db
      .select({ workspaceId: agents.workspaceId })
      .from(agents)
      .where(eq(agents.id, agentId));
    await db.insert(sessions).values({
      id: randomUUID(),
      ownerId: owner?.workspaceId as string,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      costUsd: cost,
      createdAt: new Date(at),
    });
  }

  // A conversation call outside any conversation (no class).
  async function call(c: {
    agent: string;
    workspace?: string;
    at: string;
    state: ConversationCallState;
    cost?: number;
  }) {
    const bound = ["in_flight", "settled", "resolved"].includes(c.state);
    const ended = ["settled", "resolved", "released"].includes(c.state);
    const settled = c.state === "settled";
    const at = new Date(c.at).toISOString();
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
        tokens, created_at, started_at, ended_at)
      VALUES (${randomUUID()}, ${c.workspace ?? ws}, ${c.agent},
        convert_to(${randomUUID()}, 'UTF8'), 'none', NULL, 'conn',
        '/v1/messages', 'model', 100, 1000, ${c.state},
        ${bound ? randomUUID() : null},
        ${at}::timestamptz + interval '1 minute',
        ${settled ? sql`'{}'::jsonb` : null}, ${settled ? (c.cost ?? 0) : null},
        ${settled ? 10 : null}, ${at}::timestamptz,
        ${bound ? at : null}::timestamptz, ${ended ? at : null}::timestamptz)`);
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Sessions, releases and calls stand alone here: no foreign keys or
    // triggers.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    for (const [id, agentIds] of [
      [ws, [busy, free, quiet, talker, gone]],
      [elsewhere, [foreign]],
    ] as const) {
      await db
        .insert(workspaces)
        .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
      for (const agentId of agentIds) {
        await fixtureAgent(db, {
          id: agentId,
          workspaceId: id,
          managingTeamId: await fixtureTeam(db, id),
          slug: `a-${agentId.slice(0, 8)}`,
          name: `agent ${agentId.slice(0, 8)}`,
        });
      }
    }
    // busy: a session the instant before the window, one at its first
    // instant, one a millionth of a dollar later; a call in the window,
    // one before it, one released and one still in flight.
    await session(busy, "2026-11-17T23:59:59.999Z", 40);
    await session(busy, "2026-11-18T00:00:00.000Z", 1.25);
    await session(busy, "2026-12-17T08:00:00.000Z", 0.000001);
    await call({
      agent: busy,
      at: "2026-11-18T01:00:00.000Z",
      state: "settled",
      cost: 0.5,
    });
    await call({
      agent: busy,
      at: "2026-11-17T23:00:00.000Z",
      state: "settled",
      cost: 2,
    });
    await call({ agent: busy, at: "2026-11-20T00:00:00Z", state: "released" });
    await call({ agent: busy, at: "2026-11-20T00:00:00Z", state: "in_flight" });
    // free: spent nothing in the window.
    await session(free, "2026-12-01T00:00:00.000Z", 0);
    // talker: conversation calls only, no session.
    await call({
      agent: talker,
      at: "2026-12-10T00:00:00Z",
      state: "settled",
      cost: 0.75,
    });
    // quiet: no session and no call. gone: deleted with spend in the window.
    await session(gone, "2026-12-01T00:00:00.000Z", 3);
    await db
      .update(agents)
      .set({
        status: "archived",
        deletedAt: new Date("2026-12-02T00:00:00.000Z"),
        deletedBy: randomUUID(),
      })
      .where(eq(agents.id, gone));
    // foreign: another workspace's agent with spend in the window.
    await session(foreign, "2026-12-01T00:00:00.000Z", 9);
    await call({
      agent: foreign,
      workspace: elsewhere,
      at: "2026-12-01T00:00:00Z",
      state: "settled",
      cost: 9,
    });
  });

  afterAll(async () => {
    await client.close();
  });

  test("adds the sessions from the window's first instant and the settled calls in it, in millionths", async () => {
    expect(await costs([busy])).toEqual({ [busy]: 1_750_001 });
  });

  test("an agent that spent nothing, and one with no session or call, read 0", async () => {
    expect(await costs([free, quiet])).toEqual({ [free]: 0, [quiet]: 0 });
  });

  test("an agent with conversation calls and no session reads the calls' cost", async () => {
    expect(await costs([talker])).toEqual({ [talker]: 750_000 });
  });

  test("a deleted agent, another workspace's and an id of no agent are left out", async () => {
    expect(await costs([gone, foreign, randomUUID(), quiet])).toEqual({
      [quiet]: 0,
    });
    expect(await costs([foreign], elsewhere)).toEqual({
      [foreign]: 18_000_000,
    });
  });

  test("the agents come back in the order asked", async () => {
    const asked = [quiet, busy, free];
    expect([...(await reader().agentCosts(ws, asked, since)).keys()]).toEqual(
      asked,
    );
  });

  test("no ids read nothing", async () => {
    expect(await costs([])).toEqual({});
  });
});
