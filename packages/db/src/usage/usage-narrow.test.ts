import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UsageNarrow, UsageSummaryFilter } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  providerUsage,
  sessionModelUsage,
  sessions,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// A read narrowed to a team or an agent keeps the sessions and the
// conversation calls of the workspace's agents it names, the team being the
// agent's managing team; any other workspace's ids keep nothing.
describe("usage reads narrowed to a team or an agent", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const elsewhere = randomUUID();
  const me = randomUUID();
  const other = randomUUID();
  const teamX = randomUUID();
  const teamY = randomUUID();
  const teamZ = randomUUID();
  const a1 = randomUUID();
  const a2 = randomUUID();
  const a3 = randomUUID();
  const c1 = randomUUID();
  let inTeam: string;
  let outOfTeam: string;
  let elsewhereSession: string;
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };
  const at = "2026-10-20T09:00:00.000Z";
  const micro = (usd: string) => Math.round(Number(usd) * 1e6);
  const installation: UsageSummaryFilter = { kind: "installation" };
  const narrowed = (narrow: Omit<UsageNarrow, "ownerId">) =>
    ({ kind: "installation", narrow: { ownerId: ws, ...narrow } }) as const;
  const reader = () => createPostgresUsageReader(db);

  async function session(c: {
    agentId: string;
    owner: string;
    by: string;
    cost: number;
  }) {
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId: c.agentId,
      versionId: randomUUID(),
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
    });
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: c.owner,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      createdByUserId: c.by,
      costUsd: c.cost,
      createdAt: new Date(at),
    });
    await db.insert(sessionModelUsage).values({
      sessionId: id,
      model: "claude-sonnet-5",
      sessionCreatedAt: new Date(at),
      agentId: c.agentId,
      inputTokens: c.cost * 100,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: c.cost,
    });
    return id;
  }

  // A provider call of a session, marked as of unknown price or set to
  // nothing by the operator.
  async function marked(
    sessionId: string,
    mark: "priceUnknown" | "adminZeroed",
    tokens: number,
  ) {
    await db.insert(providerUsage).values({
      exchangeId: randomUUID(),
      sessionId,
      attemptId: `att-${randomUUID()}`,
      model: "claude-sonnet-5",
      inputTokens: tokens,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      estimated: false,
      costUsd: 0,
      pricedBy: mark === "priceUnknown" ? "unknown" : "table",
      [mark]: true,
    });
  }

  // A settled call a person asked for, from an image before the class was
  // recorded.
  async function call(c: { agentId: string; workspace: string; cost: number }) {
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
        tokens, created_at, started_at, ended_at)
      VALUES (${randomUUID()}, ${c.workspace}, ${c.agentId},
        convert_to(${randomUUID()}, 'UTF8'), 'user', ${me}, 'conn',
        '/v1/messages', 'model', 100, 1000, 'settled', ${randomUUID()},
        ${at}::timestamptz + interval '1 minute', '{}'::jsonb, ${c.cost}, 10,
        ${at}::timestamptz, ${at}::timestamptz, ${at}::timestamptz)`);
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Sessions, releases and calls stand alone here: no foreign keys or
    // triggers.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    for (const [id, workspaceId, managingTeamId] of [
      [a1, ws, teamX],
      [a2, ws, teamX],
      [a3, ws, teamY],
      [c1, elsewhere, teamZ],
    ] as const) {
      await fixtureAgent(db, {
        id,
        workspaceId,
        managingTeamId,
        slug: `a-${id.slice(0, 8)}`,
        name: `agent ${id.slice(0, 8)}`,
      });
    }
    inTeam = await session({ agentId: a1, owner: ws, by: me, cost: 1 });
    await session({ agentId: a1, owner: ws, by: other, cost: 2 });
    await session({ agentId: a2, owner: ws, by: me, cost: 4 });
    outOfTeam = await session({ agentId: a3, owner: ws, by: me, cost: 8 });
    elsewhereSession = await session({
      agentId: c1,
      owner: elsewhere,
      by: me,
      cost: 16,
    });
    await call({ agentId: a1, workspace: ws, cost: 0.1 });
    await call({ agentId: a2, workspace: ws, cost: 0.2 });
    await call({ agentId: a3, workspace: ws, cost: 0.4 });
    await call({ agentId: c1, workspace: elsewhere, cost: 0.8 });
  });

  afterAll(async () => {
    await client.close();
  });

  test("a team's figures are its agents' rows added up, the conversation calls too", async () => {
    const all = await reader().usageBreakdown(installation, period, "agent");
    const teamRows = all.rows.filter((row) => row.key === a1 || row.key === a2);
    expect(teamRows).toHaveLength(2);
    const rowsCost = teamRows.reduce((sum, row) => sum + micro(row.costUsd), 0);
    const rowsTalk = teamRows.reduce(
      (sum, row) => sum + micro(row.conversation?.costUsd ?? "0"),
      0,
    );
    expect([rowsCost, rowsTalk]).toEqual([7_000_000, 300_000]);

    const team = narrowed({ teamId: teamX });
    const byAgent = await reader().usageBreakdown(team, period, "agent");
    expect(micro(byAgent.totals.costUsd)).toBe(rowsCost);
    expect(micro(byAgent.totals.conversation?.costUsd ?? "")).toBe(rowsTalk);
    expect(byAgent.totals.sessionCount).toBe(3);
    expect(byAgent.rows.map((row) => row.key)).toEqual([a2, a1]);

    const byModel = await reader().usageBreakdown(team, period, "model");
    expect(micro(byModel.totals.costUsd)).toBe(rowsCost);
    expect(byModel.totals.inputTokens).toBe(700);

    const summary = await reader().usageSummary(team, period);
    expect([summary.sessionCount, micro(summary.costUsd)]).toEqual([
      3,
      rowsCost,
    ]);

    const series = await reader().usageSeries(team, period, "day");
    expect(
      series.buckets.reduce((sum, day) => sum + micro(day.costUsd), 0),
    ).toBe(rowsCost);
    expect(
      series.buckets.reduce(
        (sum, day) => sum + micro(day.conversationCostUsd),
        0,
      ),
    ).toBe(rowsTalk);

    const people = await reader().usagePeople(
      { ownerId: ws, teamId: teamX },
      period,
    );
    expect(micro(people.totals.costUsd)).toBe(rowsTalk);

    const outcomes = await reader().usageOutcomes(team, period);
    expect([outcomes.sessionCount, micro(outcomes.costUsd)]).toEqual([
      3,
      rowsCost,
    ]);
    const groups = await reader().usageSummaryGroups(team, period, "agent");
    expect(groups.groups.map((group) => group.id)).toEqual([a2, a1]);
  });

  test("another workspace's team or agent reads nothing, even for the installation reader", async () => {
    const all = await reader().usageBreakdown(installation, period, "agent");
    expect(all.rows.map((row) => row.key)).toContain(c1);
    for (const narrow of [{ teamId: teamZ }, { agentId: c1 }]) {
      await expectNothing(narrowed(narrow), { ownerId: ws, ...narrow });
    }
  });

  test("a team with an agent outside it reads nothing", async () => {
    await expectNothing(narrowed({ teamId: teamX, agentId: a3 }), {
      ownerId: ws,
      teamId: teamX,
      agentId: a3,
    });
  });

  test("a person's own sessions and calls narrow to one agent", async () => {
    const mine: UsageSummaryFilter = {
      kind: "user",
      ownerId: ws,
      userId: me,
      narrow: { ownerId: ws, agentId: a1 },
    };
    const summary = await reader().usageSummary(mine, period);
    expect([summary.sessionCount, micro(summary.costUsd)]).toEqual([
      1, 1_000_000,
    ]);
    const series = await reader().usageSeries(mine, period, "day");
    expect(
      series.buckets.reduce(
        (sum, day) => sum + micro(day.conversationCostUsd),
        0,
      ),
    ).toBe(100_000);
  });

  // The marked calls of a session outside the team, or of another workspace,
  // add nothing to the team's figures, though the installation's count them.
  test("a narrowed summary's unknown-price and admin-zeroed calls are its own sessions'", async () => {
    for (const [sessionId, tokens] of [
      [inTeam, 1],
      [outOfTeam, 10],
      [elsewhereSession, 100],
    ] as const) {
      await marked(sessionId, "priceUnknown", tokens);
      await marked(sessionId, "adminZeroed", tokens * 1000);
    }
    const read = async (filter: UsageSummaryFilter) => {
      const of = { filter, period };
      const unknown = await reader().unknownPriceUsage(of);
      const zeroed = await reader().adminZeroedUsage(of);
      return [
        unknown.callCount,
        unknown.tokens,
        zeroed.callCount,
        zeroed.tokens,
      ];
    };
    expect(await read(installation)).toEqual([3, 111, 3, 111_000]);
    expect(await read(narrowed({ teamId: teamX }))).toEqual([1, 1, 1, 1000]);
    expect(await read(narrowed({ agentId: a3 }))).toEqual([1, 10, 1, 10_000]);
  });

  async function expectNothing(filter: UsageSummaryFilter, reach: UsageNarrow) {
    const summary = await reader().usageSummary(filter, period);
    expect([summary.sessionCount, micro(summary.costUsd)]).toEqual([0, 0]);
    const breakdown = await reader().usageBreakdown(filter, period, "agent");
    expect(breakdown.rows).toEqual([]);
    expect(breakdown.totals.conversation?.callCount).toBe(0);
    const byModel = await reader().usageBreakdown(filter, period, "model");
    expect([byModel.rows, byModel.totals.inputTokens]).toEqual([[], 0]);
    const series = await reader().usageSeries(filter, period, "day");
    expect(
      series.buckets.every(
        (day) => day.sessionCount === 0 && micro(day.conversationCostUsd) === 0,
      ),
    ).toBe(true);
    const people = await reader().usagePeople(reach, period);
    expect([people.people, people.totals.callCount]).toEqual([[], 0]);
  }
});
