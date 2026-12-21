import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SESSION_SCOPE_VALUES,
  type SessionScope,
  teamChangeResponseSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentAdminStore,
  createPostgresAgentStore,
  createPostgresAgentUsageStore,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresTeamStore,
  DatabaseIdentityStore,
  memberships,
  users,
} from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createAgentAdminService,
  createAgentService,
  createAgentUsageService,
  createAuthorizationPolicy,
  createTeamService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { issuePersonalKey } from "../testing/personal-key.ts";
import { liveSetupToken } from "../testing/setup-link.ts";
import type { SlackChannelSearchService } from "../wiring/chat-slack.ts";
import { createApiApp } from "./app.ts";
import {
  DatabaseApiKeyStore,
  generateApiKey,
  hashApiKey,
  issueApiKey,
} from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import { registerAgentUsageRoutes } from "./routes/access-control/agent-usage.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerTeamRoutes } from "./routes/access-control/teams.ts";
import { registerAgentRoutes } from "./routes/agents/agents.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const ALL = [...SESSION_SCOPE_VALUES] as SessionScope[];

const catalog: SessionCatalog = { connections: {}, repositories: {} };

const card = {
  role: "리뷰어",
  instructions: "변경을 읽고 위험을 요약한다.",
  language: "ko" as const,
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
  rules: [],
};

// Every team and agent-admin route refuses an API key of any kind, and
// refuses it before it writes: the same requests by an admin's cookie, and
// the agent's own admin's for the agent routes, are the ones that change rows.
integration("teams and agent admins refuse every API key over HTTP", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "team_admin_keys" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    const identity = new DatabaseIdentityStore(db);
    const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
    const auth = {
      identity,
      passwords: new PasswordChecks(),
      logger,
    };
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    });
    app = createApiApp({
      logger,
      keyStore: new DatabaseApiKeyStore(db),
      identity,
      authorization,
      registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
      registerRoutes: (router) => {
        registerAuthRoutes(router, auth);
        registerAgentRoutes(
          router,
          createAgentService({
            authorization,
            store: createPostgresAgentStore(db),
            catalog,
            credentials: createPostgresCredentialBindingStore(db),
            runtimes: TEST_RUNTIMES,
          }),
        );
        registerAgentUsageRoutes(
          router,
          createAgentUsageService({
            authorization,
            store: createPostgresAgentUsageStore(db),
          }),
        );
        registerTeamRoutes(
          router,
          createTeamService({
            authorization,
            store: createPostgresTeamStore(db),
          }),
          createAgentAdminService({
            authorization,
            store: createPostgresAgentAdminStore(db),
          }),
          // Nothing here searches Slack.
          {} as SlackChannelSearchService,
        );
      },
    });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const send = (
    method: string,
    path: string,
    headers: HeadersInit,
    body?: unknown,
  ) =>
    app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const bearer = (secret: string) => ({ Authorization: `Bearer ${secret}` });
  const asCookie = (cookie: string) => ({
    Cookie: cookie,
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  });

  // This test's own password, made for the run.
  const password = crypto.randomUUID();

  async function login(email: string) {
    const response = await send(
      "POST",
      "/v1/auth/login",
      { "X-Requested-With": "werft-web" },
      { email, password },
    );
    expect(response.status).toBe(200);
    return (response.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
  }

  let workspaceId = "";
  let ownerId = "";

  async function addUser(email: string) {
    const [user] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email,
        passwordHash: await Bun.password.hash(password, {
          algorithm: "argon2id",
        }),
        displayName: email,
      })
      .returning({ id: users.id });
    if (!user) throw new Error("no user");
    await db
      .insert(memberships)
      .values({ workspaceId, userId: user.id, role: "member" });
    return user.id;
  }

  async function makeTeam(cookie: string, name: string) {
    const created = await send("POST", "/v1/teams", asCookie(cookie), { name });
    expect(created.status).toBe(201);
    return teamChangeResponseSchema.parse(await created.json()).team.id;
  }

  async function addToTeam(cookie: string, teamId: string, userId: string) {
    const added = await send(
      "POST",
      `/v1/teams/${teamId}/members`,
      asCookie(cookie),
      { user_id: userId },
    );
    expect(added.status).toBe(200);
  }

  async function rows() {
    return {
      teams: await db
        .select()
        .from(schema.memberTeams)
        .orderBy(schema.memberTeams.id),
      teamMembers: await db
        .select()
        .from(schema.memberTeamMembers)
        .orderBy(schema.memberTeamMembers.id),
      agents: await db
        .select({
          id: schema.agents.id,
          managingTeamId: schema.agents.managingTeamId,
        })
        .from(schema.agents)
        .orderBy(schema.agents.id),
      admins: await db
        .select()
        .from(schema.agentAdmins)
        .orderBy(schema.agentAdmins.userId),
      adminTeams: await db
        .select()
        .from(schema.agentAdminTeams)
        .orderBy(schema.agentAdminTeams.teamId),
      budgets: await db
        .select()
        .from(schema.budgetLimits)
        .orderBy(schema.budgetLimits.subject, schema.budgetLimits.subjectId),
      usage: await db.select().from(schema.agentUsage),
      usageTargets: await db
        .select()
        .from(schema.agentUsageTargets)
        .orderBy(schema.agentUsageTargets.id),
      receipts: (
        await db.select({ id: schema.receipts.id }).from(schema.receipts)
      )
        .map((row) => row.id)
        .sort(),
    };
  }

  test("no key of any kind changes a team or an agent's admins; an admin's cookie and the agent's admin's do", async () => {
    const boot = await send(
      "POST",
      "/v1/auth/bootstrap",
      {},
      {
        setup_token: await liveSetupToken(db),
        email: "owner@example.com",
        password,
        display_name: "Owner",
        workspace_name: "Acme",
        workspace_slug: "acme",
      },
    );
    expect(boot.status).toBe(201);
    const bootstrapped = bootstrapResponseSchema.parse(await boot.json());
    workspaceId = bootstrapped.workspace.id;
    ownerId = bootstrapped.user_id;
    const owner = await login("owner@example.com");
    const agentAdmin = await addUser("agent-admin@example.com");
    const agentAdminCookie = await login("agent-admin@example.com");
    const keeper = await addUser("keeper@example.com");
    const keeperB = await addUser("keeper-b@example.com");
    const teamVictim = await addUser("team-victim@example.com");
    const spare = await addUser("spare@example.com");
    const adminVictim = await addUser("admin-victim@example.com");
    const heir = await addUser("heir@example.com");
    const soloUser = await addUser("solo@example.com");
    const lenderA = await addUser("lender-a@example.com");
    const lenderB = await addUser("lender-b@example.com");

    const managingId = await makeTeam(owner, "managing");
    await addToTeam(owner, managingId, keeper);
    const teamId = await makeTeam(owner, "target");
    await addToTeam(owner, teamId, teamVictim);
    const otherManagingId = await makeTeam(owner, "other managing");
    await addToTeam(owner, otherManagingId, keeperB);
    // Deleted last by the admin; it manages no agent and lends no authority.
    const doomedId = await makeTeam(owner, "doomed");
    // Lent to the agent as an admin team: a request takes it back.
    const lentId = await makeTeam(owner, "lent");
    await addToTeam(owner, lentId, lenderA);
    // Not yet lent: a request lends it.
    const loanId = await makeTeam(owner, "loan");
    await addToTeam(owner, loanId, lenderB);
    const soloTeamId = await makeTeam(owner, "solo");
    await addToTeam(owner, soloTeamId, soloUser);
    const channelId = `C${crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;

    const created = await send("POST", "/v1/agents", asCookie(owner), {
      slug: "research",
      name: "research",
      managing_team_id: managingId,
      card,
    });
    expect(created.status).toBe(201);
    const agentId = ((await created.json()) as { agent: { id: string } }).agent
      .id;
    expect(
      (
        await send("POST", `/v1/agents/${agentId}/admins`, asCookie(owner), {
          user_id: agentAdmin,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await send("POST", `/v1/agents/${agentId}/admins`, asCookie(owner), {
          team_id: lentId,
        })
      ).status,
    ).toBe(200);

    // An agent no one live administers: its creator is taken off its admins,
    // and its managing team's one member is switched off.
    const orphan = await send("POST", "/v1/agents", asCookie(owner), {
      slug: "orphan",
      name: "orphan",
      managing_team_id: soloTeamId,
      card,
    });
    expect(orphan.status).toBe(201);
    const orphanId = ((await orphan.json()) as { agent: { id: string } }).agent
      .id;
    await db
      .delete(schema.agentAdmins)
      .where(eq(schema.agentAdmins.agentId, orphanId));
    await db
      .update(memberships)
      .set({ disabledAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, soloUser),
        ),
      );

    const personal = await issuePersonalKey(db, {
      workspaceId,
      scopes: ALL,
      userId: ownerId,
    });
    const operator = await issueApiKey(new DatabaseApiKeyStore(db), {
      ownerId: crypto.randomUUID(),
      scopes: ALL,
    });
    const agentSecret = generateApiKey();
    await db.insert(schema.apiKeys).values({
      id: crypto.randomUUID(),
      keyHash: hashApiKey(agentSecret),
      ownerId: workspaceId,
      workspaceId,
      scopes: ["sessions:read", "sessions:write"],
      kind: "agent",
      agentId,
      createdByUserId: ownerId,
    });
    const keyHeaders = {
      personal: bearer(personal.plaintext),
      agent: bearer(agentSecret),
      operator: bearer(operator.plaintext),
    };

    // Reading the teams is the console's too: the admin's own personal key is
    // refused before any service, the admin's cookie reads them.
    const keyTeams = await send("GET", "/v1/teams", keyHeaders.personal);
    expect(keyTeams.status).toBe(403);
    expect(await keyTeams.json()).toMatchObject({
      error: {
        code: "FORBIDDEN",
        details: { reason_code: "web_session_required" },
      },
    });
    expect((await send("GET", "/v1/teams", asCookie(owner))).status).toBe(200);

    const usageRead = await send(
      "GET",
      `/v1/agents/${agentId}/usage`,
      asCookie(owner),
    );
    expect(usageRead.status).toBe(200);
    const revision = ((await usageRead.json()) as { revision: number })
      .revision;

    const refusedRequests = [
      {
        name: "create team",
        method: "POST",
        path: "/v1/teams",
        body: { name: "refused" },
      },
      {
        name: "add team member",
        method: "POST",
        path: `/v1/teams/${teamId}/members`,
        body: { user_id: spare },
      },
      {
        name: "team member role",
        method: "PATCH",
        path: `/v1/teams/${teamId}/members/${teamVictim}`,
        body: { role: "lead" },
      },
      {
        name: "remove team member",
        method: "DELETE",
        path: `/v1/teams/${teamId}/members/${teamVictim}`,
        body: undefined,
      },
      {
        name: "add agent admin",
        method: "POST",
        path: `/v1/agents/${agentId}/admins`,
        body: { user_id: adminVictim },
      },
      {
        name: "remove agent admin",
        method: "DELETE",
        path: `/v1/agents/${agentId}/admins/users/${agentAdmin}`,
        body: undefined,
      },
      {
        name: "managing team",
        method: "PUT",
        path: `/v1/agents/${agentId}/managing-team`,
        body: { team_id: otherManagingId },
      },
      {
        name: "usage",
        method: "PUT",
        path: `/v1/agents/${agentId}/usage`,
        body: { scope: "private", teams: [{ id: teamId }] },
        headers: { "If-Match": String(revision) },
      },
      {
        name: "rename team",
        method: "PATCH",
        path: `/v1/teams/${teamId}`,
        body: { name: "renamed" },
      },
      {
        name: "delete team",
        method: "DELETE",
        path: `/v1/teams/${doomedId}`,
        body: undefined,
      },
      {
        name: "team managing channel",
        method: "PUT",
        path: `/v1/teams/${teamId}/managing-slack-channel`,
        body: { channel_id: channelId },
      },
      {
        name: "team budget limit",
        method: "PUT",
        path: `/v1/teams/${teamId}/budget-limit`,
        body: { cost_usd: 5, tokens: null },
      },
      {
        name: "assign ownerless agent admin",
        method: "POST",
        path: `/v1/ownerless-agents/${orphanId}/admins`,
        body: { user_id: heir },
      },
      {
        name: "lend a team as agent admin",
        method: "POST",
        path: `/v1/agents/${agentId}/admins`,
        body: { team_id: loanId },
      },
      {
        name: "take back an admin team",
        method: "DELETE",
        path: `/v1/agents/${agentId}/admins/teams/${lentId}`,
        body: undefined,
      },
    ];

    const before = await rows();
    for (const [kind, headers] of Object.entries(keyHeaders)) {
      for (const request of refusedRequests) {
        const refused = await send(
          request.method,
          request.path,
          { ...headers, ...request.headers },
          request.body,
        );
        expect({ kind, name: request.name, status: refused.status }).toEqual({
          kind,
          name: request.name,
          status: 403,
        });
      }
    }
    expect(await rows()).toEqual(before);

    // The same requests by an admin's cookie.
    const byAdmin = refusedRequests.map(() => 200);
    const adminSuccess = async (index: number) => {
      const request = refusedRequests[index];
      if (!request) throw new Error("no request");
      const done = await send(
        request.method,
        request.path,
        { ...asCookie(owner), ...request.headers },
        request.body,
      );
      expect({ name: request.name, status: done.status }).toEqual({
        name: request.name,
        status: byAdmin[index] ?? 0,
      });
    };
    // The team requests, then the agent's: removing the agent's admin last,
    // so the agent still has the admin the later requests need. Deleting a
    // team is the very last.
    for (const index of [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 9]) {
      await adminSuccess(index);
    }
    const created2 = await send("POST", "/v1/teams", asCookie(owner), {
      name: "refused",
    });
    expect(created2.status).toBe(201);

    const teamMembersOf = async (id: string) =>
      (
        await db
          .select({ userId: schema.memberTeamMembers.userId })
          .from(schema.memberTeamMembers)
          .where(
            and(
              eq(schema.memberTeamMembers.teamId, id),
              eq(schema.memberTeamMembers.workspaceId, workspaceId),
            ),
          )
      ).map((row) => row.userId);
    expect(await teamMembersOf(teamId)).toContain(spare);
    const [agentRow] = await db
      .select({ managingTeamId: schema.agents.managingTeamId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    expect(agentRow?.managingTeamId).toBe(otherManagingId);
    const [usageRow] = await db
      .select({ scope: schema.agentUsage.scope })
      .from(schema.agentUsage)
      .where(eq(schema.agentUsage.agentId, agentId));
    expect(usageRow?.scope).toBe("private");
    const adminRows = await db
      .select({ userId: schema.agentAdmins.userId })
      .from(schema.agentAdmins)
      .where(eq(schema.agentAdmins.agentId, agentId));
    expect(adminRows.map((row) => row.userId)).toContain(adminVictim);
    expect(adminRows.map((row) => row.userId)).not.toContain(agentAdmin);

    const [teamRow] = await db
      .select({
        name: schema.memberTeams.name,
        channel: schema.memberTeams.managingSlackChannelId,
      })
      .from(schema.memberTeams)
      .where(eq(schema.memberTeams.id, teamId));
    expect(teamRow).toEqual({ name: "renamed", channel: channelId });
    const [budgetRow] = await db
      .select({
        costUsd: schema.budgetLimits.costUsd,
        tokens: schema.budgetLimits.tokens,
      })
      .from(schema.budgetLimits)
      .where(eq(schema.budgetLimits.subjectId, teamId));
    expect(budgetRow).toEqual({ costUsd: 5, tokens: null });
    const [doomedRow] = await db
      .select({ archivedAt: schema.memberTeams.archivedAt })
      .from(schema.memberTeams)
      .where(eq(schema.memberTeams.id, doomedId));
    expect(doomedRow?.archivedAt).not.toBeNull();
    const orphanAdmins = await db
      .select({ userId: schema.agentAdmins.userId })
      .from(schema.agentAdmins)
      .where(eq(schema.agentAdmins.agentId, orphanId));
    expect(orphanAdmins.map((row) => row.userId)).toEqual([heir]);
    const adminTeamsOf = async () =>
      (
        await db
          .select({ teamId: schema.agentAdminTeams.teamId })
          .from(schema.agentAdminTeams)
          .where(eq(schema.agentAdminTeams.agentId, agentId))
      ).map((row) => row.teamId);
    expect(await adminTeamsOf()).toEqual([loanId]);

    // The agent's own admin, a plain member, by their cookie: the agent's
    // routes only. The admin the owner removed above is put back first.
    expect(
      (
        await send("POST", `/v1/agents/${agentId}/admins`, asCookie(owner), {
          user_id: agentAdmin,
        })
      ).status,
    ).toBe(200);
    // An agent's admin who is not a workspace admin may name only a team
    // they are in as its managing team.
    await addToTeam(owner, managingId, agentAdmin);
    const memberUsage = await send(
      "GET",
      `/v1/agents/${agentId}/usage`,
      asCookie(agentAdminCookie),
    );
    expect(memberUsage.status).toBe(200);
    const memberRevision = ((await memberUsage.json()) as { revision: number })
      .revision;
    const asAgentAdmin: [string, string, unknown, HeadersInit?][] = [
      ["POST", `/v1/agents/${agentId}/admins`, { user_id: spare }],
      ["DELETE", `/v1/agents/${agentId}/admins/users/${spare}`, undefined],
      ["PUT", `/v1/agents/${agentId}/managing-team`, { team_id: managingId }],
      [
        "PUT",
        `/v1/agents/${agentId}/usage`,
        { scope: "workspace", teams: [] },
        { "If-Match": String(memberRevision) },
      ],
      ["DELETE", `/v1/agents/${agentId}/admins/teams/${loanId}`, undefined],
    ];
    for (const [method, path, body, extra] of asAgentAdmin) {
      const done = await send(
        method,
        path,
        { ...asCookie(agentAdminCookie), ...extra },
        body,
      );
      expect({ method, path, status: done.status }).toEqual({
        method,
        path,
        status: 200,
      });
    }
    expect(await adminTeamsOf()).toEqual([]);
    // Lending a team makes all its people admins, so it asks for managing
    // teams as well: administering the agent is not enough.
    const lendRefused = await send(
      "POST",
      `/v1/agents/${agentId}/admins`,
      asCookie(agentAdminCookie),
      { team_id: lentId },
    );
    expect(lendRefused.status).toBe(403);
    expect(await adminTeamsOf()).toEqual([]);
    // Administering the agent is not managing teams.
    const teamRefused = await send(
      "POST",
      "/v1/teams",
      asCookie(agentAdminCookie),
      { name: "taken" },
    );
    expect(teamRefused.status).toBe(403);
  });
});
