import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  scopesForRole,
  type UsageBreakdownBy,
  type UsageBreakdownResponse,
  usageBreakdownQuerySchema,
  usageBreakdownResponseSchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createUsageService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  memberTeams,
  providerUsage,
  sessionModelUsage,
  sessions,
  users,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// The breakdown by person and by team beside the one by agent, and what
// `limit` and `q` make of each: the first rows, the rest summed, and a name
// found past the first rows.
describe("usage breakdown by person and team, its first rows and the rest", () => {
  let client: PGlite;
  let db: Database;
  // Obviously fake ids: a failed assertion prints them, and random ones read
  // as leaked secrets.
  let lastId = 0;
  const fakeId = () =>
    `00000000-0000-4000-8000-${String(++lastId).padStart(12, "0")}`;
  const ws = fakeId();
  const elsewhere = fakeId();
  const count = 12;
  const agentIds = Array.from({ length: count }, fakeId);
  const teamIds = Array.from({ length: count }, fakeId);
  const userIds = Array.from({ length: count }, fakeId);
  const stranger = {
    agent: fakeId(),
    team: fakeId(),
    user: fakeId(),
  };
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };
  const day = "2026-10-20T09:00:00Z";
  const pad = (i: number) => String(i + 1).padStart(2, "0");
  const micro = (usd: string | null | undefined) =>
    Math.round(Number(usd ?? 0) * 1e6);

  const service = () =>
    createUsageService({
      authorization: createAuthorizationPolicy(),
      reader: createPostgresUsageReader(db),
      limits: {
        executionSeats: { seats: 1, basis: "configured" },
        storageLimitBytes: 1e15,
        maxTurnSeconds: 60,
        sessionCostLimitUsd: 1,
        sessionTokenLimit: null,
        providerMaxRetries: 0,
      },
    });

  const person = (id: string, workspace: string, role: WorkspaceRole) =>
    callerFor(
      {
        kind: "user",
        id,
        workspace_id: workspace,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      fakeId(),
    );

  async function breakdown(
    by: UsageBreakdownBy,
    extra: { limit?: string; q?: string } = {},
    caller = person(userIds[0] as string, ws, "owner"),
    scope: "installation" | "me" = "installation",
  ): Promise<UsageBreakdownResponse> {
    return usageBreakdownResponseSchema.parse(
      await service().getUsageBreakdown(
        caller,
        usageBreakdownQuerySchema.parse({
          scope,
          since: period.since.toISOString(),
          until: period.until.toISOString(),
          by,
          ...extra,
        }),
      ),
    );
  }

  async function session(c: {
    owner: string;
    agent: string | null;
    user: string | null;
    cost: number;
    models: [model: string, tokens: number, cost: number][];
  }) {
    let releaseId: string | null = null;
    if (c.agent !== null) {
      releaseId = `rel-${fakeId()}`;
      await db.insert(agentReleases).values({
        id: releaseId,
        agentId: c.agent,
        versionId: fakeId(),
        cardSha256: "a".repeat(64),
        connectionId: TEST_CONNECTION_ID,
        ...releaseSpecColumns(),
        runtimeConfigSnapshot: {},
        effectiveTools: { tools: [], mcp: [] },
      });
    }
    const id = fakeId();
    await db.insert(sessions).values({
      id,
      ownerId: c.owner,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      createdByUserId: c.user,
      costUsd: c.cost,
      createdAt: new Date(day),
    });
    for (const [model, tokens, cost] of c.models) {
      await db.insert(sessionModelUsage).values({
        sessionId: id,
        model,
        sessionCreatedAt: new Date(day),
        agentId: c.agent,
        inputTokens: tokens,
        outputTokens: 1,
        cacheReadInputTokens: 2,
        cacheCreationInputTokens: 3,
        costUsd: cost,
      });
    }
    return id;
  }

  // A session's proxy call to a model with no price; its four token columns
  // add up to four times `tokens`.
  async function unpricedCall(sessionId: string, tokens: number) {
    await db.insert(providerUsage).values({
      exchangeId: fakeId(),
      sessionId,
      attemptId: `att-${fakeId()}`,
      model: "model-shared",
      inputTokens: tokens,
      outputTokens: tokens,
      cacheCreationInputTokens: tokens,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: tokens,
      estimated: false,
      costUsd: 0,
      pricedBy: "unknown",
      priceUnknown: true,
    });
  }

  // A settled call with no class: its cost counts as `other`.
  async function call(c: {
    workspace: string;
    agent: string;
    by: string | null;
    cost: number;
    unpriced?: boolean;
  }) {
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
        tokens, created_at, started_at, ended_at, reserve_priced_by)
      VALUES (${fakeId()}, ${c.workspace}, ${c.agent},
        convert_to(${fakeId()}, 'UTF8'), ${c.by ? "user" : "none"},
        ${c.by}, 'conn', '/v1/messages', 'model', 100, 1000, 'settled',
        ${fakeId()},${day}::timestamptz + interval '1 minute', '{}'::jsonb,
        ${c.cost}, 10, ${day}::timestamptz, ${day}::timestamptz,
        ${day}::timestamptz, ${c.unpriced ? "unknown" : null})`);
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Sessions, releases and calls stand alone here: no foreign keys or
    // triggers.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    for (let i = 0; i < count; i++) {
      const [agentId, teamId, userId] = [
        agentIds[i] as string,
        teamIds[i] as string,
        userIds[i] as string,
      ];
      await db
        .insert(memberTeams)
        .values({ id: teamId, workspaceId: ws, name: `Team ${pad(i)}` });
      await db.insert(users).values({
        id: userId,
        email: `p-${userId}@example.test`,
        displayName: `Person ${pad(i)}`,
      });
      await fixtureAgent(db, {
        id: agentId,
        workspaceId: ws,
        managingTeamId: teamId,
        slug: `a-${agentId.slice(-8)}`,
        name: `Agent ${pad(i)}`,
      });
      // Six decimals each, so the sums carry past the cents. The second has no
      // known cost at all.
      const cost = i === 1 ? 0 : 0.333333 * (i + 1);
      const models: [string, number, number][] = [
        ["model-shared", 10 * (i + 1), cost],
      ];
      if (i < 3) {
        models.push([`model-own-${pad(i)}`, 5, i === 1 ? 0 : 0.000001]);
      }
      const sessionId = await session({
        owner: ws,
        agent: agentId,
        user: userId,
        cost,
        models,
      });
      // Both sort past the first ten rows.
      if (i < 2) await unpricedCall(sessionId, i === 0 ? 7 : 100);
      await call({
        workspace: ws,
        agent: agentId,
        by: userId,
        cost: 0.010001 * (i + 1),
        // On both sides of the first ten rows.
        unpriced: i < 2 || i === count - 1,
      });
    }
    // No person asked: the agent's call, under no person.
    await call({
      workspace: ws,
      agent: agentIds[0] as string,
      by: null,
      cost: 0.5,
    });
    // No agent and no person: the null row of every breakdown.
    await session({
      owner: ws,
      agent: null,
      user: null,
      cost: 0.5,
      models: [],
    });
    // Another owner's person, team and agent.
    await db
      .insert(memberTeams)
      .values({ id: stranger.team, workspaceId: elsewhere, name: "Far Team" });
    await db.insert(users).values({
      id: stranger.user,
      email: `s-${stranger.user}@example.test`,
      displayName: "Far Person",
    });
    await fixtureAgent(db, {
      id: stranger.agent,
      workspaceId: elsewhere,
      managingTeamId: stranger.team,
      slug: `a-${stranger.agent.slice(-8)}`,
      name: "Far Helper",
    });
    await session({
      owner: elsewhere,
      agent: stranger.agent,
      user: stranger.user,
      cost: 7,
      models: [["model-shared", 70, 7]],
    });
    await call({
      workspace: elsewhere,
      agent: stranger.agent,
      by: stranger.user,
      cost: 0.07,
    });
  });

  afterAll(async () => {
    await client.close();
  });

  const BY_KEY = ["agent", "user", "team"] as const;

  test.each(BY_KEY)(
    "by=%s: ten rows and the rest add up to the totals in every column",
    async (by) => {
      const all = await breakdown(by);
      expect(all).not.toHaveProperty("rest");
      // Every key of the installation and the null row.
      expect(all.rows).toHaveLength(count + 2);
      const top = await breakdown(by, { limit: "10" });
      expect(top.rows).toEqual(all.rows.slice(0, 10));
      expect(top.totals).toEqual(all.totals);
      const rest = top.rest;
      if (rest === undefined) throw new Error("no rest with limit");
      expect(rest.row_count).toBe(all.rows.length - 10);
      const sum = (pick: (row: (typeof top.rows)[number]) => number) =>
        top.rows.reduce((total, row) => total + pick(row), 0);
      expect(sum((row) => row.session_count) + rest.session_count).toBe(
        top.totals.session_count,
      );
      for (const column of [
        "input_tokens",
        "output_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
        "token_count",
      ] as const) {
        expect(sum((row) => row[column]) + rest[column]).toBe(
          top.totals[column],
        );
      }
      expect(sum((row) => micro(row.cost_usd)) + micro(rest.cost_usd)).toBe(
        micro(top.totals.cost_usd),
      );
      expect(
        sum((row) => micro(row.conversation?.cost_usd)) +
          micro(rest.conversation?.cost_usd),
      ).toBe(micro(top.totals.conversation?.cost_usd));
      expect(
        sum((row) => row.conversation?.call_count ?? 0) +
          (rest.conversation?.call_count ?? 0),
      ).toBe(top.totals.conversation?.call_count ?? -1);
      const unpriced = (part: Pick<typeof rest, "conversation">) => {
        const calls = part.conversation?.unknown_price_calls;
        return [
          calls?.call_count,
          calls?.by_class.other,
          calls?.by_requester.person,
        ];
      };
      expect(unpriced(rest)).toEqual([2, 2, 2]);
      expect(unpriced(top.totals)).toEqual([3, 3, 3]);
    },
  );

  test.each(BY_KEY)(
    "by=%s: q finds the eleventh name past the first ten",
    async (by) => {
      const all = await breakdown(by);
      const eleventh = all.rows[10];
      if (!eleventh?.label) throw new Error("no named eleventh row");
      const found = await breakdown(by, {
        limit: "10",
        q: eleventh.label.slice(-6).toUpperCase(),
      });
      expect(found.rows).toEqual([eleventh]);
      expect(found.rest?.row_count).toBe(0);
      expect(found.totals).toEqual(all.totals);
    },
  );

  test.each([
    ["user", userIds],
    ["team", teamIds],
  ] as const)(
    "by=%s: calls of unknown price stay on their row, and in the rest past it",
    async (by, ids) => {
      const all = await breakdown(by);
      const row = (i: number) => all.rows.find((found) => found.key === ids[i]);
      expect(row(0)).toMatchObject({
        cost_usd: "0.333333",
        unknown_price: { call_count: 1, token_count: 28 },
      });
      expect(row(1)).toMatchObject({
        cost_usd: null,
        unknown_price: { call_count: 1, token_count: 400 },
      });
      expect(all.totals.unknown_price).toEqual({
        call_count: 2,
        token_count: 428,
      });
      const top = await breakdown(by, { limit: "10" });
      for (const column of ["call_count", "token_count"] as const) {
        expect(
          top.rows.reduce(
            (sum, found) => sum + (found.unknown_price?.[column] ?? 0),
            0,
          ) + (top.rest?.unknown_price?.[column] ?? 0),
        ).toBe(top.totals.unknown_price?.[column] ?? -1);
      }
    },
  );

  test("by=user and by=team name the person and the agent's team", async () => {
    const [byUser, byTeam] = [await breakdown("user"), await breakdown("team")];
    const last = count - 1;
    expect(byUser.rows.find((row) => row.key === userIds[last])).toMatchObject({
      label: `Person ${pad(last)}`,
      session_count: 1,
      cost_usd: (0.333333 * count).toFixed(6),
    });
    expect(byTeam.rows.find((row) => row.key === teamIds[last])).toMatchObject({
      label: `Team ${pad(last)}`,
      session_count: 1,
    });
    // The call nobody asked for is under no person, yet under its team.
    expect(
      byUser.rows.find((row) => row.key === null)?.conversation?.cost_usd,
    ).toBe("0.500000");
    expect(
      micro(
        byTeam.rows.find((row) => row.key === teamIds[0])?.conversation
          ?.cost_usd,
      ),
    ).toBe(micro("0.510001"));
  });

  test("by=model: the rest counts a session under each model it called, as the rows do", async () => {
    const all = await breakdown("model");
    const top = await breakdown("model", { limit: "1" });
    expect(top.rows.map((row) => row.key)).toEqual(["model-shared"]);
    const rest = top.rest;
    if (rest === undefined) throw new Error("no rest with limit");
    expect(rest.row_count).toBe(3);
    expect(rest.session_count).toBe(
      all.rows.slice(1).reduce((total, row) => total + row.session_count, 0),
    );
    // Thirteen sessions with a model, three of them twice.
    expect((top.rows[0]?.session_count ?? 0) + rest.session_count).toBe(16);
    expect(top.totals.session_count).toBe(count + 2);
    expect((top.rows[0]?.token_count ?? 0) + rest.token_count).toBe(
      top.totals.token_count,
    );
    expect(rest).not.toHaveProperty("conversation");
  });

  test("scope=me reads the caller's own sessions alone, never another owner's team or person", async () => {
    const mine = await breakdown(
      "team",
      {},
      person(userIds[0] as string, ws, "member"),
      "me",
    );
    expect(mine.rows.map((row) => row.key)).toEqual([teamIds[0] as string]);
    const theirs = await breakdown(
      "team",
      { limit: "10" },
      person(stranger.user, elsewhere, "member"),
      "me",
    );
    expect(theirs.rows.map((row) => [row.key, row.label])).toEqual([
      [stranger.team, "Far Team"],
    ]);
    expect(theirs.rest?.row_count).toBe(0);
    const byUser = await breakdown(
      "user",
      { q: "person" },
      person(stranger.user, elsewhere, "member"),
      "me",
    );
    expect(byUser.rows.map((row) => row.key)).toEqual([stranger.user]);
    expect(byUser.totals.conversation?.cost_usd).toBe("0.070000");
  });
});
