import { describe, expect, test } from "bun:test";
import {
  AGENT_NAME_MAX_LENGTH,
  AGENT_SAVE_BODY_MAX_BYTES,
  type AgentDetail,
  type AgentRelease,
  type AgentSummary,
  activateAgentResponseSchema,
  activationCredentialUnboundDetailsSchema,
  agentDetailSchema,
  apiErrorResponseSchema,
  CARD_FORBIDDEN_REMOVED_MESSAGE,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  countAgentsResponseSchema,
  createAgentReleaseResponseSchema,
  deleteAgentResponseSchema,
  type ListAgentsQuery,
  listAgentsResponseSchema,
  listConnectionOptionsResponseSchema,
  listUsableAgentsResponseSchema,
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
  REQUEST_BODY_MAX_BYTES,
  requestBodyInvalidDetailsSchema,
  saveAgentResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  type AgentRecord,
  type AgentService,
  type AgentStore,
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  deriveReleaseId,
  type IdentityStore,
  InvalidCursorError,
} from "@werft-ai/platform";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testCatalog,
} from "../../../testing/catalog.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor, keyBearerFor } from "../../test-support/bearer.ts";
import { refuseDeletedAgents, registerAgentRoutes } from "./agents.ts";

const createApiApp = recordRouteErrors("routes/agents/agents.test.ts");

const AGENT = "019a0000-0000-7000-8000-0000000000a1";
const VERSION = "019a0000-0000-7000-8000-0000000000a2";
const OWNER_USER = "019a0000-0000-7000-8000-0000000000b1";
const RECEIPT = "4d6d1a3e-1f1c-4c3a-9f3e-2b1c1d1e1f10";
const AT = "2026-10-11T00:00:00.000Z";

const card = {
  role: "재무 분석가",
  instructions: "분기 보고서를 읽고 이상치를 요약한다.",
  language: "ko" as const,
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
  rules: [],
};

const detail: AgentRecord = {
  behavior_revision: 0,
  draft: null,
  agent: {
    id: AGENT,
    workspace_id: "019a0000-0000-7000-8000-0000000000c1",
    slug: "finance",
    name: "재무 분석가",
    description: null,
    managing_team_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
    managing_team_name: "Finance",
    status: "active",
    active_release_id: null,
    activation_revision: -1,
    auto_model_migration: false,
    packages_enabled: false,
    security_level: "standard" as const,
    dm_enabled: true,
    model_migration_failure: null,
    ownerless: false,
    ownerless_since: null,
    created_by: OWNER_USER,
    created_at: AT,
    updated_at: AT,
  },
  versions: [
    {
      id: VERSION,
      agent_id: AGENT,
      version_no: 1,
      card,
      content_sha256: "a".repeat(64),
      created_by: OWNER_USER,
      created_at: AT,
    },
  ],
  releases: [],
  active_release: null,
  unreadable_releases: [],
};

function storedRelease(): AgentRelease {
  const identity = {
    agent_id: AGENT,
    card_sha256: "a".repeat(64),
    connection_id: TEST_CONNECTION_ID,
    repository_id: null,
    runtime_config_snapshot: { model: "claude-sonnet-5" },
    effective_tools: { tools: ["Read"], mcp: [] },
    policy_pins: {
      tools: {
        default: { builtin: "allow", mcp: "ask" },
        per_tool: { Read: "allow" },
      },
    } as const,
    instructions_snapshot: null,
  };
  return {
    id: deriveReleaseId(identity),
    version_id: VERSION,
    created_by: OWNER_USER,
    created_at: AT,
    approved_by: null,
    approved_at: null,
    label: "2026-10-11_09:00:00",
    activated_at: null,
    deactivated_at: null,
    ...identity,
  };
}

const allowing: AuthorizationPolicy = {
  authorize: async () => ({
    outcome: "allow",
    reason_code: "ok",
    effective_scopes: [],
    policy_version: "test",
    decision_id: crypto.randomUUID(),
  }),
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

function store(overrides: Partial<AgentStore> = {}): AgentStore {
  return {
    list: async () => ({ items: [detail.agent], next_cursor: null }),
    listUsable: async () => [],
    count: async () => ({
      all: 1,
      administered: 0,
      active: 1,
      draft: 0,
      inactive: 0,
      ownerless: 0,
    }),
    summaries: async () => new Map(),
    get: async () => detail,
    findVersion: async () => detail.versions[0] ?? null,
    findRelease: async () => storedRelease(),
    agentStatus: async () => "active",
    releaseSuperseded: async () => false,
    create: async () => ({ outcome: "created", detail }),
    update: async () => ({ outcome: "updated", detail, saved: null }),
    archive: async () => ({ outcome: "archived", receiptId: RECEIPT }),
    recordDraftFailure: async () => true,
    holdsSave: async () => true,
    hasGitHubSettings: async () => false,
    insertRelease: async ({ release: { spec: _spec, ...release } }) => ({
      outcome: "created",
      release: {
        ...release,
        created_at: AT,
        approved_by: null,
        approved_at: null,
        label: "2026-10-11_09:00:00",
        activated_at: null,
        deactivated_at: null,
      },
    }),
    activate: async () => ({
      outcome: "activated",
      revision: 0,
      previousReleaseId: null,
      receiptId: RECEIPT,
    }),
    ...overrides,
  };
}

function asPerson(caller: Caller): Caller {
  return {
    ...caller,
    actor: {
      principal: { kind: "user", id: OWNER_USER },
      userId: OWNER_USER,
      workspaceId: caller.ownerId,
      apiKeyId: null,
    },
  };
}

type Routed = Omit<
  AgentService,
  | "resolveRelease"
  | "activeReleaseOf"
  | "activeReleaseOfAgent"
  | "notRunnableReason"
  | "rolloutRelease"
  | "migrateModel"
  | "migrateAgent"
  | "unlockTools"
  | "revertMigration"
>;

function app(
  agentStore: AgentStore = store(),
  options: {
    authorization?: AuthorizationPolicy;
    person?: boolean;
    unbound?: string[];
    /** The release's connection is gone from the catalog. */
    blocked?: boolean;
    deleted?: (workspaceId: string, agentId: string) => Promise<boolean>;
    /** Signed in to the console with this role, the cookie path's caller. */
    console?: "admin" | "member";
    /** A route that reads the raw body, so only the ingest limit can refuse it. */
    rawProbe?: string;
  } = {},
) {
  const catalog = testCatalog({
    ...(options.blocked ? { connections: {} } : {}),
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
        url: "https://github.com/acme/sample-app",
        branch: "main",
        auth: { kind: "github_app", registered: true } as const,
      },
    },
  });
  const service = createAgentService({
    authorization: options.authorization ?? allowing,
    store: agentStore,
    catalog,
    credentials: { unboundRefs: async () => options.unbound ?? [] },
    runtimes: TEST_RUNTIMES,
  });
  const routed: Routed =
    options.person === false
      ? service
      : {
          listAgents: (caller, query) =>
            service.listAgents(asPerson(caller), query),
          countAgents: (caller) => service.countAgents(asPerson(caller)),
          listConnections: (caller) =>
            service.listConnections(asPerson(caller)),
          listUsableAgents: (caller, query) =>
            service.listUsableAgents(asPerson(caller), query),
          getAgent: (caller, id) => service.getAgent(asPerson(caller), id),
          createAgent: (caller, body) =>
            service.createAgent(asPerson(caller), body),
          updateAgent: (caller, id, body) =>
            service.updateAgent(asPerson(caller), id, body),
          deleteAgent: (caller, id) =>
            service.deleteAgent(asPerson(caller), id),
          createRelease: (caller, id, body) =>
            service.createRelease(asPerson(caller), id, body),
          activateAgent: (caller, id, body) =>
            service.activateAgent(asPerson(caller), id, body),
        };
  const role = options.console;
  return createApiApp({
    ...(role === undefined
      ? {}
      : {
          identity: {
            resolveWebSession: async () => ({
              sessionId: "s1",
              userId: OWNER_USER,
              email: "owner@example.com",
              displayName: "Owner",
              locale: null,
              workspaceId: detail.agent.workspace_id,
              role,
              expiresAt: new Date(Date.now() + 3_600_000),
            }),
            renewWebSession: async () => null,
          } as unknown as IdentityStore,
        }),
    registerRoutes: (router) => {
      if (options.deleted) refuseDeletedAgents(router, options.deleted);
      registerAgentRoutes(router, routed);
      if (options.rawProbe) {
        router.on(["POST", "PATCH"], options.rawProbe, async (context) =>
          context.json({ bytes: (await context.req.arrayBuffer()).byteLength }),
        );
      }
    },
  });
}

const consoleHeaders = {
  Cookie: `${WEB_SESSION_COOKIE_NAME}=token`,
  [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
};

const owner = { Authorization: bearerFor("owner-a") };

function send(
  api: ReturnType<typeof app>,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = owner,
) {
  return api.request(path, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

async function codeOf(response: Response) {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

const oversized = JSON.stringify({ name: "x".repeat(65 * 1024) });
// Past what a console admin may send an agent save.
const oversizedSave = JSON.stringify({
  name: "x".repeat(AGENT_SAVE_BODY_MAX_BYTES + 1),
});
// Whatever the test sends, the caller is an API key, which the /v1
// middleware turns away from a person's routes.
const keyOnly = () => {
  const api = app(store(), {
    authorization: createAuthorizationPolicy(),
    person: false,
  });
  const request = api.request.bind(api);
  api.request = (input, init, ...rest) =>
    request(
      input,
      {
        ...init,
        headers: { ...init?.headers, Authorization: keyBearerFor("owner-a") },
      },
      ...rest,
    );
  return api;
};

describe("GET /v1/agents", () => {
  test("lists the workspace's agents", async () => {
    const response = await send(app(), "GET", "/v1/agents");
    expect(response.status).toBe(200);
    expect(listAgentsResponseSchema.parse(await response.json())).toEqual({
      items: [{ ...detail.agent, activation: "draft" }],
      next_cursor: null,
    });
  });

  test("lists an agent whose active release runs a runtime this build no longer runs, its engine as stored", async () => {
    const summary: AgentSummary = {
      version: {
        version_no: 1,
        role: null,
        instructions: null,
        mcp_servers: [],
        credential_refs: [],
      },
      connection_id: "codex-main",
      release_label: null,
      release_model: "gpt-5",
      bound_credential_refs: [],
      admins: [],
      needs_input_count: 0,
      running_count: 0,
      parked_wait_count: 0,
      slack_action: null,
      pending_channel_count: 0,
      engine: "codex_app_server",
      channels: [],
    };
    const response = await send(
      app(store({ summaries: async () => new Map([[AGENT, summary]]) })),
      "GET",
      "/v1/agents?include=summary",
    );
    expect(response.status).toBe(200);
    expect(listAgentsResponseSchema.parse(await response.json()).items).toEqual(
      [{ ...detail.agent, activation: "draft", summary }],
    );
  });

  test("hands the store the cursor and limit, 50 by default, and returns its next_cursor", async () => {
    const asked: unknown[] = [];
    const api = app(
      store({
        list: async (_workspace, query) => {
          asked.push(query);
          return { items: [detail.agent], next_cursor: "next" };
        },
      }),
    );
    const first = await send(api, "GET", "/v1/agents");
    expect((await first.json()).next_cursor).toBe("next");
    await send(api, "GET", "/v1/agents?cursor=next&limit=100");
    expect(asked).toEqual([{ limit: 50 }, { cursor: "next", limit: 100 }]);
  });

  test("hands the store a trimmed q and the ids split, and refuses a blank q or a bad id", async () => {
    const asked: unknown[] = [];
    const api = app(
      store({
        list: async (_workspace, query) => {
          asked.push(query);
          return { items: [], next_cursor: null };
        },
      }),
    );
    const other = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";
    expect((await send(api, "GET", "/v1/agents?q=%20notes%20")).status).toBe(
      200,
    );
    expect(
      (await send(api, "GET", `/v1/agents?ids=${AGENT},${other}`)).status,
    ).toBe(200);
    expect(
      (await send(api, "GET", `/v1/agents?connection_id=${TEST_CONNECTION_ID}`))
        .status,
    ).toBe(200);
    expect(asked).toEqual([
      { limit: 50, q: "notes" },
      { limit: 50, ids: [AGENT, other] },
      { limit: 50, connection_id: TEST_CONNECTION_ID },
    ]);
    const tooMany = Array.from({ length: 101 }, () => AGENT).join(",");
    for (const query of [
      "q=%20",
      `q=${"x".repeat(201)}`,
      "ids=",
      "ids=not-an-id",
      `ids=${AGENT},`,
      `ids=${tooMany}`,
      "connection_id=",
      `connection_id=${"p".repeat(129)}`,
    ]) {
      const response = await send(api, "GET", `/v1/agents?${query}`);
      expect(response.status, query.slice(0, 40)).toBe(400);
    }
  });

  test("answers 400 to a limit out of range and to a cursor the store did not issue", async () => {
    for (const query of ["limit=0", "limit=101", "limit=x", "cursor="]) {
      const response = await send(app(), "GET", `/v1/agents?${query}`);
      expect(response.status, query).toBe(400);
    }
    const forged = await send(
      app(
        store({
          list: () => Promise.reject(new InvalidCursorError()),
        }),
      ),
      "GET",
      "/v1/agents?cursor=forged",
    );
    expect(forged.status).toBe(400);
    expect(await codeOf(forged)).toBe("BAD_REQUEST");
  });

  test("refuses an API key that names no agent of its own, whatever its scopes", async () => {
    const response = await send(keyOnly(), "GET", "/v1/agents");
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("FORBIDDEN");
  });

  test("a key's agent comes from its stored row, so only an agent key gets one agent and the policy is asked about that agent", async () => {
    const asked: unknown[] = [];
    const policy: AuthorizationPolicy = {
      authorize: async (request) => {
        asked.push([request.action, request.resource.agent_id]);
        return allowing.authorize(request);
      },
    };
    const stored = (kind: "agent" | "personal") => ({
      find: async (workspaceId: string, keyId: string) => ({
        id: keyId,
        workspaceId,
        kind,
        name: null,
        agentId: kind === "agent" ? AGENT : null,
        createdByUserId: null,
        createdByDisplayName: null,
        scopes: [],
        createdAt: new Date(AT),
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
        lifetimeAppliedAt: null,
      }),
    });
    const service = (kind: "agent" | "personal") =>
      createAgentService({
        authorization: policy,
        store: store({
          list: () =>
            Promise.reject(new Error("a key never lists the workspace")),
        }),
        catalog: testCatalog(),
        credentials: { unboundRefs: async () => [] },
        keys: stored(kind),
        runtimes: TEST_RUNTIMES,
      });
    const key = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: "ws-1",
        workspace_id: "ws-1",
        scopes: ["sessions:write"],
      },
      { kind: "api" },
      "request-1",
      { creatorId: null },
    );

    expect(await service("agent").listAgents(key, { limit: 50 })).toEqual({
      items: [{ ...detail.agent, activation: "draft" }],
      next_cursor: null,
    });
    expect(asked).toEqual([["session.submit", AGENT]]);
    // A filter keeps the key's agent only when it matches it.
    const filters: [ListAgentsQuery, number][] = [
      [{ limit: 50, q: detail.agent.slug.toUpperCase() }, 1],
      [{ limit: 50, q: "no such agent" }, 0],
      [{ limit: 50, ids: [AGENT.toUpperCase()] }, 1],
      [{ limit: 50, ids: ["1b4e28ba-2fa1-11d2-883f-0016d3cca427"] }, 0],
      // No active release, so on no connection.
      [{ limit: 50, connection_id: TEST_CONNECTION_ID }, 0],
    ];
    for (const [query, kept] of filters) {
      const page = await service("agent").listAgents(key, query);
      expect(page.items, JSON.stringify(query)).toHaveLength(kept);
    }
    asked.length = 1;
    // Even a policy that allows everything never hears of a personal key.
    for (const [kind, query] of [
      ["personal", { limit: 50 }],
      ["agent", { limit: 50, include: "summary" }],
    ] as const) {
      await expect(service(kind).listAgents(key, query)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(asked).toHaveLength(1);
  });

  test("an agent key reads its own agent's security level", async () => {
    const raised: AgentRecord = {
      ...detail,
      agent: { ...detail.agent, security_level: "highest" },
    };
    const service = createAgentService({
      authorization: allowing,
      store: store({
        list: async () => ({ items: [raised.agent], next_cursor: null }),
        get: async () => raised,
      }),
      catalog: testCatalog(),
      credentials: { unboundRefs: async () => [] },
      keys: {
        find: async (workspaceId: string, keyId: string) => ({
          id: keyId,
          workspaceId,
          kind: "agent" as const,
          name: null,
          agentId: AGENT,
          createdByUserId: null,
          createdByDisplayName: null,
          scopes: [],
          createdAt: new Date(AT),
          expiresAt: null,
          revokedAt: null,
          lastUsedAt: null,
          lifetimeAppliedAt: null,
        }),
      },
      runtimes: TEST_RUNTIMES,
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: "ws-1",
        workspace_id: "ws-1",
        scopes: ["sessions:write"],
      },
      { kind: "api" },
      "request-1",
      { creatorId: null },
    );
    const page = await service.listAgents(key, { limit: 50 });
    expect(page.items.map((agent) => agent.security_level)).toEqual([
      "highest",
    ]);
  });

  test("an agent key reads when and why its agent was emergency-stopped but not who; a person reads who", async () => {
    const stop = {
      stopped_at: AT,
      stopped_by: { user_id: OWNER_USER, name: "the admin" },
      reason: "a leak",
    };
    const stopped: AgentRecord = {
      ...detail,
      agent: { ...detail.agent, status: "paused", emergency_stop: stop },
    };
    const stoppedStore = store({
      list: async () => ({ items: [stopped.agent], next_cursor: null }),
      get: async () => stopped,
    });
    const service = createAgentService({
      authorization: allowing,
      store: stoppedStore,
      catalog: testCatalog(),
      credentials: { unboundRefs: async () => [] },
      keys: {
        find: async (workspaceId: string, keyId: string) => ({
          id: keyId,
          workspaceId,
          kind: "agent" as const,
          name: null,
          agentId: AGENT,
          createdByUserId: null,
          createdByDisplayName: null,
          scopes: [],
          createdAt: new Date(AT),
          expiresAt: null,
          revokedAt: null,
          lastUsedAt: null,
          lifetimeAppliedAt: null,
        }),
      },
      runtimes: TEST_RUNTIMES,
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: "key-1",
        owner_id: "ws-1",
        workspace_id: "ws-1",
        scopes: ["sessions:write"],
      },
      { kind: "api" },
      "request-1",
      { creatorId: null },
    );
    const byKey = await service.listAgents(key, { limit: 50 });
    expect(byKey.items.map((agent) => agent.emergency_stop)).toEqual([
      { ...stop, stopped_by: null },
    ]);
    const byPerson = await send(app(stoppedStore), "GET", "/v1/agents");
    expect(
      listAgentsResponseSchema
        .parse(await byPerson.json())
        .items.map((agent) => agent.emergency_stop),
    ).toEqual([stop]);
  });

  test("requires authentication and maps an outage to 503", async () => {
    expect((await send(app(), "GET", "/v1/agents", undefined, {})).status).toBe(
      401,
    );
    expect(
      (await send(app(store({ list: outage })), "GET", "/v1/agents")).status,
    ).toBe(503);
  });
});

describe("GET /v1/agents/counts", () => {
  test("counts the workspace's agents and the caller's own, not as an agent id", async () => {
    const asked: string[] = [];
    const api = app(
      store({
        count: async (workspaceId, reader) => {
          asked.push(workspaceId, reader.userId);
          return {
            all: 501,
            administered: 3,
            active: 410,
            draft: 80,
            inactive: 9,
            ownerless: 2,
          };
        },
      }),
    );
    const response = await send(api, "GET", "/v1/agents/counts");
    expect(response.status).toBe(200);
    expect(countAgentsResponseSchema.parse(await response.json())).toEqual({
      counts: {
        all: 501,
        administered: 3,
        active: 410,
        draft: 80,
        inactive: 9,
        ownerless: 2,
      },
    });
    expect(asked[0]).toBe("owner-a");
  });

  test("requires authentication, refuses an API key and maps an outage to 503", async () => {
    expect(
      (await send(app(), "GET", "/v1/agents/counts", undefined, {})).status,
    ).toBe(401);
    const refused = await send(keyOnly(), "GET", "/v1/agents/counts");
    expect(refused.status).toBe(403);
    expect(
      (await send(app(store({ count: outage })), "GET", "/v1/agents/counts"))
        .status,
    ).toBe(503);
  });
});

describe("GET /v1/usable-agents", () => {
  const usable = {
    ...detail.agent,
    active_release_id: storedRelease().id,
  };

  test("lists what the store finds usable, as the new-session screen reads it", async () => {
    const asked: unknown[] = [];
    const requested: unknown[] = [];
    const response = await send(
      app(
        store({
          listUsable: async (workspaceId, who, page) => {
            asked.push({ workspaceId, who, page });
            return [{ agent: usable, cursor: "0" }];
          },
        }),
        {
          authorization: {
            authorize: async (request) => {
              requested.push([request.action, request.resource]);
              return allowing.authorize(request);
            },
          },
        },
      ),
      "GET",
      "/v1/usable-agents",
    );
    expect(response.status).toBe(200);
    expect(listUsableAgentsResponseSchema.parse(await response.json())).toEqual(
      {
        items: [
          {
            id: usable.id,
            slug: usable.slug,
            name: usable.name,
            description: usable.description,
            managing_team_name: usable.managing_team_name,
            active_release_id: usable.active_release_id,
          },
        ],
      },
    );
    expect(asked).toEqual([
      {
        workspaceId: "owner-a",
        who: { userId: OWNER_USER, keyAgentId: null },
        page: { after: null, size: 201 },
      },
    ]);
    // The scope of a start, asked once for the list.
    expect(requested).toEqual([
      ["session.submit", { kind: "session", id: null, owner_scope: "owner-a" }],
    ]);
  });

  test("leaves out an agent a start would refuse on its release", async () => {
    const listing = store({
      listUsable: async () => [{ agent: usable, cursor: "0" }],
    });
    const unbound = await send(
      app(listing, { unbound: ["GITHUB_TOKEN"] }),
      "GET",
      "/v1/usable-agents",
    );
    expect(await unbound.json()).toEqual({ items: [] });
    const blocked = await send(
      app(listing, { blocked: true }),
      "GET",
      "/v1/usable-agents",
    );
    expect(await blocked.json()).toEqual({ items: [] });
  });

  // The store's rows in order, each row's position its index; agents whose
  // release the store cannot find are ones a start would refuse.
  const release = storedRelease();
  function rows(kinds: ("usable" | "refused")[]) {
    return kinds.map((kind, index) => ({
      ...usable,
      id: crypto.randomUUID(),
      slug: `agent-${index}`,
      active_release_id: kind === "usable" ? release.id : "rel_gone",
    }));
  }
  function keyset(agents: ReturnType<typeof rows>) {
    return store({
      findRelease: async (_workspaceId, id) =>
        id === release.id ? release : null,
      listUsable: async (_workspaceId, _who, page) => {
        const from = page.after === null ? 0 : Number(page.after) + 1;
        return agents
          .slice(from, from + page.size)
          .map((agent, offset) => ({ agent, cursor: String(from + offset) }));
      },
    });
  }
  async function readAll(api: ReturnType<typeof app>) {
    const pages: {
      items: { id: string }[];
      next_cursor?: string | undefined;
    }[] = [];
    let cursor: string | undefined;
    do {
      const response = await send(
        api,
        "GET",
        `/v1/usable-agents${cursor === undefined ? "" : `?cursor=${cursor}`}`,
      );
      expect(response.status).toBe(200);
      const page = listUsableAgentsResponseSchema.parse(await response.json());
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor !== undefined && pages.length < 5);
    return pages;
  }

  test("the 201st usable agent comes on a second page through next_cursor", async () => {
    const agents = rows(Array.from({ length: 201 }, () => "usable"));
    const pages = await readAll(app(keyset(agents)));
    expect(pages.map((page) => page.items.length)).toEqual([200, 1]);
    expect(pages[0]?.next_cursor).toBeString();
    expect(pages[1] && "next_cursor" in pages[1]).toBe(false);
    expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual(
      agents.map((agent) => agent.id),
    );
  });

  test("agents a start would refuse ahead of the page never push a usable one off it", async () => {
    // 150 refused agents among the first 300 rows, then usable ones up to 201.
    const kinds = Array.from({ length: 351 }, (_, index) =>
      index < 300 && index % 2 === 0 ? "refused" : "usable",
    ) as ("usable" | "refused")[];
    const agents = rows(kinds);
    const pages = await readAll(app(keyset(agents)));
    expect(pages.map((page) => page.items.length)).toEqual([200, 1]);
    expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual(
      agents
        .filter((agent) => agent.active_release_id === release.id)
        .map((agent) => agent.id),
    );

    // All 200 rows the old cut read were refused: the one usable agent after
    // them is still listed.
    const behind = rows([
      ...Array.from({ length: 200 }, () => "refused" as const),
      "usable",
    ]);
    const [only] = await readAll(app(keyset(behind)));
    expect(only?.items.map((item) => item.id)).toEqual(
      behind.slice(200).map((agent) => agent.id),
    );
  });

  test("without a cursor the first page is the oldest first, as before, and has no next_cursor when it holds every agent", async () => {
    const agents = rows(["usable", "refused", "usable", "usable"]);
    const response = await send(
      app(keyset(agents)),
      "GET",
      "/v1/usable-agents",
    );
    const body = await response.json();
    expect(Object.keys(body)).toEqual(["items"]);
    expect(
      listUsableAgentsResponseSchema.parse(body).items.map((item) => item.id),
    ).toEqual(
      agents.filter((_, index) => index !== 1).map((agent) => agent.id),
    );
  });

  test("answers 400 to a cursor the store did not issue", async () => {
    for (const query of ["cursor=", "cursor=forged"]) {
      const response = await send(
        app(
          store({ listUsable: () => Promise.reject(new InvalidCursorError()) }),
        ),
        "GET",
        `/v1/usable-agents?${query}`,
      );
      expect(response.status, query).toBe(400);
      expect(await codeOf(response)).toBe("BAD_REQUEST");
    }
  });

  test("requires authentication and maps an outage to 503", async () => {
    expect(
      (await send(app(), "GET", "/v1/usable-agents", undefined, {})).status,
    ).toBe(401);
    expect(
      (
        await send(
          app(store({ listUsable: outage })),
          "GET",
          "/v1/usable-agents",
        )
      ).status,
    ).toBe(503);
  });
});

describe("POST /v1/agents", () => {
  const TEAM = "019a0000-0000-7000-8000-0000000000c9";
  const body = {
    slug: "finance",
    name: "재무 분석가",
    managing_team_id: TEAM,
    card,
  };

  test("creates the agent with its first version", async () => {
    let created: unknown;
    const response = await send(
      app(
        store({
          create: async (input) => {
            created = input;
            return { outcome: "created", detail };
          },
        }),
      ),
      "POST",
      "/v1/agents",
      body,
    );
    expect(response.status).toBe(201);
    expect(saveAgentResponseSchema.parse(await response.json())).toEqual({
      ...detail,
      effective_behavior: { applied: null, draft: null },
      release: {
        status: "unchanged",
        reason: null,
        release_id: null,
        version_id: detail.versions.at(-1)?.id as string,
      },
    });
    expect(created).toMatchObject({
      slug: "finance",
      createdBy: OWNER_USER,
      contentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  test("a client that still sends the built-in tool fields is accepted, and they are not stored", async () => {
    let created: { card?: unknown; contentSha256?: string } = {};
    const old = {
      ...card,
      capabilities: {
        tools: ["Read", "Bash"],
        mcp: null,
        forbidden: ["Bash"],
        tool_policy: {
          default: { builtin: "deny" },
          per_tool: { Read: "ask" },
        },
      },
    };
    const send201 = async (sent: unknown) => {
      const response = await send(
        app(
          store({
            create: async (input) => {
              created = input as typeof created;
              return { outcome: "created", detail };
            },
          }),
        ),
        "POST",
        "/v1/agents",
        { ...body, card: sent },
      );
      expect(response.status).toBe(201);
      return created;
    };
    const withOld = await send201(old);
    const without = await send201(card);
    expect(withOld.card).toEqual(card);
    expect(withOld.card).toEqual(without.card);
    expect(withOld.contentSha256).toBe(without.contentSha256);
  });

  test("an MCP tool in the removed forbidden list is 400 naming where to block it, and nothing is written", async () => {
    let writes = 0;
    const sent = (forbidden: unknown) =>
      send(
        app(
          store({
            create: async () => {
              writes += 1;
              return { outcome: "created", detail };
            },
          }),
        ),
        "POST",
        "/v1/agents",
        {
          ...body,
          card: { ...card, capabilities: { ...card.capabilities, forbidden } },
        },
      );
    const refused = await sent(["mcp__docs__delete"]);
    expect(refused.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(await refused.json());
    expect(requestBodyInvalidDetailsSchema.parse(error.details).issues).toEqual(
      [
        {
          path: "card.capabilities.forbidden",
          message: CARD_FORBIDDEN_REMOVED_MESSAGE,
          code: "card_forbidden_mcp",
        },
      ],
    );
    const malformed = await sent([1]);
    expect(malformed.status).toBe(400);
    expect(
      requestBodyInvalidDetailsSchema
        .parse(
          apiErrorResponseSchema.parse(await malformed.json()).error.details,
        )
        .issues.map((issue) => issue.code),
    ).toEqual(["card_forbidden_shape"]);
    expect(writes).toBe(0);
    expect((await sent([])).status).toBe(201);
    expect((await sent(null)).status).toBe(201);
    expect(writes).toBe(2);
  });

  test("trims the name and description, and refuses a name of whitespace alone or over its length", async () => {
    let created: { name?: string; description?: string } = {};
    const api = app(
      store({
        create: async (input) => {
          created = input;
          return { outcome: "created", detail };
        },
      }),
    );
    const trimmed = await send(api, "POST", "/v1/agents", {
      ...body,
      name: "  재무 분석가 ",
      description: " 월말 결산을 본다\n",
    });
    expect(trimmed.status).toBe(201);
    expect(created).toMatchObject({
      name: "재무 분석가",
      description: "월말 결산을 본다",
    });
    // A description of whitespace alone is none.
    created = {};
    const blankDescription = await send(api, "POST", "/v1/agents", {
      ...body,
      description: "   ",
    });
    expect(blankDescription.status).toBe(201);
    expect(created.description).toBeUndefined();
    for (const name of [" \t ", "x".repeat(AGENT_NAME_MAX_LENGTH + 1)]) {
      created = {};
      const refused = await send(api, "POST", "/v1/agents", { ...body, name });
      expect(refused.status).toBe(400);
      expect(created).toEqual({});
    }
  });

  test("refuses a card that names an MCP server or a bad slug", async () => {
    for (const bad of [
      {
        ...body,
        card: { ...card, capabilities: { ...card.capabilities, mcp: [] } },
      },
      { ...body, slug: "Finance Team" },
      { ...body, card: { ...card, api_key: "x" } },
      { ...body, card: { ...card, tone: "공손하게" } },
    ]) {
      const response = await send(app(), "POST", "/v1/agents", bad);
      expect(response.status).toBe(400);
    }
  });

  test("a taken slug is 409 ALREADY_EXISTS", async () => {
    const response = await send(
      app(store({ create: async () => ({ outcome: "slug_taken" }) })),
      "POST",
      "/v1/agents",
      body,
    );
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("ALREADY_EXISTS");
  });

  test("passes the managing team, and its refusals map to 404 and 403", async () => {
    let asked: unknown;
    const created = await send(
      app(
        store({
          create: async (input) => {
            asked = input.managingTeam;
            return { outcome: "created", detail };
          },
        }),
      ),
      "POST",
      "/v1/agents",
      body,
    );
    expect(created.status).toBe(201);
    expect(asked).toEqual({ id: TEAM, managerRoles: ["admin"] });
    const missing = await send(
      app(store({ create: async () => ({ outcome: "team_not_found" }) })),
      "POST",
      "/v1/agents",
      body,
    );
    expect(missing.status).toBe(404);
    const refused = await send(
      app(store({ create: async () => ({ outcome: "team_not_allowed" }) })),
      "POST",
      "/v1/agents",
      body,
    );
    expect(refused.status).toBe(403);
  });

  test("a body without a managing team is 400 naming managing_team_id, and nothing is written", async () => {
    let writes = 0;
    const issuesOf = async (sent: unknown) => {
      const response = await send(
        app(
          store({
            create: async () => {
              writes += 1;
              return { outcome: "created", detail };
            },
          }),
        ),
        "POST",
        "/v1/agents",
        sent,
      );
      expect(response.status).toBe(400);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("BAD_REQUEST");
      expect(error.message).toBe("Request body is invalid");
      return requestBodyInvalidDetailsSchema.parse(error.details).issues;
    };
    const { managing_team_id: _, ...withoutTeam } = body;
    expect(await issuesOf(withoutTeam)).toEqual([
      { path: "managing_team_id", message: "managing_team_id is required" },
    ]);
    for (const team of [null, "", "not-a-uuid"]) {
      expect(
        (await issuesOf({ ...body, managing_team_id: team })).map(
          (issue) => issue.path,
        ),
      ).toEqual(["managing_team_id"]);
    }
    expect(writes).toBe(0);
  });

  test("a card declaring 33 variables is stored while the body fits; a longer list is 413", async () => {
    const withEnv = (length: number) => ({
      ...body,
      card: {
        ...card,
        capabilities: {
          ...card.capabilities,
          env: Array.from({ length }, (_, i) => ({
            name: `VARIABLE_${String(i).padStart(5, "0")}`,
          })),
        },
      },
    });
    let declared = 0;
    const api = app(
      store({
        create: async (input) => {
          declared = input.card.capabilities.env?.length ?? 0;
          return { outcome: "created", detail };
        },
      }),
    );
    for (const length of [32, 33, 500]) {
      const response = await send(api, "POST", "/v1/agents", withEnv(length));
      expect(response.status).toBe(201);
      expect(declared).toBe(length);
    }
    declared = 0;
    const over = withEnv(14000);
    expect(JSON.stringify(over).length).toBeGreaterThan(
      AGENT_SAVE_BODY_MAX_BYTES,
    );
    expect((await send(api, "POST", "/v1/agents", over)).status).toBe(413);
    expect(declared).toBe(0);
  });

  test("refuses an API key and an oversized body", async () => {
    expect((await send(keyOnly(), "POST", "/v1/agents", body)).status).toBe(
      403,
    );
    expect(
      (await send(app(), "POST", "/v1/agents", oversizedSave)).status,
    ).toBe(413);
  });
});

describe("GET /v1/connections", () => {
  test("lists the enabled connections with their models and no credential", async () => {
    const response = await send(app(), "GET", "/v1/connections");
    expect(response.status).toBe(200);
    const body = listConnectionOptionsResponseSchema.parse(
      await response.json(),
    );
    expect(body.items).toEqual([
      {
        id: TEST_CONNECTION_ID,
        kind: "litellm",
        billing: "metered",
        models: ["claude-sonnet-5"],
        model_successors: {},
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("catalog-provider-key");
  });

  test("requires authentication and refuses an API key", async () => {
    expect(
      (await send(app(), "GET", "/v1/connections", undefined, {})).status,
    ).toBe(401);
    expect((await send(keyOnly(), "GET", "/v1/connections")).status).toBe(403);
  });
});

describe("GET /v1/agents/{id}", () => {
  test("returns versions, releases and the active release", async () => {
    const response = await send(app(), "GET", `/v1/agents/${AGENT}`);
    expect(response.status).toBe(200);
    expect(agentDetailSchema.parse(await response.json())).toEqual({
      ...detail,
      effective_behavior: { applied: null, draft: null },
    });
  });

  test("a missing agent and a malformed id are both not found", async () => {
    expect(
      (
        await send(
          app(store({ get: async () => null })),
          "GET",
          `/v1/agents/${AGENT}`,
        )
      ).status,
    ).toBe(404);
    expect((await send(app(), "GET", "/v1/agents/not-a-uuid")).status).toBe(
      404,
    );
  });

  test("refuses an API key", async () => {
    expect((await send(keyOnly(), "GET", `/v1/agents/${AGENT}`)).status).toBe(
      403,
    );
  });
});

describe("PATCH /v1/agents/{id}", () => {
  test("an agent that keeps changing under the save is 409 REVISION_CONFLICT, and a refused release is answered with 200 and its reason", async () => {
    const api = app(store({ update: async () => ({ outcome: "stale" }) }));
    const response = await send(api, "PATCH", `/v1/agents/${AGENT}`, {
      card,
      connection_id: TEST_CONNECTION_ID,
    });
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("REVISION_CONFLICT");

    const released = await send(
      app(
        store({
          update: async () => ({
            outcome: "updated",
            detail,
            saved: {
              status: "pending",
              versionId: VERSION,
              behaviorRevision: 1,
            },
          }),
        }),
      ),
      "PATCH",
      `/v1/agents/${AGENT}`,
      { card, connection_id: "missing" },
    );
    expect(released.status).toBe(200);
    const body = saveAgentResponseSchema.parse(await released.json());
    // The installation has no such connection: the card is kept and the
    // refusal is the answer, not an error status.
    expect(body.release).toEqual({
      status: "failed",
      reason: "connection_unknown",
      release_id: null,
      version_id: body.versions.at(-1)?.id as string,
    });
  });

  test("a card becomes a new version", async () => {
    let update: unknown;
    const response = await send(
      app(
        store({
          update: async (input) => {
            update = input;
            return { outcome: "updated", detail, saved: null };
          },
        }),
      ),
      "PATCH",
      `/v1/agents/${AGENT}`,
      { card },
    );
    expect(response.status).toBe(200);
    expect(update).toMatchObject({
      agentId: AGENT,
      card: { card, contentSha256: expect.any(String) },
      updatedBy: OWNER_USER,
    });
  });

  test("a patch trims the name, clears the description with an empty one, and refuses a blank name", async () => {
    const updates: unknown[] = [];
    const api = app(
      store({
        update: async (input) => {
          updates.push(input);
          return { outcome: "updated", detail, saved: null };
        },
      }),
    );
    const path = `/v1/agents/${AGENT}`;
    expect(
      (await send(api, "PATCH", path, { name: " 재무 ", description: "  " }))
        .status,
    ).toBe(200);
    expect(updates[0]).toMatchObject({ name: "재무", description: null });
    expect((await send(api, "PATCH", path, { name: "  " })).status).toBe(400);
    expect(updates).toHaveLength(1);
  });

  test("refuses an empty patch, an unknown agent and an oversized body", async () => {
    expect((await send(app(), "PATCH", `/v1/agents/${AGENT}`, {})).status).toBe(
      400,
    );
    expect(
      (
        await send(app(), "PATCH", `/v1/agents/${AGENT}`, {
          card: { ...card, tone: "공손하게" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send(
          app(store({ update: async () => ({ outcome: "not_found" }) })),
          "PATCH",
          `/v1/agents/${AGENT}`,
          { name: "x" },
        )
      ).status,
    ).toBe(404);
    expect(
      (await send(app(), "PATCH", `/v1/agents/${AGENT}`, oversizedSave)).status,
    ).toBe(413);
    expect(
      (await send(keyOnly(), "PATCH", `/v1/agents/${AGENT}`, { name: "x" }))
        .status,
    ).toBe(403);
  });

  // Saving the rest would answer as if the switch were stored.
  test("a patch that names the removed automatic model move switch is 400, and nothing is saved", async () => {
    const updates: unknown[] = [];
    const api = app(
      store({
        update: async (input) => {
          updates.push(input);
          return { outcome: "not_found" };
        },
      }),
    );
    for (const auto_model_migration of [true, false]) {
      expect(
        (
          await send(api, "PATCH", `/v1/agents/${AGENT}`, {
            name: "x",
            auto_model_migration,
          })
        ).status,
      ).toBe(400);
    }
    expect(updates).toEqual([]);
  });

  test("packages_enabled from a person the policy refuses agent.manage on the agent is 403, and nothing is saved", async () => {
    const asked: unknown[] = [];
    const saved: unknown[] = [];
    const refusing: AuthorizationPolicy = {
      authorize: async (request, options) => {
        asked.push({ action: request.action, resource: request.resource.id });
        return request.action === "agent.manage"
          ? createAuthorizationPolicy().authorize(request, options)
          : allowing.authorize(request, options);
      },
    };
    const response = await send(
      app(
        store({
          update: async (input) => {
            saved.push(input);
            return { outcome: "updated", detail, saved: null };
          },
        }),
        { authorization: refusing },
      ),
      "PATCH",
      `/v1/agents/${AGENT}`,
      { packages_enabled: true },
    );
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("FORBIDDEN");
    expect(asked).toContainEqual({ action: "agent.manage", resource: AGENT });
    expect(saved).toEqual([]);
  });
});

describe("DELETE /v1/agents/{id}", () => {
  test("archives the agent as the caller and answers with the receipt", async () => {
    let archived: unknown;
    const response = await send(
      app(
        store({
          archive: async (input) => {
            archived = input;
            return { outcome: "archived", receiptId: RECEIPT };
          },
        }),
      ),
      "DELETE",
      `/v1/agents/${AGENT}`,
    );
    expect(response.status).toBe(200);
    expect(deleteAgentResponseSchema.parse(await response.json())).toEqual({
      receipt_id: RECEIPT,
    });
    expect(archived).toMatchObject({ agentId: AGENT, deletedBy: OWNER_USER });
  });

  test("a deleted agent is not found to a second delete and to every agent route", async () => {
    const deleted = new Set<string>();
    const api = app(
      store({
        archive: async ({ agentId }) => {
          deleted.add(agentId);
          return { outcome: "archived", receiptId: RECEIPT };
        },
      }),
      { deleted: async (_workspaceId, agentId) => deleted.has(agentId) },
    );
    expect((await send(api, "DELETE", `/v1/agents/${AGENT}`)).status).toBe(200);
    for (const [method, path] of [
      ["DELETE", `/v1/agents/${AGENT}`],
      ["GET", `/v1/agents/${AGENT}`],
      ["POST", `/v1/agents/${AGENT}/activate`],
    ] as const) {
      const response = await send(api, method, path, {});
      expect(response.status).toBe(404);
      expect(await codeOf(response)).toBe("NOT_FOUND");
    }
  });

  test("an unknown agent is 404 and an API key is refused", async () => {
    expect(
      (
        await send(
          app(store({ archive: async () => ({ outcome: "not_found" }) })),
          "DELETE",
          `/v1/agents/${AGENT}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (await send(keyOnly(), "DELETE", `/v1/agents/${AGENT}`)).status,
    ).toBe(403);
  });
});

describe("POST /v1/agents/{id}/releases", () => {
  const path = `/v1/agents/${AGENT}/releases`;
  const body = {
    version_id: VERSION,
    connection_id: TEST_CONNECTION_ID,
    repository_id: "sample-app",
  };

  test("releases a version with a hash id and no credential", async () => {
    const response = await send(app(), "POST", path, body);
    expect(response.status).toBe(200);
    const released = createAgentReleaseResponseSchema.parse(
      await response.json(),
    );
    expect(released.created).toBe(true);
    expect(released.release.id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(released.release.repository_id).toBe("sample-app");
    expect(released.release.approved_by).toBeNull();
    expect(JSON.stringify(released)).not.toContain("catalog-provider-key");
  });

  test("refuses a note and answers without one", async () => {
    for (const note of ["hotfix", null]) {
      const response = await send(app(), "POST", path, { ...body, note });
      expect(response.status).toBe(400);
      expect(await codeOf(response)).toBe("BAD_REQUEST");
    }
    const released = await (await send(app(), "POST", path, body)).json();
    expect(released.release).not.toHaveProperty("note");
  });

  test("a release without a repository is made on none", async () => {
    const { repository_id: _, ...bare } = body;
    const response = await send(app(), "POST", path, bare);
    expect(response.status).toBe(200);
    const released = createAgentReleaseResponseSchema.parse(
      await response.json(),
    );
    expect(released.release.repository_id).toBeNull();
    expect(released.release.connection_id).toBe(TEST_CONNECTION_ID);
  });

  test("a release for an agent whose GitHub settings have a row of their own is 409", async () => {
    const response = await send(
      app(
        store({
          insertRelease: async () => ({ outcome: "github_settings_exist" }),
        }),
      ),
      "POST",
      path,
      body,
    );
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("ALREADY_EXISTS");
  });

  test("a stored card that still holds built-in tool fields releases; an unknown connection is 422", async () => {
    const legacy = {
      ...detail.versions[0],
      card: {
        ...card,
        capabilities: {
          ...card.capabilities,
          tools: ["Bash"],
          forbidden: ["Read"],
        },
      },
    } as unknown as NonNullable<AgentDetail["versions"][0]>;
    const released = await send(
      app(store({ findVersion: async () => legacy })),
      "POST",
      path,
      body,
    );
    expect(released.status).toBe(200);
    expect(
      (
        await send(app(), "POST", path, {
          ...body,
          connection_id: "missing",
        })
      ).status,
    ).toBe(422);
  });

  test("another agent's version is not found; a bad body is 400 or 413", async () => {
    expect(
      (
        await send(
          app(store({ findVersion: async () => null })),
          "POST",
          path,
          body,
        )
      ).status,
    ).toBe(404);
    expect((await send(app(), "POST", path, { version_id: "x" })).status).toBe(
      400,
    );
    expect((await send(app(), "POST", path, oversized)).status).toBe(413);
    expect((await send(keyOnly(), "POST", path, body)).status).toBe(403);
  });
});

describe("POST /v1/agents/{id}/activate", () => {
  const path = `/v1/agents/${AGENT}/activate`;
  const body = { release_id: storedRelease().id, expected_revision: -1 };

  test("moves the pointer and names the receipt", async () => {
    const response = await send(app(), "POST", path, body);
    expect(response.status).toBe(200);
    expect(activateAgentResponseSchema.parse(await response.json())).toEqual({
      active_release_id: body.release_id,
      previous_release_id: null,
      activation_revision: 0,
      receipt_id: RECEIPT,
    });
  });

  test("a stale revision is 409 REVISION_CONFLICT", async () => {
    const response = await send(
      app(
        store({
          activate: async () => ({
            outcome: "conflict",
            activeReleaseId: "sha256:other",
            revision: 4,
          }),
        }),
      ),
      "POST",
      path,
      body,
    );
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("REVISION_CONFLICT");
  });

  test("a release naming an unbound credential is 409 CREDENTIAL_UNBOUND with the names", async () => {
    const response = await send(
      app(store(), { unbound: ["mcp-notion", "slack_bot_token"] }),
      "POST",
      path,
      body,
    );
    expect(response.status).toBe(409);
    const { error } = (await response.json()) as {
      error: { code: string; details: unknown };
    };
    expect(error.code).toBe("CREDENTIAL_UNBOUND");
    expect(
      activationCredentialUnboundDetailsSchema.parse(error.details),
    ).toEqual({
      reason_code: "credential_unbound",
      missing: ["mcp-notion", "slack_bot_token"],
    });
  });

  test("another agent's or a missing release is not found", async () => {
    const elsewhere = {
      ...storedRelease(),
      agent_id: "019a0000-0000-7000-8000-0000000000ff",
    };
    elsewhere.id = deriveReleaseId(elsewhere);
    for (const found of [null, elsewhere]) {
      const response = await send(
        app(store({ findRelease: async () => found })),
        "POST",
        path,
        body,
      );
      expect(response.status).toBe(404);
    }
  });

  test("refuses a bad body, an oversized one and an API key", async () => {
    expect(
      (
        await send(app(), "POST", path, {
          release_id: "x",
          expected_revision: -2,
        })
      ).status,
    ).toBe(400);
    expect((await send(app(), "POST", path, oversized)).status).toBe(413);
    expect((await send(keyOnly(), "POST", path, body)).status).toBe(403);
  });
});

describe("an agent save's body carries agents_md up to 256 KiB", () => {
  const korean = "가".repeat(REPOSITORY_INSTRUCTIONS_WARN_LENGTH + 1);
  const create = {
    slug: "finance",
    name: "재무 분석가",
    managing_team_id: detail.agent.managing_team_id,
    card: { ...card, agents_md: korean },
  };
  const path = `/v1/agents/${AGENT}`;

  test("a console admin stores Korean instructions past 64 KiB and is warned", async () => {
    expect(new TextEncoder().encode(korean).length).toBeGreaterThan(
      REQUEST_BODY_MAX_BYTES,
    );
    let stored: string | undefined;
    const api = app(
      store({
        create: async (input) => {
          stored = input.card.agents_md;
          return { outcome: "created", detail };
        },
      }),
      { console: "admin" },
    );
    const response = await send(
      api,
      "POST",
      "/v1/agents",
      create,
      consoleHeaders,
    );
    expect(response.status).toBe(201);
    expect(
      saveAgentResponseSchema.parse(await response.json()).warnings,
    ).toEqual(["agents_md_long"]);
    expect(stored).toBe(korean);
  });

  test("an edit takes 256 KiB and refuses one byte more", async () => {
    let stored: string | undefined;
    const api = app(
      store({
        update: async (input) => {
          stored = input.card?.card.agents_md;
          return { outcome: "updated", detail, saved: null };
        },
      }),
      { console: "admin" },
    );
    const full = "a".repeat(REPOSITORY_INSTRUCTIONS_MAX_BYTES);
    const saved = await send(
      api,
      "PATCH",
      path,
      { card: { ...card, agents_md: full } },
      consoleHeaders,
    );
    expect(saved.status).toBe(200);
    expect(stored).toBe(full);

    stored = undefined;
    const refused = await send(
      api,
      "PATCH",
      path,
      { card: { ...card, agents_md: `${full}a` } },
      consoleHeaders,
    );
    expect(refused.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(await refused.json());
    expect(
      requestBodyInvalidDetailsSchema
        .parse(error.details)
        .issues.map((issue) => issue.path),
    ).toEqual(["card.agents_md"]);
    expect(stored).toBeUndefined();
  });

  test("a key is refused, and a console member and every other route keep the 64 KiB body", async () => {
    const big = { card: { ...card, agents_md: korean } };
    expect((await send(keyOnly(), "PATCH", path, big)).status).toBe(403);
    expect(
      (
        await send(
          app(store(), { console: "member" }),
          "PATCH",
          path,
          big,
          consoleHeaders,
        )
      ).status,
    ).toBe(413);
    const admin = app(store(), { console: "admin" });
    for (const other of [`${path}/releases`, `${path}/activate`]) {
      expect(
        (await send(admin, "POST", other, oversized, consoleHeaders)).status,
      ).toBe(413);
    }
  });

  test("the larger ingest limit holds only for the save routes themselves", async () => {
    // A handler that reads the raw body answers 200 if ingest let it through,
    // so only the ingest limit can produce the 413 here.
    const probe = "/agents/probe/sub";
    const admin = app(store(), { console: "admin", rawProbe: probe });
    for (const method of ["POST", "PATCH"]) {
      const refused = await send(
        admin,
        method,
        `/v1${probe}`,
        oversized,
        consoleHeaders,
      );
      expect(refused.status).toBe(413);
      expect(await codeOf(refused)).toBe("PAYLOAD_TOO_LARGE");
      const small = await send(
        admin,
        method,
        `/v1${probe}`,
        { name: "x" },
        consoleHeaders,
      );
      expect(small.status).toBe(200);
    }
  });
});
