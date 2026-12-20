import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  agentAdminChangeResponseSchema,
  apiErrorResponseSchema,
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  listAdministeredAgentsResponseSchema,
  listMyTeamsResponseSchema,
  listTeamsResponseSchema,
  teamChangeResponseSchema,
  teamDetailSchema,
  teamPublicDetailSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  authzDecisions,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentAdminStore,
  createPostgresAgentStore,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresTeamStore,
  DatabaseIdentityStore,
  memberships,
  receipts,
  users,
} from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createAgentAdminService,
  createAgentService,
  createAuthorizationPolicy,
  createTeamService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { and, eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { liveSetupToken } from "../testing/setup-link.ts";
import type { SlackChannelSearchService } from "../wiring/chat-slack.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerTeamRoutes } from "./routes/access-control/teams.ts";
import { registerAgentRoutes } from "./routes/agents/agents.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const PASSWORD = "an adequately long password";

const catalog: SessionCatalog = { connections: {}, repositories: {} };

const card = {
  role: "리뷰어",
  instructions: "변경을 읽고 위험을 요약한다.",
  language: "ko" as const,
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
  rules: [],
};

// Design 4.7 and scenario b over HTTP: an owner puts a member in a team,
// names the team an agent's admin, and the member's hold on the agent
// follows the team from one request to the next.
integration("teams as agent admins over HTTP on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "teams_api" });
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

  const send = (method: string, path: string, cookie: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  async function errorOf(response: Response) {
    return apiErrorResponseSchema.parse(await response.json()).error;
  }

  async function login(email: string) {
    const response = await app.request("/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "werft-web",
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    return (response.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
  }

  async function addUser(email: string, role: "member" | "admin") {
    const [user] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email,
        passwordHash: await Bun.password.hash(PASSWORD, {
          algorithm: "argon2id",
        }),
        displayName: email,
      })
      .returning({ id: users.id });
    if (!user) throw new Error("no user");
    await db.insert(memberships).values({ workspaceId, userId: user.id, role });
    return user.id;
  }

  let workspaceId = "";
  let owner = "";
  let ownerId = "";
  let admin = "";
  let member = "";
  let memberId = "";
  let agentId = "";
  let teamId = "";

  async function myTeams(cookie: string) {
    const response = await send("GET", "/v1/my-teams", cookie);
    expect(response.status).toBe(200);
    return listMyTeamsResponseSchema.parse(await response.json()).items;
  }

  const editCard = (instructions: string) =>
    send("PATCH", `/v1/agents/${agentId}`, member, {
      card: { ...card, instructions },
    });

  test("setup: an owner with an agent, an admin and a member", async () => {
    const boot = await app.request("/v1/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setup_token: await liveSetupToken(db),
        email: "owner@example.com",
        password: PASSWORD,
        display_name: "Owner",
        workspace_name: "Acme",
        workspace_slug: "acme",
      }),
    });
    expect(boot.status).toBe(201);
    const bootstrapped = bootstrapResponseSchema.parse(await boot.json());
    workspaceId = bootstrapped.workspace.id;
    ownerId = bootstrapped.user_id;
    owner = await login("owner@example.com");
    await addUser("admin@example.com", "admin");
    memberId = await addUser("member@example.com", "member");
    admin = await login("admin@example.com");
    member = await login("member@example.com");
    // The agent's managing team holds someone else, so the member stays
    // outside. With no one in it, the agent would have no admin.
    const managing = await send("POST", "/v1/teams", owner, {
      name: "research",
    });
    expect(managing.status).toBe(201);
    const managingId = teamChangeResponseSchema.parse(await managing.json())
      .team.id;
    const create = () =>
      send("POST", "/v1/agents", owner, {
        slug: "research",
        name: "research",
        managing_team_id: managingId,
        card,
      });
    const empty = await create();
    expect(empty.status).toBe(409);
    expect(await errorOf(empty)).toMatchObject({
      code: "LAST_AGENT_ADMIN",
      details: { agent_ids: [] },
    });
    const keeper = await addUser("keeper@example.com", "member");
    expect(
      (
        await send("POST", `/v1/teams/${managingId}/members`, owner, {
          user_id: keeper,
        })
      ).status,
    ).toBe(200);
    const created = await create();
    expect(created.status).toBe(201);
    agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  });

  test("a member cannot touch the agent nor any team", async () => {
    const refused = await editCard("v2");
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      details: { reason_code: "role" },
    });
    const create = await send("POST", "/v1/teams", member, { name: "mine" });
    expect(create.status).toBe(403);
    expect(await errorOf(create)).toMatchObject({
      details: { reason_code: "role" },
    });
    // Reading which teams there are is every member's.
    expect((await send("GET", "/v1/teams", member)).status).toBe(200);
    expect(await myTeams(member)).toEqual([]);
  });

  test("an owner makes a team, adds the member at once and names the team the agent's admin", async () => {
    const created = await send("POST", "/v1/teams", owner, {
      name: "research admins",
    });
    expect(created.status).toBe(201);
    teamId = teamChangeResponseSchema.parse(await created.json()).team.id;
    const duplicate = await send("POST", "/v1/teams", admin, {
      name: "research admins",
    });
    expect(duplicate.status).toBe(409);

    const added = await send("POST", `/v1/teams/${teamId}/members`, owner, {
      user_id: memberId,
    });
    expect(added.status).toBe(200);
    const { receipt_id } = teamChangeResponseSchema.parse(await added.json());
    // The added person's notice: a receipt naming them and the team.
    const [notice] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, receipt_id ?? ""));
    expect(notice).toMatchObject({
      operation: "add_team_member",
      status: "succeeded",
      targetRef: { user_id: memberId, workspace_id: workspaceId },
      result: { team_id: teamId, team_name: "research admins" },
    });
    expect(notice?.actor).toMatchObject({ actor_user_id: ownerId });

    const detail = teamDetailSchema.parse(
      await (await send("GET", `/v1/teams/${teamId}`, admin)).json(),
    );
    expect(detail.members.map((m) => m.user_id)).toEqual([memberId]);
    expect(await myTeams(member)).toEqual([
      { id: teamId, name: "research admins", role: "member" },
    ]);
    expect(await myTeams(admin)).toEqual([]);
    // The member reads their own team whole, read only; any other team by
    // its public view.
    const own = await send("GET", `/v1/teams/${teamId}`, member);
    expect(own.status).toBe(200);
    expect(teamDetailSchema.parse(await own.json())).toEqual(detail);
    const elsewhere = await send("POST", "/v1/teams", owner, {
      name: "elsewhere",
    });
    const otherTeam = teamChangeResponseSchema.parse(await elsewhere.json())
      .team.id;
    expect(
      (
        await send("POST", `/v1/teams/${otherTeam}/members`, owner, {
          user_id: ownerId,
        })
      ).status,
    ).toBe(200);
    const other = await send("GET", `/v1/teams/${otherTeam}`, member);
    expect(other.status).toBe(200);
    expect(teamPublicDetailSchema.parse(await other.json()).members).toEqual([
      { user_id: ownerId, display_name: "Owner", role: "member" },
    ]);
    const listed = await send("GET", "/v1/teams", member);
    expect(
      listTeamsResponseSchema
        .parse(await listed.json())
        .items.map((team) => [team.id, team.member_count]),
    ).toEqual(
      expect.arrayContaining([
        [teamId, 1],
        [otherTeam, 1],
      ]),
    );
    expect((await send("DELETE", `/v1/teams/${otherTeam}`, owner)).status).toBe(
      200,
    );

    // Still nothing on the agent until the team is named its admin.
    expect((await editCard("v2")).status).toBe(403);
    const named = await send("POST", `/v1/agents/${agentId}/admins`, owner, {
      team_id: teamId,
    });
    expect(named.status).toBe(200);
    expect(
      agentAdminChangeResponseSchema.parse(await named.json()).admins.teams,
    ).toMatchObject([{ team_id: teamId, name: "research admins" }]);
  });

  test("the team's member administers the agent, and sees it as theirs", async () => {
    expect((await editCard("v2")).status).toBe(200);
    const mine = listAdministeredAgentsResponseSchema.parse(
      await (await send("GET", "/v1/administered-agents", member)).json(),
    );
    expect(mine.items.map((a) => a.id)).toEqual([agentId]);
    // Administering the agent is not managing teams.
    expect(
      (
        await send("PATCH", `/v1/teams/${teamId}`, member, {
          name: "taken over",
        })
      ).status,
    ).toBe(403);
    expect(
      (await send("DELETE", `/v1/teams/${teamId}/members/${memberId}`, member))
        .status,
    ).toBe(403);
  });

  test("out of the team, the next request is refused", async () => {
    const removed = await send(
      "DELETE",
      `/v1/teams/${teamId}/members/${memberId}`,
      owner,
    );
    expect(removed.status).toBe(200);
    const [leaving] = await db
      .select()
      .from(receipts)
      .where(
        eq(
          receipts.id,
          teamChangeResponseSchema.parse(await removed.json()).receipt_id ?? "",
        ),
      );
    expect(leaving).toMatchObject({
      operation: "remove_team_member",
      status: "succeeded",
      targetRef: { user_id: memberId, workspace_id: workspaceId },
    });
    expect(leaving?.actor).toMatchObject({ actor_user_id: ownerId });
    const refused = await editCard("v3");
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      details: { reason_code: "role" },
    });
    expect(
      listAdministeredAgentsResponseSchema.parse(
        await (await send("GET", "/v1/administered-agents", member)).json(),
      ).items,
    ).toEqual([]);
    expect(await myTeams(member)).toEqual([]);
    // Out of it, the team reads as any other team does.
    const gone = await send("GET", `/v1/teams/${teamId}`, member);
    expect(gone.status).toBe(200);
    expect(teamPublicDetailSchema.parse(await gone.json()).members).toEqual([]);
  });

  test("back in, then the team deleted: refused again", async () => {
    await send("POST", `/v1/teams/${teamId}/members`, owner, {
      user_id: memberId,
    });
    expect((await editCard("v3")).status).toBe(200);
    expect(await myTeams(member)).toHaveLength(1);
    expect((await send("DELETE", `/v1/teams/${teamId}`, admin)).status).toBe(
      200,
    );
    expect(await myTeams(member)).toEqual([]);
    const refused = await editCard("v4");
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      details: { reason_code: "role" },
    });
    expect((await send("GET", `/v1/teams/${teamId}`, owner)).status).toBe(404);
    expect((await send("GET", `/v1/teams/${teamId}`, member)).status).toBe(404);
  });

  test("every team change and refusal went through the decision log", async () => {
    const rows = await db
      .select({
        outcome: authzDecisions.outcome,
        reason: authzDecisions.reasonCode,
        actor: authzDecisions.actorUserId,
      })
      .from(authzDecisions)
      .where(
        and(
          eq(authzDecisions.action, "team.manage"),
          eq(authzDecisions.workspaceId, workspaceId),
        ),
      );
    expect(
      rows.filter((r) => r.actor === memberId && r.outcome === "deny"),
    ).not.toHaveLength(0);
    expect(rows.filter((r) => r.outcome === "allow").length).toBeGreaterThan(4);
    const agentRefusals = await db
      .select({ reason: authzDecisions.reasonCode })
      .from(authzDecisions)
      .where(
        and(
          eq(authzDecisions.action, "agent.manage"),
          eq(authzDecisions.actorUserId, memberId),
          eq(authzDecisions.outcome, "deny"),
        ),
      );
    expect(agentRefusals.length).toBeGreaterThanOrEqual(4);
    const operations = (
      await db
        .select({ operation: receipts.operation })
        .from(receipts)
        .where(eq(receipts.ownerId, workspaceId))
    ).map((r) => r.operation);
    for (const operation of [
      "create_team",
      "add_team_member",
      "remove_team_member",
      "add_agent_admin",
      "delete_team",
    ]) {
      expect(operations).toContain(operation);
    }
  });

  test("both team lists page by name; a bad cursor or limit is 400", async () => {
    for (const name of ["c", "a", "b"]) {
      const created = await send("POST", "/v1/teams", owner, { name });
      expect(created.status).toBe(201);
      const { team } = teamChangeResponseSchema.parse(await created.json());
      if (name !== "b") {
        await send("POST", `/v1/teams/${team.id}/members`, owner, {
          user_id: memberId,
        });
      }
    }
    async function walk(path: string, cookie: string) {
      const pages: string[][] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor ? `&cursor=${cursor}` : "";
        const response = await send("GET", `${path}?limit=1${query}`, cookie);
        expect(response.status).toBe(200);
        const page = (
          path === "/v1/teams"
            ? listTeamsResponseSchema
            : listMyTeamsResponseSchema
        ).parse(await response.json());
        pages.push(page.items.map((team) => team.name));
        cursor = page.next_cursor;
      } while (cursor);
      return pages;
    }
    expect(await walk("/v1/teams", admin)).toEqual([
      ["a"],
      ["b"],
      ["c"],
      ["research"],
    ]);
    expect(await walk("/v1/my-teams", member)).toEqual([["a"], ["c"]]);
    for (const [path, cookie] of [
      ["/v1/teams", owner],
      ["/v1/my-teams", member],
    ] as const) {
      for (const bad of ["?cursor=not-a-cursor", "?limit=0", "?limit=101"]) {
        const response = await send("GET", `${path}${bad}`, cookie);
        expect(response.status, `${path}${bad}`).toBe(400);
        expect((await errorOf(response)).code).toBe("BAD_REQUEST");
      }
    }
  });

  test("a team's member list carries each person's workspace state: null while active, the disabling time once disabled", async () => {
    const active = await addUser("active@example.com", "member");
    const leaving = await addUser("leaving@example.com", "member");
    const created = await send("POST", "/v1/teams", owner, {
      name: "state view",
    });
    const { team } = teamChangeResponseSchema.parse(await created.json());
    for (const user_id of [active, leaving])
      expect(
        (await send("POST", `/v1/teams/${team.id}/members`, owner, { user_id }))
          .status,
      ).toBe(200);
    const read = async () =>
      teamDetailSchema.parse(
        await (await send("GET", `/v1/teams/${team.id}`, owner)).json(),
      ).members;
    expect((await read()).map((m) => m.disabled_at)).toEqual([null, null]);

    const disabledAt = new Date("2026-11-01T00:00:00Z");
    await db
      .update(memberships)
      .set({ disabledAt })
      .where(eq(memberships.userId, leaving));
    const stateOf = Object.fromEntries(
      (await read()).map((m) => [m.user_id, m.disabled_at]),
    );
    expect(stateOf).toEqual({
      [active]: null,
      [leaving]: disabledAt.toISOString(),
    });
  });

  const teamList = async (cookie: string) => {
    const response = await send("GET", "/v1/teams?limit=100", cookie);
    expect(response.status).toBe(200);
    return listTeamsResponseSchema.parse(await response.json()).items;
  };

  test("every member reads each team's active leads by name alone, an admin the same list", async () => {
    const emails = {
      first: "lead-first@example.com",
      second: "lead-second@example.com",
      plain: "lead-plain@example.com",
      off: "lead-off@example.com",
    };
    const first = await addUser(emails.first, "member");
    const second = await addUser(emails.second, "member");
    const plain = await addUser(emails.plain, "member");
    const off = await addUser(emails.off, "member");
    for (const [id, displayName] of [
      [first, "가"],
      [second, "나"],
    ] as const) {
      await db.update(users).set({ displayName }).where(eq(users.id, id));
    }
    const made = async (name: string) =>
      teamChangeResponseSchema.parse(
        await (await send("POST", "/v1/teams", owner, { name })).json(),
      ).team.id;
    const staffed = await made("leads view");
    const leaderless = await made("leads none");
    for (const [id, role] of [
      [first, "lead"],
      [second, "lead"],
      [plain, "member"],
      [off, "lead"],
    ] as const) {
      expect(
        (
          await send("POST", `/v1/teams/${staffed}/members`, owner, {
            user_id: id,
          })
        ).status,
      ).toBe(200);
      if (role === "lead") {
        expect(
          (
            await send("PATCH", `/v1/teams/${staffed}/members/${id}`, owner, {
              role,
            })
          ).status,
        ).toBe(200);
      }
    }
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, off));

    for (const [who, cookie] of [
      ["member", member],
      ["admin", admin],
    ] as const) {
      const items = await teamList(cookie);
      const leads = items.find((item) => item.id === staffed)?.leads;
      expect(leads, who).toEqual([
        { user_id: first, display_name: "가" },
        { user_id: second, display_name: "나" },
      ]);
      for (const lead of leads ?? []) {
        expect(Object.keys(lead), who).toEqual(["user_id", "display_name"]);
      }
      expect(items.find((item) => item.id === leaderless)?.leads, who).toEqual(
        [],
      );
      const wire = JSON.stringify(items);
      for (const email of Object.values(emails)) {
        expect(wire, who).not.toContain(email);
      }
    }
  });

  test("a member's four team writes are 403 FORBIDDEN and change nothing; an admin's four pass", async () => {
    const created = await send("POST", "/v1/teams", owner, {
      name: "write target",
    });
    const target = teamChangeResponseSchema.parse(await created.json()).team.id;
    const shape = async () =>
      (await teamList(admin)).map((team) => [
        team.id,
        team.name,
        team.member_count,
        team.revision,
      ]);
    const before = await shape();

    for (const response of [
      await send("POST", "/v1/teams", member, { name: "member made" }),
      await send("PATCH", `/v1/teams/${target}`, member, {
        name: "member renamed",
      }),
      await send("POST", `/v1/teams/${target}/members`, member, {
        user_id: memberId,
      }),
      await send("DELETE", `/v1/teams/${target}`, member),
    ]) {
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe("FORBIDDEN");
    }
    expect(await shape()).toEqual(before);
    expect((await send("GET", `/v1/teams/${target}`, owner)).status).toBe(200);

    expect(
      (await send("POST", "/v1/teams", admin, { name: "admin made" })).status,
    ).toBe(201);
    expect(
      (
        await send("PATCH", `/v1/teams/${target}`, admin, {
          name: "admin renamed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await send("POST", `/v1/teams/${target}/members`, admin, {
          user_id: memberId,
        })
      ).status,
    ).toBe(200);
    expect((await send("DELETE", `/v1/teams/${target}`, admin)).status).toBe(
      200,
    );
    expect((await send("GET", `/v1/teams/${target}`, owner)).status).toBe(404);
  });
});
