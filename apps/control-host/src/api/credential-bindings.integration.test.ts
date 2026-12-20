import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  activationCredentialUnboundDetailsSchema,
  apiErrorResponseSchema,
  bootstrapResponseSchema,
  CREDENTIAL_REVOKE_NOTICE,
  CREDENTIAL_UNBOUND_GUIDANCE,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createAgentReleaseResponseSchema,
  createApiKeyResponseSchema,
  createCredentialBindingResponseSchema,
  createSessionResponseSchema,
  listCredentialBindingsResponseSchema,
  revokeCredentialBindingResponseSchema,
  sessionCredentialUnboundDetailsSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  authzDecisions,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentStore,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createPostgresWorkspaceKeyStore,
  DatabaseIdentityStore,
  memberships,
  newSessionGitHubReaders,
  receipts,
  users,
} from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createAgentService,
  createApiKeyService,
  createAuthorizationPolicy,
  createCredentialBindingService,
  createSessionService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { and, eq } from "drizzle-orm";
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
import { registerCredentialBindingRoutes } from "./routes/access-control/credential-bindings.ts";
import { registerAgentRoutes } from "./routes/agents/agents.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const PASSWORD = "an adequately long password";
const REF = "notion_token";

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
  role: "기록 정리",
  instructions: "회의록을 읽고 할 일을 정리한다.",
  language: "ko" as const,
  model: "claude-sonnet-5",
  capabilities: {
    tools: ["Read"],
    mcp: null,
    forbidden: [],
    credential_refs: [REF],
  },
  rules: [],
};

// Design 4.4 scene 4 over HTTP: an agent's admin binds the names its card
// uses; activation and every new session recheck them.
integration("credential bindings over HTTP on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;
  let staleApp: ReturnType<typeof createApiApp>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "credential_bindings_api" });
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
    });
    const agents = createAgentService({
      authorization,
      store: createPostgresAgentStore(db),
      catalog,
      credentials,
      runtimes: TEST_RUNTIMES,
    });
    const sessionsWith = (
      releases: NonNullable<
        Parameters<typeof createSessionService>[0]["releases"]
      >,
    ) =>
      createSessionService({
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
        releases,
        credentials,
      });
    const service = sessionsWith({
      ...agents,
      ...newSessionGitHubReaders(db),
    });
    // Its read of the agent is stale: it still finds the agent runnable.
    const staleService = sessionsWith({
      ...agents,
      ...newSessionGitHubReaders(db),
      notRunnableReason: async () => null,
    });
    const keys = createApiKeyService({
      authorization,
      store: createPostgresWorkspaceKeyStore(db),
      mint: () => {
        const secret = generateApiKey();
        return { secret, hash: hashApiKey(secret) };
      },
    });
    const bindings = createCredentialBindingService({
      authorization,
      store: credentials,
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
        registerCredentialBindingRoutes(router, bindings);
      },
    });
    staleApp = createApiApp({
      logger,
      keyStore: new DatabaseApiKeyStore(db),
      identity,
      authorization,
      registerRoutes: (router) => registerSessionRoutes(router, staleService),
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
  async function errorOf(response: Response) {
    return apiErrorResponseSchema.parse(await response.json()).error;
  }

  let workspaceId = "";
  const cookies: Record<"owner" | "admin" | "other", string> = {
    owner: "",
    admin: "",
    other: "",
  };
  let adminId = "";
  let agentId = "";
  let releaseId = "";
  let agentKey = "";
  // The Idempotency-Key of the session accepted before the agent was paused.
  let acceptedKey = crypto.randomUUID();
  const bindingsPath = () => `/v1/agents/${agentId}/credential-bindings`;

  async function login(email: string) {
    const response = await send(
      "POST",
      "/v1/auth/login",
      { "X-Requested-With": "werft-web" },
      { email, password: PASSWORD },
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
        passwordHash: await Bun.password.hash(PASSWORD, {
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

  function createSession(
    headers: HeadersInit,
    key = crypto.randomUUID(),
    release = releaseId,
  ) {
    return send(
      "POST",
      "/v1/sessions",
      { ...headers, "Idempotency-Key": key },
      {
        repository_id: "sample-app",
        message: "Summarise the minutes.",
        agent_release_id: release,
      },
    );
  }

  const activate = (expected_revision: number) =>
    send("POST", `/v1/agents/${agentId}/activate`, asCookie(cookies.admin), {
      release_id: releaseId,
      expected_revision,
    });

  test("setup: an owner, a member who makes an agent naming a credential, another member", async () => {
    const boot = await send(
      "POST",
      "/v1/auth/bootstrap",
      {},
      {
        setup_token: await liveSetupToken(db),
        email: "owner@example.com",
        password: PASSWORD,
        display_name: "Owner",
        workspace_name: "Acme",
        workspace_slug: "acme",
      },
    );
    expect(boot.status).toBe(201);
    workspaceId = bootstrapResponseSchema.parse(await boot.json()).workspace.id;
    cookies.owner = await login("owner@example.com");
    adminId = await addMember("agent-admin@example.com");
    await addMember("other@example.com");
    cookies.admin = await login("agent-admin@example.com");
    cookies.other = await login("other@example.com");
    // The admin's own team, so the agent they make can name it. This app
    // has no team routes.
    const teamId = crypto.randomUUID();
    await db
      .insert(schema.memberTeams)
      .values({ id: teamId, workspaceId, name: "minutes" });
    await db.insert(schema.memberTeamMembers).values({
      id: crypto.randomUUID(),
      workspaceId,
      teamId,
      userId: adminId,
    });

    const created = await send("POST", "/v1/agents", asCookie(cookies.admin), {
      slug: "minutes",
      name: "minutes",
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
      `/v1/agents/${agentId}/releases`,
      asCookie(cookies.admin),
      {
        version_id: detail.versions[0]?.id,
        connection_id: TEST_CONNECTION_ID,
        repository_id: "sample-app",
      },
    );
    expect(released.status).toBe(200);
    releaseId = createAgentReleaseResponseSchema.parse(await released.json())
      .release.id;

    const key = await send("POST", "/v1/api-keys", asCookie(cookies.admin), {
      kind: "agent",
      agent_id: agentId,
      scopes: ["sessions:read", "sessions:write"],
    });
    expect(key.status).toBe(201);
    agentKey = createApiKeyResponseSchema.parse(await key.json()).secret;
  });

  test("activating a version whose name is unbound is refused with the missing names", async () => {
    const refused = await activate(-1);
    expect(refused.status).toBe(409);
    const error = await errorOf(refused);
    expect(error.code).toBe("CREDENTIAL_UNBOUND");
    expect(
      activationCredentialUnboundDetailsSchema.parse(error.details),
    ).toEqual({ reason_code: "credential_unbound", missing: [REF] });
  });

  test("a member who administers nothing and an API key, the agent's own, cannot bind", async () => {
    const body = { credential_ref: REF };
    const member = await send(
      "POST",
      bindingsPath(),
      asCookie(cookies.other),
      body,
    );
    expect(member.status).toBe(403);
    expect(await errorOf(member)).toMatchObject({
      details: { reason_code: "role" },
    });
    // Outside the agent's managing team, the agent is not there to read.
    expect(
      (await send("GET", bindingsPath(), asCookie(cookies.other))).status,
    ).toBe(404);
    expect(
      (await send("POST", bindingsPath(), bearer(agentKey), body)).status,
    ).toBe(403);
    const denied = await db
      .select({
        action: authzDecisions.action,
        outcome: authzDecisions.outcome,
      })
      .from(authzDecisions)
      .where(eq(authzDecisions.workspaceId, workspaceId));
    const denies = (action: string) =>
      denied.filter((row) => row.action === action && row.outcome === "deny")
        .length;
    // The list is a settings read; the member's POST is a bind. The agent
    // key's POST is turned away by the /v1 middleware, which records the
    // role action no key holds.
    expect(denies("credential.bind")).toBe(1);
    expect(denies("workspace.manage")).toBeGreaterThanOrEqual(1);
    expect(denies("agent.settings_read")).toBe(1);
  });

  let bindingId = "";

  test("the agent's admin binds the name, then activation goes through", async () => {
    const bound = await send("POST", bindingsPath(), asCookie(cookies.admin), {
      credential_ref: REF,
    });
    expect(bound.status).toBe(200);
    const created = createCredentialBindingResponseSchema.parse(
      await bound.json(),
    );
    expect(created).toMatchObject({
      created: true,
      binding: { credential_ref: REF, bound_by: adminId, running_sessions: 0 },
    });
    bindingId = created.binding.id;
    const [receipt] = await db
      .select({
        operation: receipts.operation,
        status: receipts.status,
        targetRef: receipts.targetRef,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(eq(receipts.id, created.receipt_id ?? ""));
    expect(receipt?.operation).toBe("bind_credential");
    expect(receipt?.status).toBe("succeeded");
    expect(receipt?.targetRef).toEqual({
      resource: { kind: "agent", id: agentId },
      workspace_id: workspaceId,
    });
    expect(receipt?.actor).toMatchObject({ actor_user_id: adminId });
    // Binding again is the same binding and writes nothing.
    const again = createCredentialBindingResponseSchema.parse(
      await (
        await send("POST", bindingsPath(), asCookie(cookies.admin), {
          credential_ref: REF,
        })
      ).json(),
    );
    expect(again).toMatchObject({ created: false, receipt_id: null });
    expect(again.binding.id).toBe(bindingId);

    expect((await activate(-1)).status).toBe(200);
  });

  test("unbinding counts the running session that keeps it, and the next session is refused before it starts", async () => {
    const runningKey = crypto.randomUUID();
    acceptedKey = runningKey;
    const running = await createSession(bearer(agentKey), runningKey);
    expect(running.status).toBe(201);
    const { session_id } = createSessionResponseSchema.parse(
      await running.json(),
    );

    const listed = listCredentialBindingsResponseSchema.parse(
      await (await send("GET", bindingsPath(), asCookie(cookies.owner))).json(),
    );
    expect(listed.items.map((item) => item.running_sessions)).toEqual([1]);
    expect(listed.revoke_notice).toBe(CREDENTIAL_REVOKE_NOTICE);

    const revoked = await send(
      "DELETE",
      `${bindingsPath()}/${bindingId}`,
      asCookie(cookies.admin),
    );
    expect(revoked.status).toBe(200);
    const body = revokeCredentialBindingResponseSchema.parse(
      await revoked.json(),
    );
    expect(body.binding.running_sessions).toBe(1);
    expect(body.binding.revoked_at).not.toBeNull();
    expect(body.revoke_notice).toBe(CREDENTIAL_REVOKE_NOTICE);
    const [unbound] = await db
      .select({
        operation: receipts.operation,
        status: receipts.status,
        targetRef: receipts.targetRef,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(eq(receipts.id, body.receipt_id));
    expect(unbound?.operation).toBe("unbind_credential");
    expect(unbound?.status).toBe("succeeded");
    expect(unbound?.targetRef).toEqual({
      resource: { kind: "agent", id: agentId },
      workspace_id: workspaceId,
    });
    expect(unbound?.actor).toMatchObject({ actor_user_id: adminId });
    expect(
      (
        await send(
          "DELETE",
          `${bindingsPath()}/${bindingId}`,
          asCookie(cookies.admin),
        )
      ).status,
    ).toBe(404);

    // The session accepted before the unbind is still its key's answer.
    const replayed = await createSession(bearer(agentKey), runningKey);
    expect(replayed.status).toBe(201);
    expect(
      createSessionResponseSchema.parse(await replayed.json()).session_id,
    ).toBe(session_id);

    for (const headers of [bearer(agentKey), asCookie(cookies.owner)]) {
      const refused = await createSession(headers);
      expect(refused.status).toBe(409);
      const error = await errorOf(refused);
      expect(error.code).toBe("CREDENTIAL_UNBOUND");
      const details = sessionCredentialUnboundDetailsSchema.parse(
        error.details,
      );
      expect(details).toEqual({
        reason_code: "credential_unbound",
        guidance: CREDENTIAL_UNBOUND_GUIDANCE,
        agent_id: agentId,
        admins: [
          {
            user_id: adminId,
            display_name: "agent-admin@example.com",
            email: "agent-admin@example.com",
          },
        ],
        admin_link: "mailto:agent-admin%40example.com",
        receipt_id: details.receipt_id,
      });
      const [receipt] = await db
        .select({ operation: receipts.operation, status: receipts.status })
        .from(receipts)
        .where(eq(receipts.id, details.receipt_id));
      expect(receipt).toEqual({
        operation: "create_session",
        status: "failed",
      });
      // The requester learns whom to ask, not which name is missing.
      expect(JSON.stringify(error)).not.toContain(REF);
    }
    const decisions = await db
      .select({ reason: authzDecisions.reasonCode })
      .from(authzDecisions)
      .where(
        and(
          eq(authzDecisions.action, "session.submit"),
          eq(authzDecisions.workspaceId, workspaceId),
          eq(authzDecisions.outcome, "deny"),
        ),
      );
    // The replay's decision is a deny too: the policy cannot tell a replay.
    expect(decisions.map((row) => row.reason)).toEqual([
      "credential_unbound",
      "credential_unbound",
      "credential_unbound",
    ]);

    const appended = await send(
      "POST",
      `/v1/sessions/${session_id}/messages`,
      { ...bearer(agentKey), "Idempotency-Key": crypto.randomUUID() },
      { message: "And the next one.", mode: "enqueue" },
    );
    expect(appended.status).toBe(409);
    const appendError = await errorOf(appended);
    expect(appendError.code).toBe("CREDENTIAL_UNBOUND");
    const appendDetails = sessionCredentialUnboundDetailsSchema.parse(
      appendError.details,
    );
    const [appendReceipt] = await db
      .select({ operation: receipts.operation, status: receipts.status })
      .from(receipts)
      .where(eq(receipts.id, appendDetails.receipt_id));
    expect(appendReceipt).toEqual({
      operation: "append_message",
      status: "failed",
    });
  });

  test("a release no activation approved is judged as the active release, and a paused agent answers 409 AGENT_NOT_RUNNABLE before any credential check", async () => {
    // A new version gives a release whose content differs, which nothing
    // has activated.
    const edited = await send(
      "PATCH",
      `/v1/agents/${agentId}`,
      asCookie(cookies.admin),
      { card: { ...card, instructions: "회의록을 읽고 결정만 정리한다." } },
    );
    expect(edited.status).toBe(200);
    const versions = (await edited.json()) as { versions: { id: string }[] };
    const second = await send(
      "POST",
      `/v1/agents/${agentId}/releases`,
      asCookie(cookies.admin),
      {
        version_id: versions.versions.at(-1)?.id,
        connection_id: TEST_CONNECTION_ID,
        repository_id: "sample-app",
      },
    );
    expect(second.status).toBe(200);
    const unapprovedId = createAgentReleaseResponseSchema.parse(
      await second.json(),
    ).release.id;
    expect(unapprovedId).not.toBe(releaseId);

    // The release sent only names the agent: the start runs the active
    // release, refused here for the credential unbound above.
    const unapproved = await createSession(
      bearer(agentKey),
      crypto.randomUUID(),
      unapprovedId,
    );
    expect(unapproved.status).toBe(409);
    expect(await errorOf(unapproved)).toMatchObject({
      code: "CREDENTIAL_UNBOUND",
      details: { reason_code: "credential_unbound", agent_id: agentId },
    });

    await db
      .update(schema.agents)
      .set({ status: "paused" })
      .where(eq(schema.agents.id, agentId));
    // The approved release is refused too: the agent no longer runs.
    const paused = await createSession(bearer(agentKey));
    expect(paused.status).toBe(409);
    expect(await errorOf(paused)).toMatchObject({
      code: "AGENT_NOT_RUNNABLE",
      details: { reason_code: "agent_inactive", agent_id: agentId },
    });
    // Only a new session is refused: the key of one accepted earlier still
    // answers with it.
    const replayed = await createSession(bearer(agentKey), acceptedKey);
    expect(replayed.status).toBe(201);

    // A service that read the agent as runnable before the pause committed
    // is stopped by the acceptance, which reads it again under lock.
    const raced = await staleApp.request("/v1/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...bearer(agentKey),
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({
        repository_id: "sample-app",
        message: "Summarise the minutes.",
        agent_release_id: releaseId,
      }),
    });
    expect(raced.status).toBe(409);
    expect(await errorOf(raced)).toMatchObject({
      code: "AGENT_NOT_RUNNABLE",
      details: { reason_code: "agent_inactive" },
    });
  });

  test("an older release whose credential alone is unbound starts the session on the active release", async () => {
    await db
      .update(schema.agents)
      .set({ status: "active" })
      .where(eq(schema.agents.id, agentId));
    // The active release names no credential; the older one names the
    // unbound one.
    const edited = await send(
      "PATCH",
      `/v1/agents/${agentId}`,
      asCookie(cookies.admin),
      {
        card: {
          ...card,
          capabilities: { ...card.capabilities, credential_refs: [] },
        },
      },
    );
    expect(edited.status).toBe(200);
    const versions = (await edited.json()) as { versions: { id: string }[] };
    const created = await send(
      "POST",
      `/v1/agents/${agentId}/releases`,
      asCookie(cookies.admin),
      {
        version_id: versions.versions.at(-1)?.id,
        connection_id: TEST_CONNECTION_ID,
        repository_id: "sample-app",
      },
    );
    expect(created.status).toBe(200);
    const activeId = createAgentReleaseResponseSchema.parse(
      await created.json(),
    ).release.id;
    const detail = (await (
      await send("GET", `/v1/agents/${agentId}`, asCookie(cookies.admin))
    ).json()) as { agent: { activation_revision: number } };
    const activated = await send(
      "POST",
      `/v1/agents/${agentId}/activate`,
      asCookie(cookies.admin),
      {
        release_id: activeId,
        expected_revision: detail.agent.activation_revision,
      },
    );
    expect(activated.status).toBe(200);

    const started = await createSession(
      bearer(agentKey),
      crypto.randomUUID(),
      releaseId,
    );
    expect(started.status).toBe(201);
    const { session_id } = createSessionResponseSchema.parse(
      await started.json(),
    );
    const [row] = await db
      .select({ release: schema.sessions.agentReleaseId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, session_id));
    expect(row?.release).toBe(activeId);
    const read = await send(
      "GET",
      `/v1/sessions/${session_id}`,
      bearer(agentKey),
    );
    expect(read.status).toBe(200);
    const session = (await read.json()) as {
      agent: { release_is_active: boolean | null } | null;
    };
    expect(session.agent?.release_is_active).toBe(true);
  });
});
