import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  usageAchievementsQuerySchema,
  usageAchievementsResponseSchema,
  usageBreakdownQuerySchema,
  usageBreakdownResponseSchema,
  usageOutcomesQuerySchema,
  usageOutcomesResponseSchema,
  usageSeriesQuerySchema,
  usageSeriesResponseSchema,
  usageSummaryQuerySchema,
  usageSummaryResponseSchema,
  usageToolsQuerySchema,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  createAuthorizationPolicy,
  createUsageService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { agentsNamedInSessions } from "../access-control/index.ts";
import {
  createDatabaseIdentityReader,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentUsage,
  conversationTurnSessions,
  memberships,
  sessionModelUsage,
  sessions,
  workspaces,
} from "../schema.ts";
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import {
  makeFixtureRelease,
  sessionPinColumns,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// Two people with the same sessions of the same three agents: every read of
// their own usage by agent names the agents each may use, adds up the same,
// and says nothing of the others but what they cost together.

const ws = randomUUID();
const since = "2026-10-05T00:00:00.000Z";
const until = "2026-10-08T00:00:00.000Z";

let client: PGlite;
let db: Database;
let policy: AuthorizationPolicy;
let teammate: Caller;
let outsider: Caller;
const agent = {} as Record<"open" | "shut" | "shutToo", string>;

async function published(name: string, managingTeamId: string) {
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  const agentId = release?.agentId as string;
  await db
    .update(agents)
    .set({ name, managingTeamId })
    .where(eq(agents.id, agentId));
  return { agentId, releaseId };
}

async function spent(
  by: Caller,
  agentId: string,
  releaseId: string,
  usd: number,
  talk: string,
  pricedBy: "unknown" | null,
) {
  const id = randomUUID();
  const createdAt = new Date("2026-10-06T09:00:00Z");
  await db.insert(sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    createdByUserId: idOf(by),
    costUsd: usd,
    createdAt,
    agentReleaseId: releaseId,
    ...sessionPinColumns(),
  });
  await db.insert(sessionModelUsage).values({
    sessionId: id,
    model: TEST_MODEL,
    sessionCreatedAt: createdAt,
    agentId,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costUsd: usd,
  });
  // The turn that opened it, and its call.
  const turnId = randomUUID();
  await db
    .insert(conversationTurnSessions)
    .values({ turnId: turnId as never, sessionId: id as never });
  await db.execute(sql`
    INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
      root_kind, requester_user_id, connection_id, path, model, max_tokens,
      max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
      tokens, created_at, started_at, ended_at, conversation_id,
      call_class, call_key, attempt, conversation_turn_id, reserve_priced_by)
    VALUES (${randomUUID()}, ${ws}, ${agentId},
      convert_to(${randomUUID()}, 'UTF8'), 'user', ${idOf(by)}, 'conn',
      '/v1/messages', ${TEST_MODEL}, 100, 1000, 'settled', ${randomUUID()},
      '2026-10-06T09:01:00Z', '{}'::jsonb, ${talk}, 10,
      '2026-10-06T09:00:00Z', '2026-10-06T09:00:00Z', '2026-10-06T09:00:00Z',
      ${randomUUID()}, 'm2', ${`${turnId}:m2`}, 1, ${turnId}, ${pricedBy})`);
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  policy = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
  });
  await db.insert(workspaces).values({ id: ws, slug: "ws-names", name: "ws" });
  const admin = await person(db, ws, "owner");
  teammate = await person(db, ws, "member");
  outsider = await person(db, ws, "member");
  const team = await newTeam(db, admin);
  await joinTeam(db, admin, team, teammate);
  await client.exec("SET session_replication_role = replica");
  for (const [key, name, usd, talk] of [
    ["open", "Open agent", 1, "0.25"],
    ["shut", "Shut agent", 2, "0.5"],
    ["shutToo", "Shut too", 4, "0.125"],
  ] as const) {
    const { agentId, releaseId } = await published(name, team);
    agent[key] = agentId;
    if (key !== "open") {
      await db
        .insert(agentUsage)
        .values({ agentId, workspaceId: ws, scope: "private" });
    }
    for (const by of [teammate, outsider]) {
      const pricedBy = key === "open" ? null : "unknown";
      await spent(by, agentId, releaseId, usd, talk, pricedBy);
    }
  }
});
afterAll(() => client.close());

const service = (authorization = policy) =>
  createUsageService({
    authorization,
    reader: createPostgresUsageReader(db),
    limits: () => {
      throw new Error("no limits read here");
    },
  });

/** The person's own usage by agent, as each read of it answers. */
async function reads(caller: Caller, usage = service(), agentId?: string) {
  const query = {
    scope: "me",
    since,
    until,
    ...(agentId === undefined ? {} : { agent_id: agentId }),
  };
  const [summary, outcomes, achievements, breakdown, series, tools] =
    await Promise.all([
      usage.getUsageSummary(
        caller,
        usageSummaryQuerySchema.parse({ ...query, group_by: "agent" }),
      ),
      usage.getUsageOutcomes(
        caller,
        usageOutcomesQuerySchema.parse({ ...query, group_by: "agent" }),
      ),
      usage.getUsageAchievements(
        caller,
        usageAchievementsQuerySchema.parse(query),
      ),
      usage.getUsageBreakdown(
        caller,
        usageBreakdownQuerySchema.parse({ ...query, by: "agent" }),
      ),
      usage.getUsageSeries(
        caller,
        usageSeriesQuerySchema.parse({ ...query, by: "agent" }),
      ),
      usage.getUsageTools(caller, usageToolsQuerySchema.parse(query)),
    ]);
  return {
    summary: usageSummaryResponseSchema.parse(summary),
    outcomes: usageOutcomesResponseSchema.parse(outcomes),
    achievements: usageAchievementsResponseSchema.parse(achievements),
    breakdown: usageBreakdownResponseSchema.parse(breakdown),
    series: usageSeriesResponseSchema.parse(series),
    tools,
  };
}
type Reads = Awaited<ReturnType<typeof reads>>;

/** Each read's agents, by name or as hidden, with what it says they cost. */
const named = ({
  summary,
  outcomes,
  achievements,
  breakdown,
  series,
}: Reads) => {
  const row = (
    name: string | null,
    hidden: boolean | undefined,
    cost: string | null,
  ) => `${hidden ? "(hidden)" : name} ${Number(cost)}`;
  return {
    summary: (summary.groups ?? []).map((group) =>
      row(group.name, group.agent_hidden, group.cost_usd),
    ),
    outcomes: (outcomes.groups ?? []).map((group) =>
      row(group.name, group.agent_hidden, group.cost_usd),
    ),
    conversations: (outcomes.groups ?? []).map((group) =>
      row(group.name, group.agent_hidden, group.conversation_cost_usd),
    ),
    achievements: achievements.by_agent.map((group) =>
      row(group.name, group.agent_hidden, group.cost_usd),
    ),
    breakdown: breakdown.rows.map((group) =>
      row(group.label, group.agent_hidden, group.cost_usd),
    ),
    unknownPrice: breakdown.rows.map(
      (group) =>
        `${group.agent_hidden ? "(hidden)" : group.label} ${group.conversation?.unknown_price_calls?.call_count}`,
    ),
    series: (series.top ?? []).map((top) =>
      row(top.label, top.kind === "hidden", top.cost_usd),
    ),
  };
};
const totals = ({
  summary,
  outcomes,
  achievements,
  breakdown,
  series,
}: Reads) => [
  summary.cost_usd,
  outcomes.cost_usd,
  outcomes.conversation_cost_usd,
  achievements.cost_usd,
  breakdown.totals,
  series.buckets.map((bucket) => [
    bucket.cost_usd,
    bucket.conversation_cost_usd,
  ]),
];

test("one who may use an agent is told its name, one who may not the sum of all such agents, over the same totals", async () => {
  const [inside, outside] = [await reads(teammate), await reads(outsider)];
  expect(named(inside)).toEqual({
    summary: ["Shut too 4", "Shut agent 2", "Open agent 1"],
    outcomes: ["Shut too 4", "Shut agent 2", "Open agent 1"],
    conversations: ["Shut too 0.125", "Shut agent 0.5", "Open agent 0.25"],
    achievements: ["Shut too 4", "Shut agent 2", "Open agent 1"],
    breakdown: ["Shut too 4", "Shut agent 2", "Open agent 1"],
    unknownPrice: ["Shut too 1", "Shut agent 1", "Open agent 0"],
    series: ["Shut too 4.125", "Shut agent 2.5", "Open agent 1.25"],
  });
  expect(named(outside)).toEqual({
    summary: ["(hidden) 6", "Open agent 1"],
    outcomes: ["(hidden) 6", "Open agent 1"],
    conversations: ["(hidden) 0.625", "Open agent 0.25"],
    achievements: ["(hidden) 6", "Open agent 1"],
    breakdown: ["(hidden) 6", "Open agent 1"],
    unknownPrice: ["(hidden) 2", "Open agent 0"],
    series: ["(hidden) 6.625", "Open agent 1.25"],
  });
  expect(totals(outside)).toEqual(totals(inside));
  const said = JSON.stringify(outside);
  for (const secret of [
    agent.shut,
    agent.shutToo,
    "Shut agent",
    "Shut too",
    // What the hidden ones are grouped under is no id to hand out.
    "00000000-0000-0000-0000-000000000000",
  ]) {
    expect(said).not.toContain(secret);
  }
});

test("asking for an agent one may not use answers as asking for one that is not there", async () => {
  const at = ({ summary, series, achievements, ...rest }: Reads) => ({
    ...rest,
    summary: { ...summary, refreshed_at: null },
    series: { ...series, refreshed_at: null },
    achievements: { ...achievements, refreshed_at: null },
    outcomes: { ...rest.outcomes, refreshed_at: null },
    tools: { ...rest.tools, refreshed_at: null },
  });
  const none = at(await reads(outsider, service(), randomUUID()));
  expect(none.summary.session_count).toBe(0);
  for (const id of [agent.shut, agent.shut.toUpperCase()]) {
    expect(at(await reads(outsider, service(), id))).toEqual(none);
  }
  const own = await reads(teammate, service(), agent.shut);
  expect(own.summary.session_count).toBe(1);
  expect((await reads(outsider, service(), agent.open)).summary.groups).toEqual(
    [expect.objectContaining({ id: agent.open, name: "Open agent" })],
  );
});

test("a key no person stands behind is told of its own agent alone", async () => {
  const listed = [agent.open, agent.shut, null];
  const told = async (keyAgentId: string | null) => [
    ...(await agentsNamedInSessions(db, { userId: null, keyAgentId }, listed)),
  ];
  expect(await told(agent.shut)).toEqual([agent.shut]);
  expect(await told(null)).toEqual([]);
});

// Keeps every answer that names an agent or its release (agent-refs.ts,
// readEvents) from telling who lost the membership that let them use it.
test("agents and their releases are told to who may use them while they are a member", async () => {
  const keptOut = await person(db, ws, "member");
  const [{ id: release } = { id: "" }] = await db
    .select({ id: agentReleases.id })
    .from(agentReleases)
    .where(eq(agentReleases.agentId, agent.open));
  const hiddenFrom = async (userId: string | null) => {
    const hidden = await createPostgresSessionReader(db).hiddenAgentRefs(
      ws,
      { userId, apiKeyId: null },
      {
        agentIds: [agent.open, agent.shut, randomUUID()],
        releaseIds: [release],
        sessionId: null,
      },
    );
    return [[...hidden.agentIds].sort(), [...hidden.releaseIds]];
  };
  expect(await hiddenFrom(idOf(teammate))).toEqual([[], []]);
  expect(await hiddenFrom(idOf(keptOut))).toEqual([[agent.shut], []]);
  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(eq(memberships.userId, idOf(keptOut)));
  const all = [[agent.open, agent.shut].sort(), [release]];
  expect(await hiddenFrom(idOf(keptOut))).toEqual(all);
  expect(await hiddenFrom(null)).toEqual(all);
});

// Keeps a Slack guest from learning an agent's name by the workspace's usage
// scope, even where the guest setting lets them ask.
test("a guest is told only of agents they are inside", async () => {
  const asGuest: AuthorizationPolicy = {
    ...policy,
    privateChannelsOf: async () => ({
      agentIds: [],
      conversationIds: [],
      guest: { publicIn: [], dms: true },
      pending: false,
    }),
  };
  expect(named(await reads(outsider, service(asGuest))).breakdown).toEqual([
    "(hidden) 7",
  ]);
  expect(named(await reads(teammate, service(asGuest))).breakdown).toEqual([
    "Shut too 4",
    "Shut agent 2",
    "Open agent 1",
  ]);
});
