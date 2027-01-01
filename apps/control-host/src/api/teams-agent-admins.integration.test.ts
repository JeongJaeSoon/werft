import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  bootstrapResponseSchema,
  SESSION_SCOPE_VALUES,
  type SessionScope,
  teamChangeResponseSchema,
} from "@werft-ai/contracts";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentAdminStore,
  createPostgresAgentStore,
  createPostgresAgentUsageStore,
  createPostgresDecisionLog,
  createPostgresManagingTeamStore,
  createPostgresTeamStore,
  memberships,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  createAgentAdminService,
  createAgentService,
  createAgentUsageService,
  createAuthorizationPolicy,
  createManagingTeamService,
  createTeamService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  asCookie,
  bearer,
  REVIEWER_CARD,
  type TestApiSend,
  testApiApp,
} from "../testing/api-app.ts";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { issuePersonalKey } from "../testing/personal-key.ts";
import { liveSetupToken } from "../testing/setup-link.ts";
import type { SlackChannelSearchService } from "../wiring/chat-slack.ts";
import { generateApiKey, hashApiKey } from "./keys.ts";
import { registerAgentUsageRoutes } from "./routes/access-control/agent-usage.ts";
import { registerTeamRoutes } from "./routes/access-control/teams.ts";
import { registerAgentRoutes } from "./routes/agents/agents.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const ALL = [...SESSION_SCOPE_VALUES] as SessionScope[];

const catalog: SessionCatalog = { connections: {}, repositories: {} };

const card = REVIEWER_CARD;

// Every team and agent-admin route refuses an API key of any kind, and
// refuses it before it writes: the same requests by an owner's cookie, and
// the agent's own manager's for the agent routes, are the ones that change rows.
integration("teams and agent managers refuse every API key over HTTP", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let send: TestApiSend;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "team_admin_keys" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    ({ send } = testApiApp(db, ({ db }) => {
      const authorization = createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      });
      return {
        authorization,
        routes: (router) => {
          registerAgentRoutes(
            router,
            createAgentService({
              authorization,
              store: createPostgresAgentStore(db),
              catalog,
              runtimes: TEST_RUNTIMES,
              relationTo: createDatabaseAgentAuthority(db).relationTo,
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
            createManagingTeamService({
              authorization,
              store: createPostgresManagingTeamStore(db),
            }),
            // Nothing here searches Slack.
            {} as SlackChannelSearchService,
          );
        },
      };
    }));
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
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

  test("no key of any kind changes a team or an agent's managers; an owner's cookie and the agent's manager's do", async () => {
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
    // Its manager, who stays.
    await addToTeam(owner, teamId, keeperB);
    await addToTeam(owner, teamId, teamVictim);
    const otherManagingId = await makeTeam(owner, "other managing");
    await addToTeam(owner, otherManagingId, keeperB);
    // Deleted last by the owner; it manages no agent and lends no authority.
    const doomedId = await makeTeam(owner, "doomed");
    // Lent to the agent as an additional team: a request takes it back.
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
        await send("POST", `/v1/agents/${agentId}/managers`, asCookie(owner), {
          user_id: agentAdmin,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await send(
          "POST",
          `/v1/agents/${agentId}/additional-teams`,
          asCookie(owner),
          {
            team_id: lentId,
          },
        )
      ).status,
    ).toBe(200);

    // An agent no one live administers: its creator is taken off its owners,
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
    };

    // Reading the teams is the console's too: the owner's own personal key is
    // refused before any service, the owner's cookie reads them.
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
        body: { role: "manager" },
      },
      {
        name: "remove team member",
        method: "DELETE",
        path: `/v1/teams/${teamId}/members/${teamVictim}`,
        body: undefined,
      },
      {
        name: "add agent manager",
        method: "POST",
        path: `/v1/agents/${agentId}/managers`,
        body: { user_id: adminVictim },
      },
      {
        name: "remove agent manager",
        method: "DELETE",
        path: `/v1/agents/${agentId}/managers/${agentAdmin}`,
        body: undefined,
      },
      {
        name: "managing team",
        method: "PUT",
        path: `/v1/agents/${agentId}/managing-team`,
        // The owners the requests around it add and take back go over.
        body: {
          team_id: otherManagingId,
          keep: {
            manager_user_ids: [adminVictim],
            additional_team_ids: [lentId],
          },
        },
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
        name: "assign ownerless agent manager",
        method: "POST",
        path: `/v1/agents-without-manager/${orphanId}/assignment`,
        body: { user_id: heir },
      },
      {
        name: "lend a team as agent manager",
        method: "POST",
        path: `/v1/agents/${agentId}/additional-teams`,
        body: { team_id: loanId },
      },
      {
        name: "take back an additional team",
        method: "DELETE",
        path: `/v1/agents/${agentId}/additional-teams/${lentId}`,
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

    // The same requests by an owner's cookie.
    const byAdmin = refusedRequests.map(() => 200);
    /** The revision a screen shows with what a move to this team would cut. */
    const moveRevision = async (cookie: string, toTeamId: string) => {
      const preview = await send(
        "GET",
        `/v1/agents/${agentId}/managing-team/change?team_id=${toTeamId}`,
        asCookie(cookie),
      );
      expect(preview.status).toBe(200);
      return ((await preview.json()) as { revision: string }).revision;
    };
    const adminSuccess = async (index: number) => {
      const request = refusedRequests[index];
      if (!request) throw new Error("no request");
      const done = await send(
        request.method,
        request.path,
        { ...asCookie(owner), ...request.headers },
        request.name === "managing team"
          ? {
              ...request.body,
              expected_revision: await moveRevision(owner, otherManagingId),
            }
          : request.body,
      );
      expect({ name: request.name, status: done.status }).toEqual({
        name: request.name,
        status: byAdmin[index] ?? 0,
      });
    };
    // The team requests, then the agent's: removing the agent's manager last,
    // so the agent still has the owner the later requests need. Deleting a
    // team is the very last.
    for (const index of [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 9]) {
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

    // The agent's own manager, a plain member, by their cookie: the agent's
    // routes only. The manager an owner removed above is put back first.
    expect(
      (
        await send("POST", `/v1/agents/${agentId}/managers`, asCookie(owner), {
          user_id: agentAdmin,
        })
      ).status,
    ).toBe(200);
    // An agent's manager who is not a workspace owner may name only a team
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
    // The answer tells the screen what they may do, read from the same rows.
    const read = await send(
      "GET",
      `/v1/agents/${agentId}`,
      asCookie(agentAdminCookie),
    );
    const { actions } = (await read.json()) as { actions?: string[] };
    expect(actions).toContain("agent.manage");
    expect(actions).not.toContain("agent.budget.manage");
    const asAgentAdmin: [string, string, unknown, HeadersInit?][] = [
      ["POST", `/v1/agents/${agentId}/managers`, { user_id: spare }],
      ["DELETE", `/v1/agents/${agentId}/managers/${spare}`, undefined],
      [
        "PUT",
        `/v1/agents/${agentId}/managing-team`,
        {
          team_id: managingId,
          keep: {
            manager_user_ids: [agentAdmin],
            additional_team_ids: [loanId],
          },
        },
      ],
      [
        "PUT",
        `/v1/agents/${agentId}/usage`,
        { scope: "workspace", teams: [] },
        { "If-Match": String(memberRevision) },
      ],
      ["DELETE", `/v1/agents/${agentId}/additional-teams/${loanId}`, undefined],
    ];
    for (const [method, path, body, extra] of asAgentAdmin) {
      const done = await send(
        method,
        path,
        { ...asCookie(agentAdminCookie), ...extra },
        path.endsWith("/managing-team")
          ? {
              ...(body as object),
              expected_revision: await moveRevision(
                agentAdminCookie,
                managingId,
              ),
            }
          : body,
      );
      expect({ method, path, status: done.status }).toEqual({
        method,
        path,
        status: 200,
      });
    }
    expect(await adminTeamsOf()).toEqual([]);
    // Lending a team makes its managers the agent's, so it asks for managing
    // teams as well: managing the agent is not enough.
    const lendRefused = await send(
      "POST",
      `/v1/agents/${agentId}/additional-teams`,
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
