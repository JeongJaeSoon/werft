import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  memberLimitsResponseSchema,
  type Principal,
  scopesForRole,
  type UsageSummaryResponse,
  usageAchievementsQuerySchema,
  usageAchievementsResponseSchema,
  usageBreakdownResponseSchema,
  usageOutcomesQuerySchema,
  usageOutcomesResponseSchema,
  usageSeriesResponseSchema,
  usageSummaryQuerySchema,
  usageSummaryResponseSchema,
  usageToolsResponseSchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  authzDecisions,
  createApiKey,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresSessionUnitOfWork,
  createPostgresUsageReader,
  DatabaseIdentityStore,
  memberships,
  sessions,
  turns,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  fixtureTeam,
  holdFixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createUsageService,
  type InputLimits,
  SessionServiceError,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { releaseIn } from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import { registerPublicAuthRoutes } from "./routes/access-control/auth.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";

// A legacy key's owner: a uuid now, since its sessions run a release of a
// workspace by that id.
const LEGACY_OWNER = "1e9ac70e-0000-4000-8000-000000000001";

const integration = testDatabaseUrl() ? describe : describe.skip;

const roomy: InputLimits = { storageLimitBytes: Number.MAX_SAFE_INTEGER };

integration("usage summary on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let service: ReturnType<typeof createUsageService>;
  const workspaceId = crypto.randomUUID();
  const ids = {
    owner: crypto.randomUUID(),
    admin: crypto.randomUUID(),
    alice: crypto.randomUUID(),
    bob: crypto.randomUUID(),
    // In no team: outside every test agent but the one dave is named an
    // admin of.
    carol: crypto.randomUUID(),
    dave: crypto.randomUUID(),
  };
  const personalKey = crypto.randomUUID();
  const ownersKey = crypto.randomUUID();
  const agentKey = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const agentReleaseId = `rel-${crypto.randomUUID()}`;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "usage_summary_it" });
    pool = new Pool({ connectionString: database.url, max: 5 });
    db = drizzle(pool, { schema });
    service = createUsageService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      }),
      reader: createPostgresUsageReader(db),
      limits: {
        executionSeats: { seats: 10, basis: "configured" },
        storageLimitBytes: 1_073_741_824,
        maxTurnSeconds: 3600,
        sessionCostLimitUsd: 2.5,
        sessionTokenLimit: null,
        providerMaxRetries: 2,
      },
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    for (const [who, id] of Object.entries(ids)) {
      await db.insert(users).values({
        id,
        email: `${who}@example.com`,
        displayName: who,
      });
      await db.insert(memberships).values({
        workspaceId,
        userId: id,
        role: who === "owner" || who === "admin" ? "admin" : "member",
      });
      if (who === "carol" || who === "dave") continue;
      // Inside the test agents, so a member's start is taken.
      await joinFixtureTeam(db, workspaceId, id);
    }
    // Inside the test agents without administering them: usage is shown by role.
    await holdFixtureTeam(db, workspaceId);
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "bot",
      name: "Bot",
    });
    const versionId = crypto.randomUUID();
    await db.insert(schema.agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {},
      contentSha256: "a".repeat(64),
    });
    await db.insert(schema.agentReleases).values({
      id: agentReleaseId,
      agentId,
      versionId,
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
    });
    await db
      .update(schema.agents)
      .set({ activeReleaseId: agentReleaseId, activationRevision: 0 })
      .where(eq(schema.agents.id, agentId));
    for (const [id, creator] of [
      [personalKey, ids.alice],
      [ownersKey, ids.owner],
      [agentKey, null],
    ] as const) {
      await createApiKey(db, {
        id,
        ownerId: workspaceId,
        keyHash: crypto.getRandomValues(new Uint8Array(32)),
        scopes: ["sessions:read", "sessions:write"],
        workspaceId,
        kind: creator === null ? "agent" : "personal",
        agentId: creator === null ? agentId : null,
        createdByUserId: creator,
      });
    }
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  function user(who: keyof typeof ids, role: WorkspaceRole): Caller {
    return callerFor(
      {
        kind: "user",
        id: ids[who],
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  }

  function key(id: string, creator: string | null): Caller {
    const principal: Principal = {
      kind: "api_key",
      id,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: ["sessions:read", "sessions:write"],
    };
    return callerFor(principal, { kind: "api" }, crypto.randomUUID(), {
      creatorId: creator,
    });
  }

  // A session made by `caller` at `createdAt`, holding `costUsd` and
  // `tokens`, its one turn ended with a reported cost.
  async function session(
    caller: Caller,
    createdAt: string,
    costUsd: number,
    tokens: number,
    release?: string,
  ) {
    const created = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      {
        limits: roomy,
        principal: caller,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        model: TEST_MODEL,
        repository: "none",
        message: "count me",
        agentReleaseId: release ?? (await releaseIn(db, caller.ownerId)),
      },
    );
    if (created.outcome !== "accepted") throw new Error(created.outcome);
    const id = created.response.session_id;
    await db
      .update(sessions)
      .set({
        createdAt: new Date(createdAt),
        costUsd,
        providerTokens: tokens,
        // A session of no agent: the release only let it be made.
        ...(release ? {} : { agentReleaseId: null }),
      })
      .where(eq(sessions.id, id));
    await setTurn(id, {
      status: "completed",
      startedAt: new Date(createdAt),
      endedAt: new Date(new Date(createdAt).getTime() + 60_000),
      attemptId: "attempt-1",
      resultJson: { cost_usd: costUsd },
    });
    return id;
  }

  function setTurn(
    sessionId: string,
    values: Partial<typeof turns.$inferInsert>,
  ) {
    return db
      .update(turns)
      .set(values)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  }

  async function summary(
    caller: Caller,
    query: Record<string, string>,
  ): Promise<UsageSummaryResponse> {
    return usageSummaryResponseSchema.parse(
      await service.getUsageSummary(
        caller,
        usageSummaryQuerySchema.parse(query),
      ),
    );
  }

  async function refusal(promise: Promise<unknown>) {
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionServiceError);
    return (error as SessionServiceError).code;
  }

  test("scope=me adds up only the sessions the caller started, its personal keys' included", async () => {
    const period = { since: "2001-03-01", until: "2001-04-01" };
    await session(user("alice", "member"), "2001-03-02T00:00:00Z", 0.25, 100);
    await session(
      key(personalKey, ids.alice),
      "2001-03-03T00:00:00Z",
      0.5,
      200,
    );
    await session(user("bob", "member"), "2001-03-04T00:00:00Z", 4, 4_000);
    await session(
      key(agentKey, null),
      "2001-03-05T00:00:00Z",
      8,
      8_000,
      agentReleaseId,
    );
    await session(testCaller(LEGACY_OWNER), "2001-03-06T00:00:00Z", 16, 1);

    const alice = await summary(user("alice", "member"), {
      scope: "me",
      ...period,
    });
    expect(alice).toMatchObject({
      scope: "me",
      session_count: 2,
      cost_usd: "0.750000",
      cost_complete: true,
      token_count: 300,
      run_seconds: 120,
    });
    // Her personal key counts as her, the console's sessions included.
    expect(
      await summary(key(personalKey, ids.alice), { scope: "me", ...period }),
    ).toMatchObject({ session_count: 2, cost_usd: "0.750000" });
    expect(
      await summary(user("bob", "member"), { scope: "me", ...period }),
    ).toMatchObject({ session_count: 1, cost_usd: "4.000000" });
    // A summary names no agent, so an agent key reads none (agent_ceiling).
    expect(
      await refusal(summary(key(agentKey, null), { scope: "me", ...period })),
    ).toBe("FORBIDDEN");
    // An owner reading their own figure sees none of the others'.
    expect(
      await summary(user("owner", "admin"), { scope: "me", ...period }),
    ).toMatchObject({ session_count: 0, cost_usd: "0", token_count: 0 });
    // A caller without a key row started nothing to sum.
    expect(
      await refusal(
        service.getUsageSummary(
          testCaller(workspaceId),
          usageSummaryQuerySchema.parse({ scope: "me", ...period }),
        ),
      ),
    ).toBe("FORBIDDEN");
  });

  test("scope=installation and GET /v1/limits are the signed-in owner's and admins' alone", async () => {
    const period = { since: "2002-01-01", until: "2003-01-01" };
    await session(user("alice", "member"), "2002-05-01T00:00:00Z", 1, 10);
    await session(testCaller(LEGACY_OWNER), "2002-06-01T00:00:00Z", 2, 20);

    expect(
      await summary(user("owner", "admin"), {
        scope: "installation",
        ...period,
      }),
    ).toMatchObject({
      scope: "installation",
      session_count: 2,
      cost_usd: "3.000000",
      token_count: 30,
    });
    expect(
      (await service.getInstallationLimits(user("owner", "admin"))).scope,
    ).toBe("installation");

    const query = usageSummaryQuerySchema.parse({
      scope: "installation",
      ...period,
    });
    const admin = user("admin", "admin");
    expect((await service.getUsageSummary(admin, query)).scope).toBe(
      "installation",
    );
    expect((await service.getInstallationLimits(admin)).scope).toBe(
      "installation",
    );
    for (const [label, caller] of [
      ["member", user("alice", "member")],
      ["owner's personal key", key(ownersKey, ids.owner)],
      ["agent key", key(agentKey, null)],
      ["legacy key", testCaller(LEGACY_OWNER)],
      // The role is read again: a token minted as owner does not outlive it.
      ["member claiming owner", user("alice", "admin")],
    ] as const) {
      expect(await refusal(service.getUsageSummary(caller, query)), label).toBe(
        "FORBIDDEN",
      );
      expect(await refusal(service.getInstallationLimits(caller)), label).toBe(
        "FORBIDDEN",
      );
    }
  });

  test("scope=agent adds up the sessions of any of the agent's releases, for its managers and its managing team alone", async () => {
    const period = { since: "2004-01-01", until: "2005-01-01" };
    // A second release of the agent, and another agent beside it.
    async function release(agent: string) {
      const versionId = crypto.randomUUID();
      await db.insert(schema.agentVersions).values({
        id: versionId,
        agentId: agent,
        versionNo: 1 + Math.floor(Math.random() * 1e6),
        card: {},
        contentSha256: "b".repeat(64),
      });
      const id = `rel-${crypto.randomUUID()}`;
      await db.insert(schema.agentReleases).values({
        id,
        agentId: agent,
        versionId,
        cardSha256: "b".repeat(64),
        connectionId: TEST_CONNECTION_ID,
        ...releaseSpecColumns(),
        runtimeConfigSnapshot: {},
        effectiveTools: [],
      });
      return id;
    }
    const secondRelease = await release(agentId);
    const otherAgent = crypto.randomUUID();
    await fixtureAgent(db, {
      id: otherAgent,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "other",
      name: "Other",
    });
    const otherRelease = await release(otherAgent);
    await db
      .update(schema.agents)
      .set({ activeReleaseId: otherRelease, activationRevision: 0 })
      .where(eq(schema.agents.id, otherAgent));
    const elsewhere = crypto.randomUUID();
    const foreignAgent = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: elsewhere, slug: "elsewhere", name: "Elsewhere" });
    await fixtureAgent(db, {
      id: foreignAgent,
      workspaceId: elsewhere,
      managingTeamId: await fixtureTeam(db, elsewhere),
      slug: "bot",
      name: "Bot",
    });
    await db
      .insert(schema.agentAdmins)
      .values({ workspaceId, agentId, userId: ids.dave });

    await session(
      key(agentKey, null),
      "2004-02-01T00:00:00Z",
      1,
      10,
      agentReleaseId,
    );
    await session(
      user("alice", "member"),
      "2004-03-01T00:00:00Z",
      2,
      20,
      secondRelease,
    );
    await session(
      user("alice", "member"),
      "2004-04-01T00:00:00Z",
      4,
      40,
      otherRelease,
    );
    await session(user("alice", "member"), "2004-05-01T00:00:00Z", 8, 80);
    // Outside the period.
    await session(
      user("alice", "member"),
      "2005-01-01T00:00:00Z",
      16,
      160,
      agentReleaseId,
    );

    const query = { scope: "agent", agent_id: agentId, ...period };
    for (const [label, caller] of [
      ["owner", user("owner", "admin")],
      ["admin", user("admin", "admin")],
      ["the agent's admin", user("dave", "member")],
      ["its managing team's member", user("alice", "member")],
    ] as const) {
      const body = await summary(caller, query);
      expect(body, label).toMatchObject({
        scope: "agent",
        session_count: 2,
        cost_usd: "3.000000",
        token_count: 30,
        cost_complete: true,
        run_seconds: 120,
      });
      expect(body, label).not.toHaveProperty("groups");
    }

    const requestId = crypto.randomUUID();
    const admin = callerFor(
      {
        kind: "user",
        id: ids.admin,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      requestId,
    );
    await summary(admin, query);
    const decided = await db
      .select()
      .from(authzDecisions)
      .where(eq(authzDecisions.requestId, requestId));
    expect(
      decided.map(({ action, resourceKind, resourceId, outcome }) => ({
        action,
        resourceKind,
        resourceId,
        outcome,
      })),
    ).toEqual([
      {
        action: "usage.agent_read",
        resourceKind: "agent",
        resourceId: agentId,
        outcome: "allow",
      },
    ]);

    for (const [label, caller] of [
      ["member", user("carol", "member")],
      ["another agent's admin", user("dave", "member")],
      ["agent key", key(agentKey, null)],
      ["personal key", key(personalKey, ids.alice)],
    ] as const) {
      const agent = label === "another agent's admin" ? otherAgent : agentId;
      expect(
        await refusal(summary(caller, { ...query, agent_id: agent })),
        label,
      ).toBe("FORBIDDEN");
    }
    for (const agent of [foreignAgent, crypto.randomUUID()]) {
      expect(
        await refusal(
          summary(user("owner", "admin"), { ...query, agent_id: agent }),
        ),
      ).toBe("NOT_FOUND");
    }
  });

  test("GET /v1/usage/outcomes counts each session's cost once, those without a pull request included, and its total is the summary's", async () => {
    const period = { since: "2007-01-01", until: "2007-02-01" };
    const agent = key(agentKey, null);
    const two = await session(
      agent,
      "2007-01-02T00:00:00Z",
      1,
      10,
      agentReleaseId,
    );
    const one = await session(
      user("alice", "member"),
      "2007-01-03T00:00:00Z",
      2,
      20,
      agentReleaseId,
    );
    await session(agent, "2007-01-04T00:00:00Z", 4, 40, agentReleaseId);
    // Not the agent's.
    const other = await session(
      user("alice", "member"),
      "2007-01-05T00:00:00Z",
      8,
      80,
    );
    let number = 0;
    const outcome = (
      sessionId: string,
      state: "open" | "merged" | "closed",
    ) => {
      number += 1;
      return db.insert(schema.sessionOutcomes).values({
        id: crypto.randomUUID(),
        ownerId: workspaceId,
        sessionId,
        type: "github_pull_request",
        url: `https://github.com/acme/app/pull/${number}`,
        repositoryId: "app",
        externalId: String(number),
        state,
        stateChangedAt: new Date(),
      });
    };
    await outcome(two, "merged");
    await outcome(two, "open");
    await outcome(one, "closed");
    await outcome(other, "merged");

    const query = { scope: "agent", agent_id: agentId, ...period };
    const body = usageOutcomesResponseSchema.parse(
      await service.getUsageOutcomes(
        user("owner", "admin"),
        usageOutcomesQuerySchema.parse(query),
      ),
    );
    expect(body).toMatchObject({
      scope: "agent",
      session_count: 3,
      cost_usd: "7.000000",
      cost_complete: true,
      token_count: 70,
      sessions_with_pr: 2,
      sessions_with_merged_pr: 1,
      pr_count: 3,
      merged_pr_count: 1,
      closed_pr_count: 1,
      cost_of_merged_sessions_usd: "1.000000",
      cost_per_merged_pr_usd: "7.000000",
    });
    expect(body).not.toHaveProperty("groups");
    const same = await summary(user("owner", "admin"), query);
    expect([body.session_count, body.cost_usd]).toEqual([
      same.session_count,
      same.cost_usd,
    ]);

    const installation = { scope: "installation", ...period };
    const grouped = usageOutcomesResponseSchema.parse(
      await service.getUsageOutcomes(
        user("owner", "admin"),
        usageOutcomesQuerySchema.parse({ ...installation, group_by: "agent" }),
      ),
    );
    const whole = await summary(user("owner", "admin"), installation);
    expect([grouped.session_count, grouped.cost_usd]).toEqual([
      whole.session_count,
      whole.cost_usd,
    ]);
    expect(grouped).toMatchObject({
      session_count: 4,
      pr_count: 4,
      merged_pr_count: 2,
      cost_per_merged_pr_usd: "7.500000",
    });
    expect(grouped.groups).toEqual([
      expect.objectContaining({
        id: null,
        name: null,
        session_count: 1,
        cost_usd: "8.000000",
        merged_pr_count: 1,
      }),
      expect.objectContaining({
        id: agentId,
        name: "Bot",
        session_count: 3,
        cost_usd: "7.000000",
        pr_count: 3,
      }),
    ]);

    // Who reads which scope is the summary's: a member outside the agent is
    // refused its figure, and an agent key reads none.
    const outcomes = (caller: Caller, read: Record<string, string>) =>
      service.getUsageOutcomes(caller, usageOutcomesQuerySchema.parse(read));
    expect(await refusal(outcomes(user("carol", "member"), query))).toBe(
      "FORBIDDEN",
    );
    expect(
      await refusal(
        outcomes(user("alice", "member"), {
          scope: "installation",
          ...period,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(await refusal(outcomes(agent, { scope: "me", ...period }))).toBe(
      "FORBIDDEN",
    );
    expect(await refusal(outcomes(agent, query))).toBe("FORBIDDEN");
  });

  test("GET /v1/usage/outcomes sums each merged pull request's file changes; one merged before they were recorded counts as not recorded", async () => {
    const period = { since: "2007-03-01", until: "2007-04-01" };
    const agent = key(agentKey, null);
    const own = await session(
      agent,
      "2007-03-02T00:00:00Z",
      1,
      10,
      agentReleaseId,
    );
    // Another person's session, which the admin reading the figures may not
    // open: it adds its counts and nothing of its pull requests.
    const alices = await session(
      user("alice", "member"),
      "2007-03-03T00:00:00Z",
      2,
      20,
      agentReleaseId,
    );
    let number = 100;
    const outcome = (
      sessionId: string,
      state: "open" | "merged",
      files: readonly [number, number, number] | null,
    ) => {
      number += 1;
      return db.insert(schema.sessionOutcomes).values({
        id: crypto.randomUUID(),
        ownerId: workspaceId,
        sessionId,
        type: "github_pull_request",
        url: `https://github.com/acme/app/pull/${number}`,
        repositoryId: "app",
        externalId: String(number),
        state,
        stateChangedAt: new Date(),
        metadata: { title: "Secret plan" },
        filesAdded: files?.[0] ?? null,
        filesModified: files?.[1] ?? null,
        filesRemoved: files?.[2] ?? null,
      });
    };
    await outcome(own, "merged", [2, 5, 1]);
    // Merged before file changes were recorded.
    await outcome(own, "merged", null);
    await outcome(own, "open", null);
    await outcome(alices, "merged", [1, 0, 3]);

    const body = usageOutcomesResponseSchema.parse(
      await service.getUsageOutcomes(
        user("owner", "admin"),
        usageOutcomesQuerySchema.parse({
          scope: "installation",
          group_by: "agent",
          ...period,
        }),
      ),
    );
    expect(body).toMatchObject({
      merged_pr_count: 3,
      merged_pr_file_changes: {
        added: 3,
        modified: 5,
        removed: 4,
        recorded_pr_count: 2,
      },
    });
    expect(body.groups).toEqual([
      expect.objectContaining({
        id: agentId,
        merged_pr_count: 3,
        merged_pr_file_changes: {
          added: 3,
          modified: 5,
          removed: 4,
          recorded_pr_count: 2,
        },
      }),
    ]);
    // Counts only: no pull request's link or title.
    expect(JSON.stringify(body)).not.toMatch(/Secret plan|\/pull\//);

    // A period with no merged pull request records none.
    const empty = usageOutcomesResponseSchema.parse(
      await service.getUsageOutcomes(
        user("owner", "admin"),
        usageOutcomesQuerySchema.parse({
          scope: "installation",
          since: "2007-05-01",
          until: "2007-06-01",
        }),
      ),
    );
    expect(empty.merged_pr_file_changes).toEqual({
      added: 0,
      modified: 0,
      removed: 0,
      recorded_pr_count: 0,
    });
  });

  test("GET /v1/usage/achievements divides every session's cost by the auto and confirmed achievements, the judge's cost apart", async () => {
    const period = { since: "2008-01-01", until: "2008-02-01" };
    const agent = key(agentKey, null);
    const alice = user("alice", "member");
    // Sessions: s1 the agent's ($3), s2 Alice's with the agent ($2), s3
    // Alice's without one ($5); `late` falls after the period.
    const s1 = await session(
      agent,
      "2008-01-02T00:00:00Z",
      3,
      1,
      agentReleaseId,
    );
    const s2 = await session(
      alice,
      "2008-01-03T00:00:00Z",
      2,
      1,
      agentReleaseId,
    );
    const s3 = await session(alice, "2008-01-04T00:00:00Z", 5, 1);
    const late = await session(
      agent,
      "2008-03-01T00:00:00Z",
      100,
      1,
      agentReleaseId,
    );
    await db
      .update(sessions)
      .set({ title: "Fix the double order" })
      .where(eq(sessions.id, s1));

    const [dev, docs] = [crypto.randomUUID(), crypto.randomUUID()];
    await db.insert(schema.achievementCategories).values([
      {
        id: docs,
        workspaceId,
        name: "Docs",
        position: 1,
        createdBy: ids.owner,
      },
      { id: dev, workspaceId, name: "Dev", position: 0, createdBy: ids.owner },
    ]);
    const [prType, docType] = [crypto.randomUUID(), crypto.randomUUID()];
    await db.insert(schema.achievementTypes).values([
      {
        id: prType,
        workspaceId,
        key: "pull_request",
        name: "GitHub PR",
        evidenceKind: "github_pull_request",
        builtin: true,
      },
      {
        id: docType,
        workspaceId,
        key: "document",
        name: "Document",
        evidenceKind: "out_file",
        builtin: true,
      },
    ]);
    const [mergedV1, mergedV2, design, designV2] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    const rule = (
      id: string,
      version: number,
      title: string,
      categoryId: string,
      typeId: string,
      supersededBy: string | null,
      familyId = id,
    ) => ({
      id,
      workspaceId,
      familyId,
      version,
      categoryId,
      title,
      typeId,
      definition: title,
      judge: "always",
      createdBy: ids.owner,
      supersededBy,
    });
    await db.insert(schema.achievementRules).values([
      rule(mergedV1, 1, "PR merged", dev, prType, mergedV2),
      rule(mergedV2, 2, "Merged PR", dev, prType, null, mergedV1),
      rule(design, 1, "Design doc", docs, docType, designV2),
      // The family's latest version has no achievement of its own yet.
      rule(designV2, 2, "Design document", docs, docType, null, design),
    ]);

    const judgment = async (
      sessionId: string,
      calls: number,
      costUsd: number,
      estimatedCalls = 0,
    ) => {
      const id = crypto.randomUUID();
      await db.insert(schema.achievementJudgments).values({
        id,
        workspaceId,
        ownerId: workspaceId,
        sessionId,
        trigger: "evidence",
        status: "succeeded",
        calls,
        estimatedCalls,
        costUsd,
        nextAttemptAt: new Date(),
        finishedAt: new Date(),
      });
      return id;
    };
    const j1 = await judgment(s1, 2, 0.0001);
    // An `always` judgment calls nothing and is no judge run.
    await judgment(s1, 0, 0);
    // s2's one call was settled from an estimate; it is one of the 3 calls.
    const j2 = await judgment(s2, 1, 0.00005, 1);
    const j3 = await judgment(s3, 0, 0);
    const jLate = await judgment(late, 5, 1, 2);

    let minute = 0;
    const achievement = async (
      sessionId: string,
      judgmentId: string,
      ruleId: string,
      reviewState: "auto" | "needs_review" | "confirmed" | "rejected",
      superseded = false,
    ) => {
      minute += 1;
      const pr = reviewState === "auto";
      const id = crypto.randomUUID();
      await db.insert(schema.sessionAchievements).values({
        id,
        workspaceId,
        ownerId: workspaceId,
        sessionId,
        agentId: sessionId === s3 ? null : agentId,
        ruleId,
        ruleFamilyId: ruleId === design ? design : mergedV1,
        typeId: ruleId === design ? docType : prType,
        title: pr ? `acme/app#${minute}` : `out/${minute}.md`,
        link: pr ? `https://github.com/acme/app/pull/${minute}` : "out",
        evidenceKind: pr ? "github_pull_request" : "out_file",
        evidenceId: `evidence-${minute}`,
        judge: "always",
        judgmentId,
        reviewState,
        ...(reviewState === "confirmed" || reviewState === "rejected"
          ? { reviewedBy: ids.owner, reviewedAt: new Date() }
          : {}),
        ...(superseded ? { supersededAt: new Date() } : {}),
        createdAt: new Date(Date.UTC(2008, 0, 10, 0, minute)),
      });
      return id;
    };
    await achievement(s1, j1, mergedV2, "auto");
    await achievement(s1, j1, mergedV1, "auto");
    await achievement(s1, j1, design, "needs_review");
    await achievement(s2, j2, design, "confirmed");
    await achievement(s2, j2, design, "rejected");
    await achievement(s2, j2, mergedV2, "auto", true);
    const newest = await achievement(s3, j3, mergedV2, "auto");
    await achievement(late, jLate, mergedV2, "auto");

    const read = async (caller: Caller, query: Record<string, string>) =>
      usageAchievementsResponseSchema.parse(
        await service.getUsageAchievements(
          caller,
          usageAchievementsQuerySchema.parse(query),
        ),
      );
    const owner = user("owner", "admin");
    const installation = { scope: "installation", ...period };
    const body = await read(owner, installation);
    // $10 over 4 achievements: s1's two PRs (either rule version) and s3's,
    // and s2's confirmed document. s1's document waits for review, s2's
    // other one was rejected, s2's PR was superseded.
    expect(body).toMatchObject({
      scope: "installation",
      session_count: 3,
      sessions_with_achievement_count: 3,
      cost_usd: "10.000000",
      cost_complete: true,
      achievement_count: 4,
      needs_review_count: 1,
      rejected_count: 1,
      judgment_count: 2,
      judge_calls: 3,
      judge_cost_usd: "0.000150",
      judge_estimated_call_count: 1,
      cost_per_achievement_usd: "2.500000",
    });
    const whole = await summary(owner, installation);
    expect([body.session_count, body.cost_usd]).toEqual([
      whole.session_count,
      whole.cost_usd,
    ]);
    expect(body.by_category).toEqual([
      { id: dev, name: "Dev", achievement_count: 3, needs_review_count: 0 },
      { id: docs, name: "Docs", achievement_count: 1, needs_review_count: 1 },
    ]);
    expect(body.by_type).toEqual([
      {
        id: prType,
        key: "pull_request",
        name: "GitHub PR",
        achievement_count: 3,
        needs_review_count: 0,
      },
      {
        id: docType,
        key: "document",
        name: "Document",
        achievement_count: 1,
        needs_review_count: 1,
      },
    ]);
    expect(
      body.by_rule.map((row) => [
        row.category_name,
        row.title,
        row.version,
        row.type_key,
        row.achievement_count,
        row.needs_review_count,
      ]),
    ).toEqual([
      // One row per family, named and versioned by its latest version, with
      // what every version counted.
      ["Dev", "Merged PR", 2, "pull_request", 3, 0],
      ["Docs", "Design document", 2, "document", 1, 1],
    ]);
    expect(body.by_rule[0]).toMatchObject({
      id: mergedV2,
      family_id: mergedV1,
    });
    expect(body.by_agent).toEqual([
      {
        id: agentId,
        name: "Bot",
        session_count: 2,
        cost_usd: "5.000000",
        achievement_count: 3,
        cost_per_achievement_usd: "1.666667",
      },
      {
        id: null,
        name: null,
        session_count: 1,
        cost_usd: "5.000000",
        achievement_count: 1,
        cost_per_achievement_usd: "5.000000",
      },
    ]);
    // Every one in force, rejected included, the newest first.
    expect(body.recent).toHaveLength(6);
    expect(body.recent[0]).toEqual({
      id: newest,
      created_at: "2008-01-10T00:07:00.000Z",
      session_id: s3,
      session_title: null,
      rule_id: mergedV2,
      rule_title: "Merged PR",
      title: "acme/app#7",
      link: "https://github.com/acme/app/pull/7",
      evidence_kind: "github_pull_request",
      judge: "always",
      review_state: "auto",
      type_key: "pull_request",
      type_name: "GitHub PR",
      agent_id: null,
      agent_name: null,
      session_cost_usd: "5.000000",
      session_achievement_count: 1,
      // Its evidence is no recorded outcome.
      file_changes: null,
      hidden: false,
    });
    expect(body.recent.at(-1)).toMatchObject({
      session_id: s1,
      session_title: "Fix the double order",
      rule_id: mergedV2,
    });

    // A type or category narrows the achievements, never the sessions.
    expect(
      await read(owner, { ...installation, type_id: docType }),
    ).toMatchObject({
      session_count: 3,
      cost_usd: "10.000000",
      sessions_with_achievement_count: 1,
      achievement_count: 1,
      needs_review_count: 1,
      rejected_count: 1,
      judge_cost_usd: "0.000150",
      cost_per_achievement_usd: "10.000000",
      by_type: [expect.objectContaining({ id: docType })],
    });
    expect(
      await read(owner, { ...installation, category_id: dev }),
    ).toMatchObject({
      achievement_count: 3,
      needs_review_count: 0,
      cost_per_achievement_usd: "3.333333",
      by_category: [expect.objectContaining({ id: dev })],
    });

    // The summary's scopes: one agent's sessions, or the caller's own.
    const agentScope = { scope: "agent", agent_id: agentId, ...period };
    expect(await read(owner, agentScope)).toMatchObject({
      scope: "agent",
      session_count: 2,
      cost_usd: "5.000000",
      achievement_count: 3,
      judgment_count: 2,
      judge_cost_usd: "0.000150",
      cost_per_achievement_usd: "1.666667",
    });
    expect(
      await read(owner, { ...installation, agent_id: agentId }),
    ).toMatchObject({ session_count: 2, achievement_count: 3 });
    expect(await read(alice, { scope: "me", ...period })).toMatchObject({
      scope: "me",
      session_count: 2,
      cost_usd: "7.000000",
      achievement_count: 2,
      rejected_count: 1,
      judgment_count: 1,
      cost_per_achievement_usd: "3.500000",
    });
    const achievements = (caller: Caller, query: Record<string, string>) =>
      service.getUsageAchievements(
        caller,
        usageAchievementsQuerySchema.parse(query),
      );
    expect(
      await refusal(achievements(user("carol", "member"), agentScope)),
    ).toBe("FORBIDDEN");
    expect(await refusal(achievements(alice, installation))).toBe("FORBIDDEN");
    await achievements(user("admin", "admin"), installation);
    const shown = await read(user("admin", "admin"), agentScope);
    expect(shown).toMatchObject({ achievement_count: 3 });
    // Alice's private session: its conversation achievement carries the
    // session's title and link, so an admin who cannot open the session gets
    // its rows hidden, without them; the counts still include them.
    const secret = "Alice's private plan";
    await db.update(sessions).set({ title: secret }).where(eq(sessions.id, s2));
    await db.insert(schema.sessionShares).values({
      sessionId: s2,
      ownerId: workspaceId,
      workspaceId,
      scope: "private",
    });
    await db
      .update(schema.sessionAchievements)
      .set({ title: secret, link: `/sessions/${s2}` })
      .where(
        and(
          eq(schema.sessionAchievements.sessionId, s2),
          eq(schema.sessionAchievements.reviewState, "confirmed"),
        ),
      );
    const hidden = await read(user("admin", "admin"), agentScope);
    expect(hidden.achievement_count).toBe(3);
    expect(JSON.stringify(hidden)).not.toContain(s2);
    expect(JSON.stringify(hidden)).not.toContain(secret);
    // Alice's rejected and confirmed rows keep their place, hidden: no
    // session, no title, and their link to the session left out.
    const alices = shown.recent
      .filter((row) => !row.hidden && row.session_id === s2)
      .map((row) => row.id);
    expect(alices).toHaveLength(2);
    expect(hidden.recent.map((row) => row.id)).toEqual(
      shown.recent.map((row) => row.id),
    );
    for (const row of hidden.recent.filter((entry) =>
      alices.includes(entry.id),
    )) {
      expect(row.hidden).toBe(true);
      for (const field of ["session_id", "session_title", "title", "link"]) {
        expect(row).not.toHaveProperty(field);
      }
    }
    expect(hidden.recent.filter((row) => !alices.includes(row.id))).toEqual(
      shown.recent.filter((row) => !alices.includes(row.id)),
    );
    expect(
      (await read(alice, { scope: "me", ...period })).recent,
    ).toContainEqual(
      expect.objectContaining({
        session_id: s2,
        session_title: secret,
        title: secret,
        link: `/sessions/${s2}`,
      }),
    );
    expect(await refusal(achievements(agent, { scope: "me", ...period }))).toBe(
      "FORBIDDEN",
    );
    expect(
      await refusal(
        achievements(owner, { ...agentScope, agent_id: crypto.randomUUID() }),
      ),
    ).toBe("NOT_FOUND");
  });

  test("cost_usd is the sum of the sessions' usage and is incomplete while one of them is", async () => {
    const period = { since: "2004-01-01", until: "2004-02-01" };
    const caller = user("bob", "member");
    const first = await session(caller, "2004-01-02T00:00:00Z", 0.123456, 5);
    const second = await session(caller, "2004-01-03T00:00:00Z", 1.5, 7);
    const sessionTotal = async () => {
      let micros = 0;
      for (const id of [first, second]) {
        const usage = await service.getSessionUsage(caller, id);
        micros += Math.round(Number(usage.cost.amount_usd) * 1e6);
      }
      return micros;
    };

    const complete = await summary(caller, { scope: "me", ...period });
    expect(Math.round(Number(complete.cost_usd) * 1e6)).toBe(
      await sessionTotal(),
    );
    expect(complete.cost_complete).toBe(true);

    for (const values of [
      // Still running.
      { status: "running", endedAt: null, resultJson: null },
      // Ended without a figure.
      { status: "failed", resultJson: null },
    ] as const) {
      await setTurn(second, values);
      const read = await summary(caller, { scope: "me", ...period });
      expect(read.cost_complete).toBe(false);
      expect(
        (await service.getSessionUsage(caller, second)).cost.complete,
      ).toBe(false);
    }
  });

  test("group_by splits the same summary by agent or user, and the groups add up to it", async () => {
    const period = { since: "2006-01-01", until: "2006-02-01" };
    const alice = user("alice", "member");
    const bob = user("bob", "member");
    const halfSecond = async (id: string, start: string) =>
      setTurn(id, {
        startedAt: new Date(start),
        endedAt: new Date(new Date(start).getTime() + 1_500),
      });
    const a1 = await session(alice, "2006-01-02T00:00:00Z", 0.1, 1);
    await halfSecond(a1, "2006-01-02T00:00:00Z");
    const a2 = await session(
      alice,
      "2006-01-03T00:00:00Z",
      0.25,
      2,
      agentReleaseId,
    );
    await halfSecond(a2, "2006-01-03T00:00:00Z");
    const b1 = await session(bob, "2006-01-04T00:00:00Z", 0.3, 3);
    await setTurn(b1, { status: "failed", resultJson: null });
    await session(
      key(agentKey, null),
      "2006-01-05T00:00:00Z",
      0.4,
      4,
      agentReleaseId,
    );

    const whole = await summary(user("owner", "admin"), {
      scope: "installation",
      ...period,
    });
    expect(whole).toMatchObject({ session_count: 4, cost_complete: false });
    for (const group_by of ["agent", "user"] as const) {
      const grouped = await summary(user("owner", "admin"), {
        scope: "installation",
        ...period,
        group_by,
      });
      const { groups, ...totals } = grouped;
      expect({ ...totals, refreshed_at: "" }).toEqual({
        ...whole,
        refreshed_at: "",
      });
      const sum = (pick: (g: NonNullable<typeof groups>[number]) => number) =>
        (groups ?? []).reduce((total, group) => total + pick(group), 0);
      expect(sum((g) => g.session_count)).toBe(whole.session_count);
      expect(sum((g) => g.run_seconds)).toBe(whole.run_seconds);
      expect(Math.round(sum((g) => Number(g.cost_usd)) * 1e6)).toBe(
        Math.round(Number(whole.cost_usd) * 1e6),
      );
      expect(groups?.some((g) => !g.cost_complete)).toBe(true);
    }
    // 60 + 1.5 + 1.5 + 60 seconds: the halves meet in the total's one floor.
    expect(whole.run_seconds).toBe(123);
    expect(
      (
        await summary(user("owner", "admin"), {
          scope: "installation",
          ...period,
          group_by: "agent",
        })
      ).groups,
    ).toEqual([
      {
        id: agentId,
        name: "Bot",
        session_count: 2,
        run_seconds: 61,
        cost_usd: "0.650000",
        cost_complete: true,
      },
      {
        id: null,
        name: null,
        session_count: 2,
        run_seconds: 62,
        cost_usd: "0.400000",
        cost_complete: false,
      },
    ]);
    const byUser = await summary(user("owner", "admin"), {
      scope: "installation",
      ...period,
      group_by: "user",
    });
    expect(
      byUser.groups?.map((g) => [g.id, g.name, g.session_count, g.cost_usd]),
    ).toEqual([
      [null, null, 1, "0.400000"],
      [ids.alice, "alice", 2, "0.350000"],
      [ids.bob, "bob", 1, "0.300000"],
    ]);
    // scope=me groups only the caller's own sessions.
    const mine = await summary(alice, {
      scope: "me",
      ...period,
      group_by: "user",
    });
    expect(mine.groups).toEqual([
      {
        id: ids.alice,
        name: "alice",
        session_count: 2,
        run_seconds: 3,
        cost_usd: "0.350000",
        cost_complete: true,
      },
    ]);
    expect(
      (
        await summary(alice, { scope: "me", ...period, group_by: "agent" })
      ).groups?.map((g) => [g.id, g.session_count]),
    ).toEqual([
      [agentId, 1],
      [null, 1],
    ]);
    // A period without sessions has no groups and zero totals.
    expect(
      await summary(bob, {
        scope: "me",
        since: "1999-01-01",
        until: "1999-02-01",
        group_by: "user",
      }),
    ).toMatchObject({
      session_count: 0,
      cost_usd: "0",
      run_seconds: 0,
      cost_complete: true,
      groups: [],
    });
  });

  test("group_by reads in the same statements whatever the number of groups", async () => {
    const statements: string[] = [];
    const reader = createPostgresUsageReader(
      drizzle(pool, {
        schema,
        logger: { logQuery: (query) => statements.push(query) },
      }),
    );
    const count = async (since: string, until: string) => {
      statements.length = 0;
      const read = await reader.usageSummaryGroups(
        { kind: "installation" },
        { since: new Date(since), until: new Date(until) },
        "user",
      );
      return { groups: read.groups.length, statements: statements.length };
    };
    const one = await count("2001-03-02T00:00:00Z", "2001-03-03T00:00:00Z");
    const many = await count("2001-01-01T00:00:00Z", "2007-01-01T00:00:00Z");
    expect(one.groups).toBe(1);
    expect(many.groups).toBeGreaterThan(2);
    expect(many.statements).toBe(one.statements);
  });

  test("since and until cut on UTC, since included and until not", async () => {
    const caller = user("alice", "member");
    await session(caller, "2005-09-30T23:59:59.999Z", 1, 1);
    await session(caller, "2005-10-01T00:00:00Z", 2, 1);
    await session(caller, "2005-10-31T23:59:59.999Z", 4, 1);
    await session(caller, "2005-11-01T00:00:00Z", 8, 1);

    for (const query of [
      { since: "2005-10-01", until: "2005-11-01" },
      { since: "2005-10-01T09:00:00+09:00", until: "2005-11-01T00:00:00Z" },
    ]) {
      expect(await summary(caller, { scope: "me", ...query })).toMatchObject({
        period: {
          since: "2005-10-01T00:00:00.000Z",
          until: "2005-11-01T00:00:00.000Z",
        },
        session_count: 2,
        cost_usd: "6.000000",
      });
    }
  });

  test("without until the period ends at the read, and an open turn runs until then", async () => {
    const caller = user("admin", "admin");
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const id = await session(caller, new Date().toISOString(), 0, 0);
    await setTurn(id, {
      status: "running",
      startedAt: new Date(Date.now() - 30_000),
      endedAt: null,
      resultJson: null,
    });

    const read = await summary(caller, { scope: "me", since });
    expect(read.period.until).toBe(read.refreshed_at);
    expect(read.session_count).toBe(1);
    expect(read.run_seconds).toBeGreaterThanOrEqual(30);
    expect(read.run_seconds).toBeLessThan(120);
    expect(read.cost_complete).toBe(false);
  });
});

// What the console does: signed in with a cookie, through the route's scope
// check and then the service's own.
integration("installation figures over HTTP on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let app: ReturnType<typeof createApiApp>;
  const workspaceId = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const cookies = {} as Record<WorkspaceRole, string>;
  // Bearer secrets of a personal key the member made, an agent key and an
  // operator key.
  const keySecrets = {} as Record<"personal" | "agent" | "operator", string>;
  let memberId = "";

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "usage_summary_http" });
    pool = new Pool({ connectionString: database.url, max: 5 });
    const db = drizzle(pool, { schema });
    const identity = new DatabaseIdentityStore(db);
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    });
    const auth = {
      identity,
      passwords: new PasswordChecks(),
    };
    app = createApiApp({
      keyStore: new DatabaseApiKeyStore(db),
      identity,
      authorization,
      registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
      registerRoutes: (router) =>
        registerUsageRoutes(
          router,
          createUsageService({
            authorization,
            reader: createPostgresUsageReader(db),
            limits: {
              executionSeats: { seats: 10, basis: "configured" },
              storageLimitBytes: 1_073_741_824,
              maxTurnSeconds: 3600,
              sessionCostLimitUsd: 2.5,
              sessionTokenLimit: null,
              providerMaxRetries: 2,
            },
          }),
        ),
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    const hash = await Bun.password.hash(secret, { algorithm: "argon2id" });
    for (const role of ["admin", "member"] as const) {
      const [user] = await db
        .insert(users)
        .values({
          id: crypto.randomUUID(),
          email: `${role}@example.com`,
          passwordHash: hash,
          displayName: role,
        })
        .returning({ id: users.id });
      if (!user) throw new Error("no user");
      await db
        .insert(memberships)
        .values({ workspaceId, userId: user.id, role });
      const login = await app.request("/v1/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "werft-web",
        },
        body: JSON.stringify({
          email: `${role}@example.com`,
          password: secret,
        }),
      });
      expect(login.status).toBe(200);
      cookies[role] =
        (login.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
      if (role === "member") memberId = user.id;
    }
    const agentId = crypto.randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "bot",
      name: "Bot",
    });
    for (const kind of ["personal", "agent", "operator"] as const) {
      const secret = generateApiKey();
      keySecrets[kind] = secret;
      await createApiKey(db, {
        id: crypto.randomUUID(),
        // An operator key stands outside every workspace.
        ownerId: kind === "operator" ? crypto.randomUUID() : workspaceId,
        keyHash: hashApiKey(secret),
        scopes: ["sessions:read", "sessions:write"],
        workspaceId: kind === "operator" ? null : workspaceId,
        kind,
        agentId: kind === "agent" ? agentId : null,
        createdByUserId: kind === "personal" ? memberId : null,
      });
    }
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const get = (path: string, role: WorkspaceRole) =>
    app.request(path, {
      headers: {
        Cookie: cookies[role],
        "X-Requested-With": "werft-web",
      },
    });

  // The series, breakdown, tool-call and people reads refuse a period over 366 days
  // when `until` is absent, so a fixed date would turn red once it ages out.
  const recentSince = () =>
    new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

  test("admins read GET /v1/limits and scope=installation; a member gets 403", async () => {
    const installation =
      "/v1/usage/summary?scope=installation&since=2026-10-01";
    const tools = "/v1/usage/tools?scope=installation&since=2026-10-01";
    for (const [role, status] of [
      ["admin", 200],
      ["member", 403],
    ] as const) {
      for (const path of [
        "/v1/limits",
        "/v1/limits?scope=installation",
        installation,
        tools,
        "/v1/usage/outcomes?scope=installation&since=2026-10-01",
        "/v1/usage/achievements?scope=installation&since=2026-10-01",
        `/v1/usage/series?scope=installation&since=${recentSince()}`,
        `/v1/usage/breakdown?scope=installation&since=${recentSince()}&by=agent`,
        `/v1/usage/tools/Bash/calls?scope=installation&since=${recentSince()}`,
        // The people of the workspace, with no agent named.
        `/v1/usage/people?since=${recentSince()}`,
      ]) {
        const response = await get(path, role);
        expect(response.status, `${role} ${path}`).toBe(status);
        if (status === 403) {
          expect(
            apiErrorResponseSchema.parse(await response.json()).error.code,
          ).toBe("FORBIDDEN");
        }
      }
      // The per-session limits and their own figure are everyone's.
      const limits = await get("/v1/limits?scope=me", role);
      expect(limits.status, role).toBe(200);
      expect(memberLimitsResponseSchema.parse(await limits.json())).toEqual({
        scope: "me",
        refreshed_at: expect.any(String),
        limits: {
          max_turn_seconds: expect.any(Number),
          session_cost_limit_usd: expect.any(String),
          session_token_limit: null,
        },
      });
      const me = await get("/v1/usage/summary?scope=me&since=2026-10-01", role);
      expect(me.status, role).toBe(200);
      expect(usageSummaryResponseSchema.parse(await me.json())).toMatchObject({
        scope: "me",
        session_count: 0,
      });
      const myTools = await get(
        "/v1/usage/tools?scope=me&since=2026-10-01",
        role,
      );
      expect(myTools.status, role).toBe(200);
      const none = usageToolsResponseSchema.parse(await myTools.json());
      expect(none).toMatchObject({ tools: [], findings: [] });
      // A day with no calls is still a day: every one is zero, none missing.
      const days = none.per_day ?? [];
      expect(days.length).toBeGreaterThan(0);
      expect(days.every((d) => d.calls === 0 && d.failed === 0)).toBe(true);
    }
  });

  // What the "my usage" screen reads: a member's own figures, whichever the
  // chart (series), the split (breakdown) or the outcomes.
  test("a member reads their own series, breakdown and outcomes with scope=me", async () => {
    for (const role of ["member", "admin"] as const) {
      const series = await get(
        `/v1/usage/series?scope=me&since=${recentSince()}`,
        role,
      );
      expect(series.status, `${role} series`).toBe(200);
      expect(
        usageSeriesResponseSchema.parse(await series.json()).buckets.length,
        `${role} series`,
      ).toBeGreaterThan(0);
      const breakdown = await get(
        `/v1/usage/breakdown?scope=me&since=${recentSince()}&by=agent`,
        role,
      );
      expect(breakdown.status, `${role} breakdown`).toBe(200);
      expect(
        usageBreakdownResponseSchema.parse(await breakdown.json()),
        `${role} breakdown`,
      ).toMatchObject({ rows: [], totals: { session_count: 0 } });
      const outcomes = await get(
        `/v1/usage/outcomes?scope=me&since=${recentSince()}`,
        role,
      );
      expect(outcomes.status, `${role} outcomes`).toBe(200);
      expect(
        usageOutcomesResponseSchema.parse(await outcomes.json()).scope,
        `${role} outcomes`,
      ).toBe("me");
    }
  });

  // The usage screen is the console's: no key reads its own figure, even the
  // member's personal key, while the member's cookie does.
  test("every key kind gets 403 web_session_required on scope=me; the member's cookie gets 200", async () => {
    const path = "/v1/usage/summary?scope=me&since=2026-10-01";
    for (const [kind, secret] of Object.entries(keySecrets)) {
      const refused = await app.request(path, {
        headers: { Authorization: `Bearer ${secret}` },
      });
      expect(refused.status, kind).toBe(403);
      expect(
        apiErrorResponseSchema.parse(await refused.json()).error,
        kind,
      ).toMatchObject({
        code: "FORBIDDEN",
        details: { reason_code: "web_session_required" },
      });
    }
    const allowed = await get(path, "member");
    expect(allowed.status).toBe(200);
    expect(usageSummaryResponseSchema.parse(await allowed.json()).scope).toBe(
      "me",
    );
  });
});
