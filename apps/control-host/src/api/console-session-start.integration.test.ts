import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createAgentReleaseResponseSchema,
  createSessionResponseSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentStore,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSessionUnitOfWork,
  createPostgresWorkspaceKeyStore,
  DatabaseIdentityStore,
  memberships,
  newSessionGitHubReaders,
  receipts,
  sessions,
  users,
  workspaces,
} from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createAgentService,
  createApiKeyService,
  createAuthorizationPolicy,
  createSessionService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testCatalog,
} from "../testing/catalog.ts";
import { liveSetupToken } from "../testing/setup-link.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import { registerApiKeyRoutes } from "./routes/access-control/api-keys.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerAgentRoutes } from "./routes/agents/agents.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const LOGIN = "console-session-start-login";

const catalog: SessionCatalog = testCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});

const card = {
  role: "리뷰어",
  instructions: "변경을 읽고 위험을 요약한다.",
  language: "ko" as const,
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
  rules: [],
};

integration("starting an agent's session from the console", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;
  let workspaceId = "";
  let releaseId = "";
  let teammateId = "";
  let agentId = "";
  const cookies = { owner: "", teammate: "", outsider: "" };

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
  const asCookie = (cookie: string) => ({
    Cookie: cookie,
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  });
  const start = (headers: HeadersInit) =>
    send(
      "POST",
      "/v1/sessions",
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      { agent_release_id: releaseId, message: "요약해 줘" },
    );
  const setAccess = (value: "use" | "view" | "none") =>
    db
      .update(workspaces)
      .set({
        settings: sql`${workspaces.settings} || jsonb_build_object('agent_outsider_access', ${value}::text)`,
      })
      .where(eq(workspaces.id, workspaceId));

  async function login(email: string) {
    const response = await send(
      "POST",
      "/v1/auth/login",
      { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
      { email, password: LOGIN },
    );
    expect(response.status).toBe(200);
    return (response.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
  }

  async function addMember(email: string) {
    const [user] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email,
        passwordHash: await Bun.password.hash(LOGIN, {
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

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "console_session_start" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    const identity = new DatabaseIdentityStore(db);
    const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
    const auth = {
      identity,
      passwords: new PasswordChecks(),
      logger,
    };
    const credentials = createPostgresCredentialBindingStore(db);
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      credentials,
      decisions: createPostgresDecisionLog(db),
      sessions: createPostgresSessionShareStore(db),
    });
    const agents = createAgentService({
      authorization,
      store: createPostgresAgentStore(db),
      catalog,
      credentials,
      keys: createPostgresWorkspaceKeyStore(db),
      runtimes: TEST_RUNTIMES,
    });
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization,
      inputs: createPostgresSessionUnitOfWork(db),
      controls: createPostgresSessionControl(db),
      reader: createPostgresSessionReader(db),
      catalog,
      releases: { ...agents, ...newSessionGitHubReaders(db) },
      credentials,
    });
    const keys = createApiKeyService({
      authorization,
      store: createPostgresWorkspaceKeyStore(db),
      mint: () => {
        const minted = generateApiKey();
        return { secret: minted, hash: hashApiKey(minted) };
      },
    });
    app = createApiApp({
      logger,
      keyStore: new DatabaseApiKeyStore(db),
      identity,
      authorization,
      registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
      registerRoutes: (router) => {
        registerAuthRoutes(router, auth);
        registerSessionRoutes(router, service);
        registerAgentRoutes(router, agents);
        registerApiKeyRoutes(router, keys);
      },
    });

    const boot = await send(
      "POST",
      "/v1/auth/bootstrap",
      {},
      {
        setup_token: await liveSetupToken(db),
        email: "owner@example.com",
        password: LOGIN,
        display_name: "Owner",
        workspace_name: "Acme",
        workspace_slug: "acme",
      },
    );
    expect(boot.status).toBe(201);
    workspaceId = bootstrapResponseSchema.parse(await boot.json()).workspace.id;
    teammateId = await addMember("teammate@example.com");
    await addMember("outsider@example.com");
    cookies.owner = await login("owner@example.com");
    cookies.teammate = await login("teammate@example.com");
    cookies.outsider = await login("outsider@example.com");

    const teamId = crypto.randomUUID();
    await db
      .insert(schema.memberTeams)
      .values({ id: teamId, workspaceId, name: "reviewers" });
    await db.insert(schema.memberTeamMembers).values({
      id: crypto.randomUUID(),
      workspaceId,
      teamId,
      userId: teammateId,
    });
    const created = await send("POST", "/v1/agents", asCookie(cookies.owner), {
      slug: "reviewer",
      name: "reviewer",
      managing_team_id: teamId,
      card,
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as {
      agent: { id: string };
      versions: { id: string }[];
    };
    agentId = detail.agent.id;
    const released = await send(
      "POST",
      `/v1/agents/${detail.agent.id}/releases`,
      asCookie(cookies.owner),
      {
        version_id: detail.versions[0]?.id,
        connection_id: TEST_CONNECTION_ID,
        repository_id: "sample-app",
      },
    );
    expect(released.status).toBe(200);
    releaseId = createAgentReleaseResponseSchema.parse(await released.json())
      .release.id;
    // A session starts only on a release an activation approved.
    const activated = await send(
      "POST",
      `/v1/agents/${detail.agent.id}/activate`,
      asCookie(cookies.owner),
      { release_id: releaseId, expected_revision: -1 },
    );
    expect(activated.status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  test("a cookie without the CSRF header starts nothing", async () => {
    const refused = await start({ Cookie: cookies.owner });
    expect(refused.status).toBe(403);
  });

  test("a member of the managing team starts as themselves and reads the session", async () => {
    const response = await start(asCookie(cookies.teammate));
    expect(response.status).toBe(201);
    const created = createSessionResponseSchema.parse(await response.json());
    const [row] = await db
      .select({
        creator: sessions.createdByUserId,
        channel: sessions.channel,
        release: sessions.agentReleaseId,
      })
      .from(sessions)
      .where(eq(sessions.id, created.session_id));
    // A session started on a release runs that release's spec.
    expect(row).toEqual({
      creator: teammateId,
      channel: "web",
      release: releaseId,
    });
    const [receipt] = await db
      .select({ operation: receipts.operation })
      .from(receipts)
      .where(eq(receipts.id, created.receipt_id));
    expect(receipt?.operation).toBe("create_session");
    const read = await send(
      "GET",
      `/v1/sessions/${created.session_id}`,
      asCookie(cookies.teammate),
    );
    expect(read.status).toBe(200);
  });

  // A workspace may still hold the retired agent_outsider_access value;
  // whatever it says, nobody outside the managing team starts the agent.
  for (const access of ["use", "view", "none"] as const) {
    test(`a member outside the managing team is refused, the owner and the team are not (stored \`${access}\`)`, async () => {
      await setAccess(access);
      const before = await db.$count(sessions);
      // Answered as a release that is not there.
      const refused = await start(asCookie(cookies.outsider));
      expect(refused.status).toBe(404);
      const { error } = apiErrorResponseSchema.parse(await refused.json());
      expect(error.code).toBe("NOT_FOUND");
      expect(await db.$count(sessions)).toBe(before);

      expect((await start(asCookie(cookies.teammate))).status).toBe(201);
      expect((await start(asCookie(cookies.owner))).status).toBe(201);
    });
  }

  test("to a member outside the managing team the agent does not exist, in the list or by id", async () => {
    await setAccess("use");
    const ids = async (cookie: string, path: string) => {
      const response = await send("GET", path, asCookie(cookie));
      expect(response.status).toBe(200);
      const { items } = (await response.json()) as { items: { id: string }[] };
      return items.map((item) => item.id);
    };
    for (const path of ["/v1/agents", "/v1/usable-agents"]) {
      expect(await ids(cookies.outsider, path)).toEqual([]);
      expect(await ids(cookies.teammate, path)).toEqual([agentId]);
      expect(await ids(cookies.owner, path)).toEqual([agentId]);
    }
    const detail = await send(
      "GET",
      `/v1/agents/${agentId}`,
      asCookie(cookies.outsider),
    );
    expect(detail.status).toBe(404);
    expect(
      (await send("GET", `/v1/agents/${agentId}`, asCookie(cookies.teammate)))
        .status,
    ).toBe(200);
  });

  test("an agent saved with activate: false is its admins' to preview until it is published", async () => {
    const [managed] = await db
      .select({ teamId: schema.agents.managingTeamId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    const created = await send("POST", "/v1/agents", asCookie(cookies.owner), {
      slug: "draft-reviewer",
      name: "draft reviewer",
      managing_team_id: managed?.teamId,
      card,
      connection_id: TEST_CONNECTION_ID,
      activate: false,
    });
    expect(created.status).toBe(201);
    const saved = (await created.json()) as {
      agent: { id: string; activation_revision: number };
      release: { status: string; release_id: string };
      draft: unknown;
      active_release: unknown;
    };
    expect(saved.release.status).toBe("saved");
    expect(saved.active_release).toBeNull();
    expect(saved.draft).not.toBeNull();
    const draftId = saved.agent.id;
    const draftRelease = saved.release.release_id;
    const listed = async (cookie: string, path: string) =>
      (
        (await (await send("GET", path, asCookie(cookie))).json()) as {
          items: { id: string }[];
        }
      ).items.map((item) => item.id);
    const startOn = (headers: HeadersInit, preview?: boolean) =>
      send(
        "POST",
        "/v1/sessions",
        { ...headers, "Idempotency-Key": crypto.randomUUID() },
        {
          agent_release_id: draftRelease,
          message: "미리 써 볼게",
          ...(preview === undefined ? {} : { preview }),
        },
      );

    // The managing team's member administers it and sees it; a member outside
    // the team does not see it anywhere.
    expect(await listed(cookies.teammate, "/v1/agents")).toContain(draftId);
    expect(
      (await send("GET", `/v1/agents/${draftId}`, asCookie(cookies.teammate)))
        .status,
    ).toBe(200);
    expect(await listed(cookies.outsider, "/v1/agents")).not.toContain(draftId);
    expect(
      (await send("GET", `/v1/agents/${draftId}`, asCookie(cookies.outsider)))
        .status,
    ).toBe(404);
    expect((await startOn(asCookie(cookies.outsider), true)).status).toBe(404);
    expect(await listed(cookies.owner, "/v1/agents")).toContain(draftId);

    // Outside a preview the release is not runnable yet.
    const plain = await startOn(asCookie(cookies.owner));
    expect(plain.status).toBe(409);
    expect((await plain.json()).error.details.reason_code).toBe(
      "release_unapproved",
    );

    const preview = await startOn(asCookie(cookies.owner), true);
    expect(preview.status).toBe(201);
    const { session_id } = createSessionResponseSchema.parse(
      await preview.json(),
    );
    const read = await send(
      "GET",
      `/v1/sessions/${session_id}`,
      asCookie(cookies.owner),
    );
    expect(((await read.json()) as { preview: boolean }).preview).toBe(true);
    expect(
      (
        await send(
          "GET",
          `/v1/sessions/${session_id}`,
          asCookie(cookies.teammate),
        )
      ).status,
    ).toBe(404);

    // The agent's own key reads its unpublished agent, and previews nothing.
    const issued = await send("POST", "/v1/api-keys", asCookie(cookies.owner), {
      kind: "agent",
      agent_id: draftId,
      scopes: ["sessions:read", "sessions:write"],
    });
    expect(issued.status).toBe(201);
    const keyHeaders = {
      Authorization: `Bearer ${((await issued.json()) as { secret: string }).secret}`,
    };
    const own = await send("GET", "/v1/agents", keyHeaders);
    expect(own.status).toBe(200);
    expect(
      ((await own.json()) as { items: { id: string }[] }).items.map(
        (item) => item.id,
      ),
    ).toEqual([draftId]);
    expect((await startOn(keyHeaders, true)).status).toBe(400);

    // Published, the team sees it and starts it as any agent.
    const published = await send(
      "POST",
      `/v1/agents/${draftId}/activate`,
      asCookie(cookies.owner),
      {
        release_id: draftRelease,
        expected_revision: saved.agent.activation_revision,
      },
    );
    expect(published.status).toBe(200);
    const detail = await send(
      "GET",
      `/v1/agents/${draftId}`,
      asCookie(cookies.teammate),
    );
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as { draft: unknown }).draft).toBeNull();
    expect((await startOn(asCookie(cookies.teammate))).status).toBe(201);
  });

  // Last: it moves the agent's active release the tests above start on.
  test("a session started by agent_id right after a save runs the settings just saved", async () => {
    const byAgent = () =>
      send(
        "POST",
        "/v1/sessions",
        { ...asCookie(cookies.owner), "Idempotency-Key": crypto.randomUUID() },
        { agent_id: agentId, message: "요약해 줘" },
      );
    const pinnedOf = async (response: Response) => {
      expect(response.status).toBe(201);
      expect(response.headers.get("Deprecation")).toBeNull();
      const { session_id } = createSessionResponseSchema.parse(
        await response.json(),
      );
      const [row] = await db
        .select({ release: sessions.agentReleaseId })
        .from(sessions)
        .where(eq(sessions.id, session_id));
      return row?.release;
    };
    expect(await pinnedOf(await byAgent())).toBe(releaseId);

    // A rule changes what the agent runs; a save of the instructions alone
    // answers `unchanged` and makes no release.
    const saved = await send(
      "PATCH",
      `/v1/agents/${agentId}`,
      asCookie(cookies.owner),
      {
        card: {
          ...card,
          rules: [{ id: "r1", text: "시험 빈틈도 요약한다.", source: "user" }],
        },
      },
    );
    expect(saved.status).toBe(200);
    const [agent] = await db
      .select({ active: schema.agents.activeReleaseId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    expect(agent?.active).not.toBe(releaseId);
    expect(await pinnedOf(await byAgent())).toBe(agent?.active);
  });
});
