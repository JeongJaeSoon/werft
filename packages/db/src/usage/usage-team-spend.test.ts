import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createAuthorizationPolicy,
  createUsageService,
  type UsageSummaryFilter,
  type UsageTotalsFilter,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementCategories,
  achievementJudgments,
  achievementJudgmentUsage,
  achievementRules,
  achievementTypes,
  agentReleases,
  agents,
  providerUsage,
  sessionAchievements,
  sessionOutcomes,
  sessionPreMeteringCost,
  sessionShares,
  sessions,
  turns,
} from "../schema.ts";
import { managedAllAlong } from "../testing/fixture-team.ts";
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// An agent team A managed until the 10th, team B until the 14th, and A since.
// Its sessions go on through the changes: what each call cost is of the team
// of that call, and the two teams' figures add up to all.

const day = (date: string, hour = "00") =>
  new Date(`2026-10-${date}T${hour}:00:00.000Z`);
const PERIOD = { since: day("01"), until: day("20") };

let client: PGlite;
let db: Database;
let ws: string;
let agentId: string;
const teams = { a: "", b: "" };
const people = {} as Record<"a" | "b" | "admin" | "starter", Caller>;
// The first is made before the change, the second in team B's time; `own` is
// its starter's alone, and `other` of an agent team A has always managed.
const ids = {
  first: randomUUID(),
  second: randomUUID(),
  own: randomUUID(),
  other: randomUUID(),
};
const title = (which: keyof typeof ids) => `title of ${which}`;

async function agentOf(releaseId: string) {
  const [release] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  return release?.id ?? "";
}

const call = (
  which: keyof typeof ids,
  at: Date,
  model: string,
  costUsd: number,
  mark?: "priceUnknown" | "adminZeroed",
) =>
  db.insert(providerUsage).values({
    exchangeId: randomUUID(),
    sessionId: ids[which],
    attemptId: randomUUID(),
    model,
    inputTokens: 10,
    outputTokens: 1,
    cacheReadInputTokens: 2,
    cacheCreationInputTokens: 5,
    cacheCreation1hInputTokens: 3,
    estimated: false,
    costUsd,
    pricedBy: mark === "priceUnknown" ? "unknown" : "table",
    ...(mark && { [mark]: true }),
    recordedAt: at,
  });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ws = randomUUID();
  const release = await makeFixtureRelease(db, { workspaceId: ws });
  const otherRelease = await makeFixtureRelease(db, { workspaceId: ws });
  agentId = await agentOf(release);
  for (const who of ["a", "b", "admin", "starter"] as const) {
    people[who] = await person(db, ws, who === "admin" ? "admin" : "member");
  }
  for (const team of ["a", "b"] as const) {
    teams[team] = await newTeam(db, people.admin);
    await joinTeam(db, people.admin, teams[team], people[team]);
  }
  await managedAllAlong(db, agentId, teams.a);
  await managedAllAlong(db, await agentOf(otherRelease), teams.a);
  await db
    .update(agents)
    .set({ activeReleaseId: release })
    .where(eq(agents.id, agentId));
  // Each row stands alone: no foreign key is asked, and a call still adds its
  // tokens to its session and to its model's row, as it does in a real one.
  await client.exec(`SET session_replication_role = replica;
    DO $$ DECLARE name text; BEGIN
      FOR name IN SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'provider_usage'::regclass AND NOT tgisinternal
      LOOP
        EXECUTE format('ALTER TABLE provider_usage ENABLE ALWAYS TRIGGER %I', name);
      END LOOP;
    END $$;
    DELETE FROM agent_team_periods WHERE agent_id = '${agentId}';
    INSERT INTO agent_team_periods (agent_id, workspace_id, team_id, started_at, ended_at) VALUES
      ('${agentId}', '${ws}', '${teams.a}', '-infinity', '${day("10").toISOString()}'),
      ('${agentId}', '${ws}', '${teams.b}', '${day("10").toISOString()}', '${day("14").toISOString()}'),
      ('${agentId}', '${ws}', '${teams.a}', '${day("14").toISOString()}', 'infinity')`);
  for (const [which, createdAt, agentReleaseId, costUsd] of [
    // With a dollar from before each call was metered.
    ["first", day("05"), release, 1 + 2 + 4 + 8 + 16],
    ["second", day("11"), release, 32 + 64],
    ["own", day("05"), release, 128],
    ["other", day("05"), otherRelease, 256],
  ] as const) {
    await db.insert(sessions).values({
      id: ids[which],
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      title: title(which),
      createdByUserId: idOf(people.starter),
      costUsd,
      createdAt,
      agentReleaseId,
      ...sessionPinColumns(),
    });
  }
  await db.insert(sessionPreMeteringCost).values({
    sessionId: ids.first,
    sessionCreatedAt: day("05"),
    costUsd: 1,
  });
  await db.insert(sessionShares).values({
    sessionId: ids.own,
    ownerId: ws,
    workspaceId: ws,
    scope: "private",
    revision: 1,
  });
  await call("first", day("06"), "model-a", 2);
  // At the very moment of the change, the new team's.
  await call("first", day("10"), "model-a", 4);
  await call("first", day("12"), "model-b", 8);
  await call("first", day("12"), "model-b", 0, "priceUnknown");
  await call("first", day("15"), "model-a", 16);
  await call("second", day("11"), "model-a", 32);
  await call("second", day("15"), "model-b", 64);
  await call("second", day("15"), "model-b", 0, "adminZeroed");
  await call("own", day("12"), "model-a", 128);
  await call("other", day("06"), "model-a", 256);
  // As a row the start pass has not filled yet.
  await client.query(
    `UPDATE session_model_usage SET cache_creation_1h_input_tokens = NULL
     WHERE session_id = $1 AND model = 'model-a'`,
    [ids.first],
  );
  await db.insert(turns).values([
    {
      sessionId: ids.first,
      sequence: 1,
      message: "through the change",
      status: "completed",
      startedAt: day("09", "12"),
      endedAt: day("10", "12"),
      resultJson: { cost_usd: 1 },
    },
    {
      sessionId: ids.second,
      sequence: 1,
      message: "ended without a cost",
      status: "completed",
      startedAt: day("15", "00"),
      endedAt: day("15", "01"),
    },
  ]);

  const [categoryId, typeId, ruleId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const createdBy = idOf(people.admin);
  await db.insert(achievementCategories).values({
    id: categoryId,
    workspaceId: ws,
    name: "Dev",
    position: 1,
    createdBy,
  });
  await db.insert(achievementTypes).values({
    id: typeId,
    workspaceId: ws,
    key: "pull_request",
    name: "GitHub PR",
    evidenceKind: "github_pull_request",
    builtin: true,
  });
  await db.insert(achievementRules).values({
    id: ruleId,
    workspaceId: ws,
    familyId: ruleId,
    version: 1,
    categoryId,
    title: "Merged PR",
    typeId,
    definition: "A merged pull request.",
    judge: "always",
    createdBy,
  });
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: ws,
    sessionId: ids.first,
    type: "github_pull_request",
    url: "https://github.com/acme/app/pull/1",
    repositoryId: "app",
    externalId: "1",
    state: "merged",
    stateChangedAt: day("12"),
  });
  const judgmentId = randomUUID();
  await db.insert(sessionAchievements).values({
    id: randomUUID(),
    workspaceId: ws,
    ownerId: ws,
    sessionId: ids.first,
    agentId,
    ruleId,
    ruleFamilyId: ruleId,
    typeId,
    evidenceId: randomUUID(),
    judge: "always",
    judgmentId,
    title: "Merged PR",
    link: "https://github.com/acme/app/pull/1",
    evidenceKind: "github_pull_request",
    reviewState: "auto",
    createdAt: day("12"),
  });
  // Four calls of the judge, one in each time and one that no call row tells.
  await db.insert(achievementJudgments).values({
    id: judgmentId,
    workspaceId: ws,
    ownerId: ws,
    sessionId: ids.first,
    trigger: "evidence",
    status: "succeeded",
    calls: 4,
    estimatedCalls: 1,
    costUsd: 1.5,
    nextAttemptAt: day("06"),
    finishedAt: day("15"),
  });
  await db.insert(achievementJudgmentUsage).values(
    [
      { at: day("06"), costUsd: 0.1 },
      { at: day("11"), costUsd: 0.2 },
      { at: day("15"), costUsd: 0.8 },
    ].map(({ at, costUsd }) => ({
      exchangeId: randomUUID(),
      judgmentId,
      workspaceId: ws,
      inputTokens: 1,
      costUsd,
      createdAt: at,
    })),
  );
  await client.exec("SET session_replication_role = origin");
}, 30_000);
afterAll(() => client.close());

const reader = () => createPostgresUsageReader(db);
const of = (teamId?: string): UsageSummaryFilter => ({
  kind: "installation",
  narrow: { ownerId: ws, ...(teamId && { teamId }) },
});
/** What the agent's usage reads for `who`, by the times they are let into. */
const read = async (who?: "a" | "b"): Promise<UsageTotalsFilter> => ({
  kind: "agent",
  ownerId: ws,
  agentId,
  ...(who && { spans: await reader().agentSpans(ws, idOf(people[who])) }),
});
const usd = (amount: string | number | null) => Number(amount ?? 0);
const sum = (rows: readonly number[]) => rows.reduce((all, row) => all + row);

/** `figures` of team A, of team B, and of all, which the two add up to. */
async function split<F extends Record<string, number>>(
  figures: (teamId?: string) => Promise<F>,
) {
  const [a, b, all] = [
    await figures(teams.a),
    await figures(teams.b),
    await figures(),
  ];
  for (const [key, whole] of Object.entries(all)) {
    expect([key, (a[key] ?? 0) + (b[key] ?? 0)]).toEqual([key, whole]);
  }
  return { a, b };
}

test("what a session goes on to spend after a change is the new team's, in every total", async () => {
  const summary = async (teamId?: string) => {
    const got = await reader().usageSummary(of(teamId), PERIOD);
    return {
      cost: usd(got.costUsd),
      sessions: got.sessionCount,
      tokens: got.providerTokens,
      seconds: got.runSeconds,
      incomplete: got.incompleteTurnCount,
      person: usd(got.sessionByRequester?.personUsd ?? null),
    };
  };
  // A session counts once, for the team it was made with.
  expect(await split(summary)).toEqual({
    a: {
      cost: 1 + 2 + 16 + 64 + 256,
      sessions: 3,
      tokens: 5 * 18,
      seconds: 12 * 3600 + 3600,
      incomplete: 1,
      person: 339,
    },
    b: {
      cost: 4 + 8 + 32 + 128,
      sessions: 1,
      tokens: 5 * 18,
      seconds: 12 * 3600,
      incomplete: 0,
      person: 172,
    },
  });
  const unpriced = async (teamId?: string) => {
    const period = { ...PERIOD, until: PERIOD.until };
    return {
      unknown: (
        await reader().unknownPriceUsage({ filter: of(teamId), period })
      ).callCount,
      zeroed: (await reader().adminZeroedUsage({ filter: of(teamId), period }))
        .callCount,
    };
  };
  expect(await split(unpriced)).toEqual({
    a: { unknown: 0, zeroed: 1 },
    b: { unknown: 1, zeroed: 0 },
  });
  for (const by of ["agent", "user"] as const) {
    await split(async (teamId) => {
      const got = await reader().usageSummaryGroups(of(teamId), PERIOD, by);
      expect(sum(got.groups.map((group) => usd(group.costUsd)))).toBe(
        usd(got.costUsd),
      );
      return { cost: usd(got.costUsd), seconds: got.runSeconds };
    });
  }
});

test("the breakdown and the series by any key add up over the teams, and by team to all", async () => {
  const breakdown = async (
    by: "agent" | "user" | "model" | "team",
    teamId?: string,
  ) => {
    const { rows, totals } = await reader().usageBreakdown(
      of(teamId),
      PERIOD,
      by,
    );
    const figures = (row: (typeof rows)[number] | typeof totals) => ({
      cost: usd(row.costUsd),
      sessions: row.sessionCount,
      input: row.inputTokens,
      hourWrites: row.cacheCreation1hInputTokens,
      unknown: row.unknownPrice.callCount,
    });
    return {
      totals: figures(totals),
      rows: new Map(rows.map((row) => [row.key, figures(row)])),
    };
  };
  for (const by of ["agent", "user", "model"] as const) {
    await split(async (teamId) => (await breakdown(by, teamId)).totals);
  }
  const models = await split(async (teamId) => {
    const { rows } = await breakdown("model", teamId);
    return Object.fromEntries(
      [...rows].map(([key, row]) => [String(key), row.cost]),
    );
  });
  expect(models).toEqual({
    a: { "model-a": 2 + 16 + 256, "model-b": 64, null: 1 },
    b: { "model-a": 4 + 32 + 128, "model-b": 8 },
  });
  const byTeam = await breakdown("team");
  expect(Object.fromEntries(byTeam.rows)).toEqual({
    [teams.a]: {
      cost: 339,
      sessions: 3,
      input: 50,
      hourWrites: 15,
      unknown: 0,
    },
    [teams.b]: {
      cost: 172,
      sessions: 1,
      input: 50,
      hourWrites: 15,
      unknown: 1,
    },
  });
  expect(byTeam.totals).toEqual({
    cost: 511,
    sessions: 4,
    input: 100,
    hourWrites: 30,
    unknown: 1,
  });

  const series = async (
    by: "agent" | "user" | "model" | "team",
    teamId?: string,
  ) => {
    const got = await reader().usageSeries(of(teamId), PERIOD, "day", {
      by,
      top: 1,
    });
    for (const bucket of got.buckets) {
      expect(
        sum([
          usd(bucket.restCostUsd ?? null),
          ...(bucket.top ?? []).map((key) => usd(key.costUsd)),
        ]),
      ).toBe(usd(bucket.costUsd));
    }
    return {
      cost: sum(got.buckets.map((bucket) => usd(bucket.costUsd))),
      seconds: sum(got.buckets.map((bucket) => bucket.runSeconds)),
      sessions: sum(got.buckets.map((bucket) => bucket.sessionCount)),
    };
  };
  for (const by of ["agent", "user", "model", "team"] as const) {
    expect(await split((teamId) => series(by, teamId))).toMatchObject({
      a: { cost: 339 },
      b: { cost: 172 },
    });
  }
});

test("each team reads its own part of the agent's results, and of what judging them cost", async () => {
  const outcomes = async (who?: "a" | "b") => {
    const got = await reader().usageOutcomes(await read(who), PERIOD);
    return {
      cost: usd(got.costUsd),
      sessions: got.sessionCount,
      merged: got.mergedPrCount,
      ofMerged: usd(got.costOfMergedSessionsUsd),
      incomplete: got.incompleteTurnCount,
    };
  };
  expect([await outcomes("a"), await outcomes("b"), await outcomes()]).toEqual([
    { cost: 83, sessions: 2, merged: 1, ofMerged: 19, incomplete: 1 },
    { cost: 172, sessions: 1, merged: 0, ofMerged: 12, incomplete: 0 },
    { cost: 255, sessions: 3, merged: 1, ofMerged: 31, incomplete: 1 },
  ]);
  const achievements = async (who?: "a" | "b") => {
    const got = await reader().usageAchievements(await read(who), {
      period: PERIOD,
      recentLimit: 10,
      ownerId: ws,
      viewer: {
        userId: idOf(people[who ?? "admin"]),
        apiKeyId: null,
        agentIds: [],
      },
    });
    return {
      cost: usd(got.costUsd),
      achieved: got.achievementCount,
      judged: usd(got.judgeCostUsd),
      calls: got.judgeCalls,
      estimated: got.judgeEstimatedCalls,
      recent: got.recent.map((row) => usd(row.sessionCostUsd)),
    };
  };
  expect([
    await achievements("a"),
    await achievements("b"),
    await achievements(),
  ]).toEqual([
    {
      cost: 83,
      achieved: 1,
      judged: 1.3,
      calls: 3,
      estimated: 1,
      recent: [19],
    },
    {
      cost: 172,
      achieved: 0,
      judged: 0.2,
      calls: 1,
      estimated: 0,
      recent: [],
    },
    {
      cost: 255,
      achieved: 1,
      judged: 1.5,
      calls: 4,
      estimated: 1,
      recent: [31],
    },
  ]);
});

test("the new team reads amounts and counts, never a session it may not see", async () => {
  const usage = createUsageService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    }),
    reader: reader(),
    limits: {} as never,
  });
  const query = { scope: "agent", agent_id: agentId, ...PERIOD } as never;
  // The list is the workspace admins' alone, each session with what it cost in
  // the team's time; `own` is no one else's to see.
  const listed = async (teamId?: string) => {
    const got = await reader().usageSessions(of(teamId), {
      period: PERIOD,
      limit: 10,
      ownerId: ws,
      viewer: { userId: idOf(people.admin), apiKeyId: null, agentIds: [] },
    });
    return got.sessions.map((row) => [row.title, usd(row.costUsd)]);
  };
  expect([
    await listed(teams.a),
    await listed(teams.b),
    await listed(),
  ]).toEqual([
    [
      [title("other"), 256],
      [title("second"), 64],
      [title("first"), 19],
    ],
    [
      [title("second"), 32],
      [title("first"), 12],
    ],
    [
      [title("other"), 256],
      [title("second"), 96],
      [title("first"), 31],
    ],
  ]);
  const told = JSON.stringify([
    await usage.getUsageSummary(people.b, query),
    await usage.getUsageOutcomes(people.b, query),
    await usage.getUsageAchievements(people.b, query),
  ]);
  expect(told).toContain("172");
  for (const which of ["first", "own"] as const) {
    expect(told).not.toContain(ids[which]);
    expect(told).not.toContain(title(which));
  }
});
