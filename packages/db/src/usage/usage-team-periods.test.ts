import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationId,
  UsageBreakdownResponse,
} from "@werft-ai/contracts";
import {
  type Caller,
  createAuthorizationPolicy,
  createUsageService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentUsage,
  channelContexts,
  conversations,
  executions,
  modelCalls,
  sessions,
  workerLaunches,
} from "../schema.ts";
import { managedAllAlong } from "../testing/fixture-team.ts";
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { modelCallSummary } from "./model-call-reads.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// An agent team A managed until CHANGED and team B since. What it spent stays
// with the team of its moment, and each team reads its own part.

const day = (date: string) => `2026-10-${date}T00:00:00.000Z`;
const SINCE = day("01");
const CHANGED = day("10");
const UNTIL = day("20");
const PERIOD = { since: new Date(SINCE), until: new Date(UNTIL) };

let client: PGlite;
let db: Database;
let ws: string;
let agentId: string;
let releaseId: string;
const teams = { a: "", b: "" };
const people = {} as Record<"a" | "b" | "both" | "none" | "admin", Caller>;

async function session(at: string, cost: number) {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    createdByUserId: idOf(people.none),
    costUsd: cost,
    createdAt: new Date(at),
    agentReleaseId: releaseId,
    ...sessionPinColumns(),
  });
  return id;
}

const call = (at: string, cost: number) =>
  db.execute(sql`
    INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
      root_kind, requester_user_id, connection_id, path, model, max_tokens,
      max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
      tokens, created_at, started_at, ended_at)
    VALUES (${randomUUID()}, ${ws}, ${agentId}, convert_to(${randomUUID()}, 'UTF8'),
      'user', ${idOf(people.none)}, 'conn', '/v1/messages', 'model', 100, 1000,
      'settled', ${randomUUID()}, ${at}::timestamptz + interval '1 minute',
      '{}'::jsonb, ${cost}, 10, ${at}::timestamptz, ${at}::timestamptz, ${at}::timestamptz)`);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ws = randomUUID();
  releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const [release] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  agentId = release?.id ?? "";
  for (const who of ["a", "b", "both", "none", "admin"] as const) {
    people[who] = await person(db, ws, who === "admin" ? "admin" : "member");
  }
  teams.a = await newTeam(db, people.admin);
  teams.b = await newTeam(db, people.admin);
  for (const [team, who] of [
    ["a", "a"],
    ["a", "both"],
    ["b", "b"],
    ["b", "both"],
  ] as const) {
    await joinTeam(db, people.admin, teams[team], people[who]);
  }
  await managedAllAlong(db, agentId, teams.a);
  await db
    .update(agents)
    .set({ managingTeamId: teams.b, activeReleaseId: releaseId })
    .where(eq(agents.id, agentId));
  await client.query(
    `UPDATE agent_team_periods SET ended_at = $2 WHERE agent_id = $1 AND started_at = '-infinity'`,
    [agentId, CHANGED],
  );
  await client.query(
    `UPDATE agent_team_periods SET started_at = $2 WHERE agent_id = $1 AND ended_at = 'infinity'`,
    [agentId, CHANGED],
  );
  // Closed to all but its teams, the one it left among those let in no more.
  await db
    .insert(agentUsage)
    .values({ agentId, workspaceId: ws, scope: "private" })
    .onConflictDoUpdate({
      target: agentUsage.agentId,
      set: { scope: "private" },
    });
  // The change falls between them, at its very moment one of the new team's.
  await session(day("05"), 1);
  await session(CHANGED, 2);
  await session(day("15"), 4);
  await call(day("06"), 0.5);
  await call(day("16"), 0.25);
});
afterAll(() => client.close());

const usage = () =>
  createUsageService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    }),
    reader: createPostgresUsageReader(db),
    limits: {} as never,
  });

const nameOf = (id: string | null) =>
  Object.entries(teams).find(([, team]) => team === id)?.[0] ?? null;

test("by team, a session, a call and a seat count for the team of their moment", async () => {
  const read: UsageBreakdownResponse = await usage().getUsageBreakdown(
    people.admin,
    {
      scope: "installation",
      by: "team",
      ...PERIOD,
      agent_id: agentId,
    } as never,
  );
  expect(
    read.rows.map((row) => [
      nameOf(row.key),
      row.session_count,
      Number(row.cost_usd),
      Number(row.conversation?.cost_usd),
    ]),
  ).toEqual([
    ["b", 2, 6, 0.25],
    ["a", 1, 1, 0.5],
  ]);
  const narrowed = async (teamId: string) => {
    const { totals } = await usage().getUsageBreakdown(people.admin, {
      scope: "installation",
      by: "agent",
      ...PERIOD,
      team_id: teamId,
    } as never);
    return [Number(totals.cost_usd), Number(totals.conversation?.cost_usd)];
  };
  expect([await narrowed(teams.a), await narrowed(teams.b)]).toEqual([
    [1, 0.5],
    [6, 0.25],
  ]);

  // A seat held from two days before the change to one day after it.
  const id = await session(day("08"), 0);
  const launch = {
    executionId: `exec-${id}`,
    sessionId: id,
    backend: "local_docker",
    generation: 1,
  };
  await db.insert(executions).values({
    id: launch.executionId,
    sessionId: id,
    backend: launch.backend,
    generation: 1,
    desiredState: "stopped",
    observedState: "stopped",
  });
  await db.insert(workerLaunches).values({
    ...launch,
    runtime: "standard",
    slotReservedAt: new Date(day("08")),
    slotReleasedAt: new Date(day("11")),
  });
  const seats = async (teamId?: string) =>
    (
      await createPostgresUsageReader(db).usageSeatTime(
        { ownerId: ws, ...(teamId && { teamId }) },
        PERIOD,
      )
    ).rows.map((row) => [nameOf(row.team?.id ?? null), row.seatSeconds]);
  expect(await seats()).toEqual([
    ["a", 2 * 86_400],
    ["b", 86_400],
  ]);
  expect(await seats(teams.b)).toEqual([["b", 86_400]]);
});

test("each team reads the agent's usage of its own time, and an admin all of it", async () => {
  const read = async (who: keyof typeof people) => {
    try {
      const summary = await usage().getUsageSummary(people[who], {
        scope: "agent",
        agent_id: agentId,
        ...PERIOD,
      } as never);
      return Number(summary.cost_usd);
    } catch (error) {
      if (error instanceof SessionServiceError) return error.code;
      throw error;
    }
  };
  expect({
    a: await read("a"),
    b: await read("b"),
    both: await read("both"),
    none: await read("none"),
    admin: await read("admin"),
  }).toEqual({ a: 1, b: 6, both: 7, none: "NOT_FOUND", admin: 7 });
});

test("the cost beside an agent in a list is of the time its reader reads", async () => {
  const reader = createPostgresUsageReader(db);
  const cost = async (who: keyof typeof people) =>
    (
      await reader.agentCosts(
        ws,
        [agentId],
        new Date(SINCE),
        await reader.agentSpans(ws, idOf(people[who])),
      )
    ).get(agentId);
  expect([
    await cost("a"),
    await cost("b"),
    await cost("both"),
    await cost("none"),
  ]).toEqual([1_500_000, 6_250_000, 7_750_000, undefined]);
  expect(
    (await reader.agentCosts(ws, [agentId], new Date(SINCE))).get(agentId),
  ).toBe(7_750_000);
});

test("a model call is read in the time it was made in, its session made before or not", async () => {
  const [before, after] = [
    await session(day("07"), 0),
    await session(day("12"), 0),
  ];
  const conversationId = randomUUID() as ConversationId;
  const channel = { teamId: "T0", channelId: "C0" };
  await db
    .insert(channelContexts)
    .values({ id: randomUUID(), workspaceId: ws, ...channel });
  await db.insert(conversations).values({
    id: conversationId,
    workspaceId: ws,
    agentId,
    kind: "channel",
    ...channel,
  });
  const made = async (values: Partial<typeof modelCalls.$inferInsert>) =>
    db.insert(modelCalls).values({
      exchangeId: randomUUID(),
      kind: values.conversationId ? "m2" : "session",
      workspaceId: ws,
      agentId,
      connectionId: "conn-a",
      model: "model-a",
      endedAs: "succeeded",
      endedAt: new Date(day("13")),
      ...values,
    });
  await made({ sessionId: before, endedAt: new Date(day("08")) });
  // The same one went on after the change: not the first team's any more, and
  // the new team does not see the session.
  await made({ sessionId: before });
  await made({ sessionId: after });
  await made({ conversationId, endedAt: new Date(day("05")) });
  await made({ conversationId });
  await made({ conversationId });
  const reader = createPostgresUsageReader(db);
  const calls = async (who: keyof typeof people) => {
    const { counts } = await modelCallSummary(
      db,
      {
        workspaceId: ws,
        viewer: {
          userId: idOf(people[who]),
          apiKeyId: null,
          agentIds: [],
          privateChannels: [conversationId],
        },
        agentIds: [],
        spans: await reader.agentSpans(ws, idOf(people[who])),
        hiddenAgentIds: [],
      },
      PERIOD,
      {},
      4,
    );
    return counts.all;
  };
  // One in both teams sees the session, and reads both times.
  expect([await calls("a"), await calls("b"), await calls("both")]).toEqual([
    2, 3, 6,
  ]);
});
