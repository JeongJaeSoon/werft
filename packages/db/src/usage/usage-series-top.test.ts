import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  scopesForRole,
  type UsageSeriesResponse,
  usageSeriesQuerySchema,
  usageSeriesResponseSchema,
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

const micro = (usd: string) => Math.round(Number(usd) * 1e6);

// The series split by agent, person, team and model: each bucket's top keys
// and rest. Over the three days agents A and B cost the most, yet on the
// first day C does, so a top picked per bucket would name C there.
describe("usage series split into the period's top keys and the rest", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const [teamAB, teamCD] = [randomUUID(), randomUUID()];
  const [p1, p2] = [randomUUID(), randomUUID()];
  const agent = {
    a: randomUUID(),
    b: randomUUID(),
    c: randomUUID(),
    d: randomUUID(),
  };
  const days3 = {
    since: "2026-10-20T00:00:00Z",
    until: "2026-10-23T00:00:00Z",
  };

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

  const admin = () =>
    callerFor(
      {
        kind: "user",
        id: p1,
        workspace_id: ws,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );

  async function series(
    query: Record<string, string>,
  ): Promise<UsageSeriesResponse> {
    return usageSeriesResponseSchema.parse(
      await service().getUsageSeries(
        admin(),
        usageSeriesQuerySchema.parse({
          scope: "installation",
          ...days3,
          ...query,
        }),
      ),
    );
  }

  // Each bucket's top as micro-dollars, keyed by the period's top order.
  const tops = (read: UsageSeriesResponse) =>
    read.buckets.map((bucket) => ({
      top: (bucket.top ?? []).map((key) => [key.key, micro(key.cost_usd)]),
      rest: micro(bucket.rest_cost_usd ?? "-1"),
    }));

  async function session(
    at: string,
    agentId: string | null,
    userId: string | null,
    cost: number,
    models: [model: string, cost: number][],
  ) {
    let releaseId: string | null = null;
    if (agentId !== null) {
      releaseId = `rel-${randomUUID()}`;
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
    }
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      createdByUserId: userId,
      costUsd: cost,
      createdAt: new Date(at),
    });
    for (const [model, modelCost] of models)
      await db.insert(sessionModelUsage).values({
        sessionId: id,
        model,
        sessionCreatedAt: new Date(at),
        agentId,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUsd: modelCost,
      });
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Sessions, releases and calls stand alone here: no foreign keys or
    // triggers.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(memberTeams).values([
      { id: teamAB, workspaceId: ws, name: "Team AB" },
      { id: teamCD, workspaceId: ws, name: "Team CD" },
    ]);
    await db.insert(users).values([
      { id: p1, email: `p1-${p1}@example.test`, displayName: "Person 1" },
      { id: p2, email: `p2-${p2}@example.test`, displayName: "Person 2" },
    ]);
    for (const [name, id, team] of [
      ["A", agent.a, teamAB],
      ["B", agent.b, teamAB],
      ["C", agent.c, teamCD],
      ["D", agent.d, teamCD],
    ] as const)
      await fixtureAgent(db, {
        id,
        workspaceId: ws,
        managingTeamId: team,
        slug: `a-${id.slice(0, 8)}`,
        name: `Agent ${name}`,
      });
    const [d1, d2, d3] = [
      "2026-10-20T09:00:00Z",
      "2026-10-21T09:00:00Z",
      "2026-10-22T09:00:00Z",
    ];
    await session(d1, agent.a, p1, 1.000001, [["m-a", 1.000001]]);
    await session(d1, agent.b, p2, 1, [["m-b", 1]]);
    await session(d1, agent.c, p1, 5, [["m-c", 5]]);
    await session(d2, agent.a, p1, 3, [["m-a", 3]]);
    await session(d2, agent.b, p2, 2, [["m-b", 2]]);
    await session(d2, agent.d, p2, 4, [["m-d", 4]]);
    await session(d3, agent.a, p2, 3, [["m-a", 3]]);
    await session(d3, agent.b, p1, 3, [["m-b", 3]]);
    // No agent, no person and no model: the null key, and the model
    // split's rest.
    await session(d3, null, null, 0.5, []);
    // A conversation call of agent C asked by person 1 on m-c.
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
        tokens, created_at, started_at, ended_at)
      VALUES (${randomUUID()}, ${ws}, ${agent.c},
        convert_to(${randomUUID()}, 'UTF8'), 'user', ${p1}, 'conn',
        '/v1/messages', 'm-c', 100, 1000, 'settled', ${randomUUID()},
        ${d2}::timestamptz + interval '1 minute', '{}'::jsonb, 0.25, 10,
        ${d2}::timestamptz, ${d2}::timestamptz, ${d2}::timestamptz)`);
    // Outside the three days: a rollup above its session's cost.
    await session("2026-10-25T09:00:00Z", agent.a, p1, 1, [["m-x", 1.5]]);
  });

  afterAll(async () => {
    await client.close();
  });

  test("by=agent top=2: A and B in every bucket, though C leads the first day", async () => {
    const read = await series({ by: "agent", top: "2" });
    expect(read.by).toBe("agent");
    expect(read.top).toEqual([
      { key: agent.a, label: "Agent A", cost_usd: "7.000001" },
      { key: agent.b, label: "Agent B", cost_usd: "6.000000" },
    ]);
    expect(tops(read)).toEqual([
      {
        top: [
          [agent.a, 1_000_001],
          [agent.b, 1_000_000],
        ],
        rest: 5_000_000,
      },
      {
        top: [
          [agent.a, 3_000_000],
          [agent.b, 2_000_000],
        ],
        rest: 4_250_000,
      },
      {
        top: [
          [agent.a, 3_000_000],
          [agent.b, 3_000_000],
        ],
        rest: 500_000,
      },
    ]);
  });

  test("by=user, team and model: every key of top 4, the null person among them", async () => {
    const [byUser, byTeam, byModel] = [
      await series({ by: "user" }),
      await series({ by: "team" }),
      await series({ by: "model" }),
    ];
    expect(byUser.top).toEqual([
      { key: p1, label: "Person 1", cost_usd: "12.250001" },
      { key: p2, label: "Person 2", cost_usd: "10.000000" },
      { key: null, label: null, cost_usd: "0.500000" },
    ]);
    expect(tops(byUser)).toEqual([
      {
        top: [
          [p1, 6_000_001],
          [p2, 1_000_000],
          [null, 0],
        ],
        rest: 0,
      },
      {
        top: [
          [p1, 3_250_000],
          [p2, 6_000_000],
          [null, 0],
        ],
        rest: 0,
      },
      {
        top: [
          [p1, 3_000_000],
          [p2, 3_000_000],
          [null, 500_000],
        ],
        rest: 0,
      },
    ]);
    expect(byTeam.top?.map((key) => [key.label, micro(key.cost_usd)])).toEqual([
      ["Team AB", 13_000_001],
      ["Team CD", 9_250_000],
      [null, 500_000],
    ]);
    // The call counts under its model; the session with no model is rest.
    expect(byModel.top?.map((key) => [key.label, micro(key.cost_usd)])).toEqual(
      [
        ["m-a", 7_000_001],
        ["m-b", 6_000_000],
        ["m-c", 5_250_000],
        ["m-d", 4_000_000],
      ],
    );
    expect(tops(byModel).map((bucket) => bucket.rest)).toEqual([0, 0, 500_000]);
  });

  test.each(["agent", "user", "team", "model"] as const)(
    "by=%s: each bucket's top and rest add up to its sessions' and calls' cost, by hour, day and week",
    async (by) => {
      for (const bucket of ["hour", "day", "week"]) {
        const read = await series({ by, top: "2", bucket });
        expect(read.buckets).toHaveLength(
          { hour: 72, day: 3, week: 1 }[bucket] ?? -1,
        );
        for (const b of read.buckets) {
          const top = (b.top ?? []).reduce(
            (sum, key) => sum + micro(key.cost_usd),
            0,
          );
          expect(top + micro(b.rest_cost_usd ?? "-1")).toBe(
            micro(b.cost_usd) + micro(b.conversation_cost_usd),
          );
        }
      }
    },
  );

  test("bucket=week: one bucket of the three days", async () => {
    const read = await series({ by: "agent", top: "2", bucket: "week" });
    expect(tops(read)).toEqual([
      {
        top: [
          [agent.a, 7_000_001],
          [agent.b, 6_000_000],
        ],
        rest: 9_750_000,
      },
    ]);
  });

  test("team_id narrows the keys to the team's agents", async () => {
    const read = await series({ by: "agent", top: "2", team_id: teamCD });
    expect(read.top?.map((key) => key.label)).toEqual(["Agent C", "Agent D"]);
    expect(tops(read)).toEqual([
      {
        top: [
          [agent.c, 5_000_000],
          [agent.d, 0],
        ],
        rest: 0,
      },
      {
        top: [
          [agent.c, 250_000],
          [agent.d, 4_000_000],
        ],
        rest: 0,
      },
      {
        top: [
          [agent.c, 0],
          [agent.d, 0],
        ],
        rest: 0,
      },
    ]);
  });

  test("by=model: a rollup above the sessions' cost leaves the rest at 0", async () => {
    const read = await series({
      by: "model",
      since: "2026-10-25T00:00:00Z",
      until: "2026-10-26T00:00:00Z",
    });
    expect(read.top).toEqual([
      { key: "m-x", label: "m-x", cost_usd: "1.500000" },
    ]);
    expect(read.buckets.map((b) => [b.cost_usd, b.rest_cost_usd])).toEqual([
      ["1.000000", "0"],
    ]);
  });

  test("without by the answer is the old one, and top alone is refused", async () => {
    const read = await series({});
    expect(read).not.toHaveProperty("by");
    expect(read).not.toHaveProperty("top");
    for (const bucket of read.buckets) {
      expect(bucket).not.toHaveProperty("top");
      expect(bucket).not.toHaveProperty("rest_cost_usd");
    }
    const accepts = (query: Record<string, string>) =>
      usageSeriesQuerySchema.safeParse({
        scope: "installation",
        ...days3,
        ...query,
      }).success;
    expect(accepts({ top: "2" })).toBe(false);
    expect(accepts({ by: "agent", top: "11" })).toBe(false);
    expect(accepts({ by: "agent", top: "10" })).toBe(true);
  });
});
