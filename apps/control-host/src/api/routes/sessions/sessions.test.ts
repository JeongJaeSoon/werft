import { describe, expect, test } from "bun:test";
import {
  type AgentRelease,
  type ApiErrorCode,
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type RoutineLocalTime,
  requestBodyInvalidDetailsSchema,
  TIME_ZONE_HEADER,
  type TurnSummary,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  createAuthorizationPolicy,
  createSessionService,
  type IdentityStore,
  InvalidCursorError,
  type ResolvedWebSession,
  type SessionControl,
  type SessionDetailRecord,
  type SessionFleetReader,
  type SessionReader,
  type SessionUnitOfWork,
} from "@werft-ai/platform";
import { TEST_CONNECTION_ID, testCatalog } from "../../../testing/catalog.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSessionRoutes } from "./sessions.ts";

const createApiApp = recordRouteErrors("routes/sessions/sessions.test.ts");

const RELEASE = `sha256:${"a".repeat(64)}`;
const catalog = testCatalog({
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
    // Registered, but outside the workspace ceiling.
    "other-app": {
      url: "https://example.invalid/other.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});

/** The release every session here runs, on the test connection. */
function release(connectionId: string = TEST_CONNECTION_ID): AgentRelease {
  return {
    id: RELEASE,
    agent_id: "019a0000-0000-7000-8000-0000000000a1",
    version_id: "019a0000-0000-7000-8000-0000000000a2",
    card_sha256: "a".repeat(64),
    connection_id: connectionId,
    repository_id: null,
    runtime_config_snapshot: {
      model: "claude-sonnet-5",
      runtime: { kind: "claude_agent_sdk", version: "0.3.319" },
    },
    effective_tools: { tools: ["Read"], mcp: [] },
    policy_pins: {},
    instructions_snapshot: null,
    created_by: null,
    created_at: "2026-10-11T00:00:00.000Z",
    approved_by: null,
    approved_at: "2026-10-11T00:00:00.000Z",
    label: "2026-10-11_09:00:00",
    activated_at: null,
    deactivated_at: null,
  } as AgentRelease;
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

/** The caller as a workspace key: only such a caller names a release. */
function inWorkspace(caller: Caller): Caller {
  const principal = caller.subject.principal;
  return principal
    ? {
        ...caller,
        subject: {
          ...caller.subject,
          principal: { ...principal, workspace_id: caller.ownerId },
        },
      }
    : caller;
}

function app(
  overrides: Partial<SessionUnitOfWork & SessionReader & SessionControl> = {},
  logger?: StructuredLogger,
  authorization: AuthorizationPolicy = createAuthorizationPolicy(),
  options: {
    workspace?: boolean;
    connectionId?: string;
    identity?: IdentityStore;
    fleet?: SessionFleetReader;
    published?: boolean;
  } = {},
) {
  const build = (policy: AuthorizationPolicy) =>
    createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: policy,
      ...(options.fleet ? { fleet: options.fleet } : {}),
      catalog,
      releases: {
        resolveRelease: async () => release(options.connectionId),
        activeReleaseOf: async (_workspaceId, releaseId) =>
          options.published === false ? null : releaseId,
        activeReleaseOfAgent: async (_workspaceId, agentId) =>
          agentId === release().agent_id ? RELEASE : null,
        notRunnableReason: async () => null,
        agentGitHubSettings: async () => null,
        repositoryCeiling: async () => ({
          repository_ids: ["sample-app", "gone-app"],
          github_app_repositories: "listed",
        }),
      },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
        ...overrides,
      },
      controls: {
        terminateAtomic: async () => {
          throw new Error("not reached");
        },
        pauseAtomic: async () => {
          throw new Error("not reached");
        },
        closeAtomic: async () => {
          throw new Error("not reached");
        },
        decideRecoveryAtomic: async () => {
          throw new Error("not reached");
        },
        resumeAtomic: async () => {
          throw new Error("not reached");
        },
        renameAtomic: async () => {
          throw new Error("not reached");
        },
        ...overrides,
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: async () => null,
        ...overrides,
      },
    });
  const service = build(authorization);
  // A workspace key whose scopes the policy would read from its stored row;
  // what is tested here is the session service's own checks.
  const starter = build(allowing);
  return createApiApp({
    ...(logger ? { logger } : {}),
    ...(options.identity ? { identity: options.identity } : {}),
    registerRoutes: (router) =>
      registerSessionRoutes(
        router,
        options.workspace === false
          ? service
          : {
              ...service,
              createSession: (caller, input) =>
                starter.createSession(inWorkspace(caller), input),
            },
      ),
  });
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return app().request("/v1/sessions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: bearerFor("owner-a"),
      "Idempotency-Key": "key-1",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const valid = {
  agent_id: release().agent_id,
  repository_id: "sample-app",
  message: "hello",
};

async function errorCode(response: Response) {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

describe("POST /v1/sessions validation", () => {
  test("requires Idempotency-Key", async () => {
    const response = await post(valid, { "Idempotency-Key": "" });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("BAD_REQUEST");
  });

  test("an invalid body names each field at fault in details", async () => {
    const issuesOf = async (body: unknown) => {
      const response = await post(body);
      expect(response.status).toBe(400);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.message).toBe("Request body is invalid");
      return requestBodyInvalidDetailsSchema.parse(error.details).issues;
    };
    const { agent_id: _, ...unnamed } = valid;
    expect((await issuesOf(unnamed)).map((issue) => issue.path)).toEqual([
      "agent_id",
    ]);
    expect(
      (await issuesOf({ ...valid, message: "", title: 7 })).map(
        (issue) => issue.path,
      ),
    ).toEqual(["title", "message"]);
  });

  test("an API key's session names its agent by agent_id alone", async () => {
    const pinned: string[] = [];
    const answer = {
      session_id: crypto.randomUUID(),
      turn_id: "1",
      receipt_id: crypto.randomUUID(),
      receipt_status: "accepted",
      status: "queued",
    } as const;
    const request = (body: unknown) =>
      app({
        acceptInputAtomic: async (input) => {
          pinned.push(input.agentReleaseId);
          return { outcome: "accepted", response: answer };
        },
      }).request("/v1/sessions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: bearerFor("owner-a"),
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify(body),
      });
    const { agent_id: _, ...unnamed } = valid;
    const cases = [
      ["agent_id", valid],
      ["agent_release_id", { ...unnamed, agent_release_id: RELEASE }],
      ["both", { ...valid, agent_release_id: RELEASE }],
      ["settings_id", { ...unnamed, settings_id: RELEASE }],
      ["agent_id and settings_id", { ...valid, settings_id: RELEASE }],
      ["neither", unnamed],
      [
        "an agent not in the workspace",
        { ...unnamed, agent_id: crypto.randomUUID() },
      ],
      ["a preview by agent_id", { ...valid, preview: true }],
      [
        "a preview by settings_id",
        { ...unnamed, settings_id: RELEASE, preview: true },
      ],
    ] as const;
    const answered = [];
    for (const [name, body] of cases) {
      const response = await request(body);
      answered.push([
        name,
        response.status,
        response.status === 201 ? null : await errorCode(response),
      ]);
    }
    expect(answered).toEqual([
      ["agent_id", 201, null],
      ["agent_release_id", 400, "BAD_REQUEST"],
      ["both", 400, "BAD_REQUEST"],
      ["settings_id", 400, "BAD_REQUEST"],
      ["agent_id and settings_id", 400, "BAD_REQUEST"],
      ["neither", 400, "BAD_REQUEST"],
      ["an agent not in the workspace", 404, "NOT_FOUND"],
      ["a preview by agent_id", 400, "BAD_REQUEST"],
      ["a preview by settings_id", 400, "BAD_REQUEST"],
    ]);
    // The start runs the agent's active settings.
    expect(pinned).toEqual([RELEASE]);
  });

  // A key's preview is refused by the service anyway; only a console caller,
  // whom the service lets preview, shows the body check itself.
  test("a console preview by agent_id or a former name is 400; by settings_id it starts", async () => {
    const session: ResolvedWebSession = {
      sessionId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      email: "ada@example.com",
      displayName: "Ada",
      locale: null,
      workspaceId: crypto.randomUUID(),
      role: "owner",
      expiresAt: new Date(Date.now() + 60_000),
    };
    const identity = {
      resolveWebSession: async () => session,
      renewWebSession: async () => null,
    } as unknown as IdentityStore;
    const pinned: string[] = [];
    const console = app(
      {
        acceptInputAtomic: async (input) => {
          pinned.push(input.agentReleaseId);
          return {
            outcome: "accepted",
            response: {
              session_id: crypto.randomUUID(),
              turn_id: "1",
              receipt_id: crypto.randomUUID(),
              receipt_status: "accepted",
              status: "queued",
            },
          };
        },
      },
      undefined,
      undefined,
      { identity, published: false },
    );
    const request = (body: unknown) =>
      console.request("/v1/sessions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          Cookie: `${WEB_SESSION_COOKIE_NAME}=${crypto.randomUUID()}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify(body),
      });
    const { agent_id: _, ...unnamed } = valid;
    for (const byAgent of [valid, { ...valid, settings_id: RELEASE }]) {
      const refused = await request({ ...byAgent, preview: true });
      expect(refused.status).toBe(400);
      const { error } = apiErrorResponseSchema.parse(await refused.json());
      expect(
        requestBodyInvalidDetailsSchema
          .parse(error.details)
          .issues.map((issue) => issue.path),
      ).toEqual(["settings_id"]);
    }
    expect(pinned).toEqual([]);
    const former = { agent_release_id: RELEASE };
    for (const [named, status] of [
      [former, 400],
      [{ settings_id: RELEASE }, 201],
    ] as const) {
      const started = await request({ ...unnamed, ...named, preview: true });
      expect(started.status).toBe(status);
    }
    expect(pinned).toEqual([RELEASE]);
  });

  // 94S-1999: a session's Slack thread (and with it a private channel's
  // scope) comes from the Slack role alone. The API takes no thread, so no
  // key opens a session in a private channel's thread.
  test("a Slack thread in the body is refused; the session API takes none", async () => {
    for (const extra of [
      { slack_message: { team_id: "T0ACME", channel_id: "C0PRIV", ts: "1.2" } },
      { channel_id: "C0PRIV", thread_ts: "1.2" },
      { parent_conversation_id: "019a0000-0000-7000-8000-00000000c0a1" },
      { share_scope: "private_channel" },
    ]) {
      const response = await post({ ...valid, ...extra });
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe("BAD_REQUEST");
    }
  });

  test("attached_repository_ids: 400 for a repeated or invalid id; 403 for an agent with no GitHub settings, at any count", async () => {
    for (const ids of [
      ["docs", "docs"],
      ["../docs"],
      ["origin"],
      ["docs.lock"],
      [""],
    ]) {
      const response = await post({ ...valid, attached_repository_ids: ids });
      expect(response.status).toBe(400);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(
        requestBodyInvalidDetailsSchema
          .parse(error.details)
          .issues.every((issue) =>
            issue.path.startsWith("attached_repository_ids"),
          ),
      ).toBe(true);
    }
    // The old cap of 32 is gone: 33 and 40 reach the release check.
    for (const count of [32, 33, 40]) {
      const unreleased = await post({
        ...valid,
        attached_repository_ids: Array.from(
          { length: count },
          (_, i) => `r-${i}`,
        ),
      });
      expect(unreleased.status).toBe(403);
      expect(await unreleased.json()).toMatchObject({
        error: {
          code: "GITHUB_REFUSED",
          details: { reason_code: "repository_not_allowed", receipt_id: null },
        },
      });
    }
  });

  test("a repository outside the workspace ceiling is 403; one the catalog lost is 422", async () => {
    const unsupported = async () => ({ outcome: "unsupported" }) as const;
    const request = (body: unknown, connectionId?: string) =>
      app(
        { acceptInputAtomic: unsupported },
        undefined,
        undefined,
        connectionId === undefined ? {} : { connectionId },
      ).request("/v1/sessions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: bearerFor("owner-a"),
          "Idempotency-Key": "key-1",
        },
        body: JSON.stringify(body),
      });
    const outside = await request({ ...valid, repository_id: "other-app" });
    expect(outside.status).toBe(403);
    expect(await errorCode(outside)).toBe("GITHUB_REFUSED");
    // Inside the ceiling, but no longer in the catalog.
    const gone = await request({ ...valid, repository_id: "gone-app" });
    expect(gone.status).toBe(422);
    expect(await errorCode(gone)).toBe("UNSUPPORTED_CAPABILITY");
    // A model the connection does not run cannot start either.
    const elsewhere = await request(valid, "removed-connection");
    expect(elsewhere.status).toBe(422);
  });

  test("a key from before workspaces names no agent release", async () => {
    const response = await app({}, undefined, undefined, {
      workspace: false,
    }).request("/v1/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify(valid),
    });
    expect(response.status).toBe(404);
  });

  test("replays an accepted receipt even when the catalog no longer lists the release's connection", async () => {
    const replayed = {
      session_id: crypto.randomUUID(),
      turn_id: "1",
      receipt_id: crypto.randomUUID(),
      receipt_status: "accepted",
      status: "queued",
    } as const;
    const response = await app(
      {
        acceptInputAtomic: async (input) => {
          expect(input.repository).toBeNull();
          expect(input.channel).toBe("api");
          return { outcome: "replayed", response: replayed };
        },
      },
      undefined,
      undefined,
      { connectionId: "removed-connection" },
    ).request("/v1/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify(valid),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(replayed);
  });

  test("maps storage connection failures to a retryable 503", async () => {
    const down = Object.assign(new Error("connection terminated"), {
      code: "57P01",
    });
    const response = await app({
      acceptInputAtomic: async () => {
        throw new Error("query failed", { cause: down });
      },
    }).request("/v1/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify(valid),
    });
    expect(response.status).toBe(503);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error,
    ).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    const list = await app({
      listSessions: async () => {
        throw down;
      },
    }).request("/v1/sessions", {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(list.status).toBe(503);
    const saturated = await app({
      listSessions: async () => {
        throw Object.assign(new Error("too many connections"), {
          code: "53300",
        });
      },
    }).request("/v1/sessions", {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(saturated.status).toBe(503);
  });

  test("maps an idempotency conflict to 409 and a full store to 413", async () => {
    const refused = (outcome: "conflict" | "storage_exhausted") =>
      app({ acceptInputAtomic: async () => ({ outcome }) }).request(
        "/v1/sessions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: bearerFor("owner-a"),
            "Idempotency-Key": "key-1",
          },
          body: JSON.stringify(valid),
        },
      );
    const conflict = await refused("conflict");
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe("IDEMPOTENCY_CONFLICT");
    const full = await refused("storage_exhausted");
    expect(full.status).toBe(413);
    expect(await errorCode(full)).toBe("STORAGE_LIMIT_EXCEEDED");
  });

  test("answers 413 for an oversized body and for an oversized message", async () => {
    const body = await post({ ...valid, message: "x".repeat(65 * 1024) });
    expect(body.status).toBe(413);
    const message = await post({ ...valid, message: "x".repeat(33 * 1024) });
    expect(message.status).toBe(413);
    expect(await errorCode(message)).toBe("PAYLOAD_TOO_LARGE");
    expect(
      (
        await post(
          { ...valid, message: "x".repeat(31 * 1024) },
          { "Idempotency-Key": "k" },
        )
      ).status,
    ).toBe(500);
  });
});

describe("GET /v1/sessions validation", () => {
  test("rejects limit above 100 and unknown status", async () => {
    const headers = { Authorization: bearerFor("owner-a") };
    expect(
      (await app().request("/v1/sessions?limit=101", { headers })).status,
    ).toBe(400);
    expect(
      (await app().request("/v1/sessions?status=bogus", { headers })).status,
    ).toBe(400);
    expect(
      (await app().request("/v1/sessions?limit=100", { headers })).status,
    ).toBe(200);
  });

  test("rejects an unknown relation and an empty or overlong q, list and counts alike", async () => {
    const headers = { Authorization: bearerFor("owner-a") };
    for (const path of ["/v1/sessions", "/v1/sessions/counts"]) {
      for (const query of [
        "relation=mine",
        "q=",
        "q=%20%20",
        `q=${"x".repeat(201)}`,
      ]) {
        expect(
          (await app().request(`${path}?${query}`, { headers })).status,
        ).toBe(400);
      }
    }
  });

  test("takes last_turn_cut_off as true or false and passes it to the reader", async () => {
    const headers = { Authorization: bearerFor("owner-a") };
    const seen: unknown[] = [];
    const reader = app({
      listSessions: async (_owner, query) => {
        seen.push(query);
        return { items: [], next_cursor: null };
      },
    });
    expect(
      (
        await reader.request(
          "/v1/sessions?status=idle&last_turn_cut_off=true",
          { headers },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await reader.request("/v1/sessions?last_turn_cut_off=false", {
          headers,
        })
      ).status,
    ).toBe(200);
    expect(
      (await reader.request("/v1/sessions?last_turn_cut_off=yes", { headers }))
        .status,
    ).toBe(400);
    expect(seen).toEqual([
      { limit: 50, status: "idle", last_turn_cut_off: "true" },
      { limit: 50, last_turn_cut_off: "false" },
    ]);
  });

  test("passes relation and q to the reader, trimmed", async () => {
    const seen: unknown[] = [];
    const counts = {
      counts: {
        queued: 0,
        running: 1,
        needs_input: 0,
        idle: 2,
        failed: 0,
        stopped: 0,
        cut_off: 0,
      },
      total: 3,
    };
    const reader = app(
      {
        listSessions: async (_owner, query) => {
          seen.push(query);
          return { items: [], next_cursor: null };
        },
        countSessions: async (_owner, query) => {
          seen.push(query);
          return counts;
        },
        getSession: async () => {
          throw new Error("counts is not a session id");
        },
      },
      undefined,
      allowing,
    );
    const headers = { Authorization: bearerFor("owner-a") };
    expect(
      (
        await reader.request("/v1/sessions?relation=shared&q=%20Fix%20", {
          headers,
        })
      ).status,
    ).toBe(200);
    const response = await reader.request(
      "/v1/sessions/counts?relation=assigned&q=abc",
      { headers },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(counts);
    expect(seen).toEqual([
      { limit: 50, relation: "shared", q: "Fix" },
      { relation: "assigned", q: "abc" },
    ]);
  });

  test("counts by agent answers the rows as they were read, and refuses another split", async () => {
    const seen: unknown[] = [];
    const counted = {
      counts: {
        queued: 0,
        running: 1,
        needs_input: 0,
        idle: 0,
        failed: 0,
        stopped: 0,
        cut_off: 0,
      },
      agents: [
        {
          agent: null,
          agent_hidden: true,
          sessions: { running: 1, needs_input: 0, idle: 0 },
        },
      ],
      total: 1,
    };
    const reader = app(
      {
        countSessions: async (_owner, query) => {
          seen.push(query);
          return counted;
        },
      },
      undefined,
      allowing,
    );
    const headers = { Authorization: bearerFor("owner-a") };
    const response = await reader.request("/v1/sessions/counts?by=agent", {
      headers,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(counted);
    expect(seen).toEqual([{ by: "agent" }]);
    expect(
      (await reader.request("/v1/sessions/counts?by=model", { headers }))
        .status,
    ).toBe(400);
  });

  test("counts take agent_id as the list does and refuse one that is not an id", async () => {
    const seen: unknown[] = [];
    const reader = app(
      {
        countSessions: async (_owner, query) => {
          seen.push(query);
          return {
            counts: {
              queued: 0,
              running: 0,
              needs_input: 0,
              idle: 0,
              failed: 0,
              stopped: 0,
              cut_off: 0,
            },
            total: 0,
          };
        },
      },
      undefined,
      allowing,
    );
    const headers = { Authorization: bearerFor("owner-a") };
    const agent = crypto.randomUUID();
    expect(
      (
        await reader.request(`/v1/sessions/counts?agent_id=${agent}`, {
          headers,
        })
      ).status,
    ).toBe(200);
    expect(seen).toEqual([{ agent_id: agent }]);
    expect(
      (await reader.request("/v1/sessions/counts?agent_id=nope", { headers }))
        .status,
    ).toBe(400);
  });

  test("counts answer an owner with out_of_view, and cost and open requests read for the same agent", async () => {
    const queries: unknown[] = [];
    const none = {
      queued: 0,
      running: 0,
      needs_input: 0,
      idle: 0,
      failed: 0,
      stopped: 0,
      cut_off: 0,
    };
    const fleet: SessionFleetReader = {
      openRequests: async (_owner, query) => {
        queries.push(query);
        return [];
      },
      openPlaces: async (_owner, query) => {
        queries.push(query);
        return [];
      },
      costOf: async (_owner, query) => {
        queries.push(query);
        return "2.500000";
      },
      outOfViewCounts: async () => ({ out_of_view: { ...none, idle: 4 } }),
      agentFleet: async () => new Map(),
    };
    const reader = app(
      { countSessions: async () => ({ counts: none, total: 0 }) },
      undefined,
      allowing,
      { fleet },
    );
    const agent = crypto.randomUUID();
    const response = await reader.request(
      `/v1/sessions/counts?agent_id=${agent}`,
      { headers: { Authorization: bearerFor("owner-a") } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      out_of_view: { idle: 4 },
      cost_usd: "2.500000",
      awaiting_me: 0,
    });
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) expect(query).toEqual({ agent_id: agent });
  });

  test("accepts lists of public statuses and admission states on list and counts", async () => {
    const seen: unknown[] = [];
    const counts = {
      counts: {
        queued: 0,
        running: 1,
        needs_input: 0,
        idle: 2,
        failed: 0,
        stopped: 0,
        cut_off: 0,
      },
      total: 3,
    };
    const reader = app(
      {
        listSessions: async (_owner, query) => {
          seen.push(query);
          return { items: [], next_cursor: null };
        },
        countSessions: async (_owner, query) => {
          seen.push(query);
          return counts;
        },
        getSession: async () => {
          throw new Error("counts is not a session id");
        },
      },
      undefined,
      allowing,
    );
    const headers = { Authorization: bearerFor("owner-a") };
    expect(
      (
        await reader.request(
          "/v1/sessions?status=idle,stopped&admission_state=closed,stopped",
          { headers },
        )
      ).status,
    ).toBe(200);
    const response = await reader.request(
      "/v1/sessions/counts?status=idle,stopped&admission_state=closed,stopped",
      { headers },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(counts);
    expect(seen).toEqual([
      {
        limit: 50,
        status: "idle,stopped",
        admission_state: "closed,stopped",
      },
      {
        status: "idle,stopped",
        admission_state: "closed,stopped",
      },
    ]);
    for (const path of ["/v1/sessions", "/v1/sessions/counts"]) {
      for (const filter of [
        "status=idle,unknown",
        "status=idle,",
        "admission_state=closed,unknown",
      ]) {
        expect(
          (await reader.request(`${path}?${filter}`, { headers })).status,
        ).toBe(400);
      }
    }
  });

  test("answers a counts read that cannot reach storage with a retryable 503", async () => {
    const response = await app(
      {
        countSessions: async () => {
          throw Object.assign(new Error("connection terminated"), {
            code: "57P01",
          });
        },
      },
      undefined,
      allowing,
    ).request("/v1/sessions/counts", {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(response.status).toBe(503);
  });

  test("treats a malformed session id as not found", async () => {
    const response = await app().request("/v1/sessions/not-a-uuid", {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(response.status).toBe(404);
  });
});

const sessionId = "019a0000-0000-7000-8000-000000000001";
const messagesPath = `/v1/sessions/${sessionId}/messages`;

function postMessage(
  body: unknown,
  overrides: Partial<SessionUnitOfWork & SessionReader> = {},
  headers: Record<string, string> = {},
  path = messagesPath,
) {
  return app(overrides).request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: bearerFor("owner-a"),
      "Idempotency-Key": "key-1",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /v1/sessions/{id}/messages validation", () => {
  const accepted = {
    turn_id: "2",
    receipt_id: crypto.randomUUID(),
    receipt_status: "accepted",
  } as const;

  test("answers 202 with the acceptance and defaults mode to enqueue", async () => {
    const response = await postMessage(
      { message: "Apply the proposed fix." },
      {
        appendInputAtomic: async (input) => {
          expect(input).toMatchObject({
            principal: { ownerId: "owner-a" },
            sessionId,
            idempotencyKey: "key-1",
            message: "Apply the proposed fix.",
            channel: "api",
          });
          return { outcome: "accepted", response: accepted };
        },
      },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual(accepted);
  });

  test("a start, a message and a turn gone on with are queued with the browser's zone, and with none where it is not one that is known", async () => {
    const zones: [string, string | undefined][] = [];
    const inputs: Partial<SessionUnitOfWork> = {
      acceptInputAtomic: async (input) => {
        zones.push(["start", input.timeZone]);
        return { outcome: "conflict" };
      },
      appendInputAtomic: async (input) => {
        zones.push([
          input.continueTurn === undefined ? "message" : "continue",
          input.timeZone,
        ]);
        return { outcome: "accepted", response: accepted };
      },
    };
    for (const zone of ["Asia/Tokyo", "Asia/Tokyo) and be brief"]) {
      const headers = {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
        [TIME_ZONE_HEADER]: zone,
      };
      const request = (path: string, body: unknown) =>
        app(inputs).request(path, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
      await request("/v1/sessions", valid);
      const at = `/v1/sessions/${sessionId}`;
      expect((await request(`${at}/messages`, { message: "hi" })).status).toBe(
        202,
      );
      expect((await request(`${at}/turns/3/continue`, {})).status).toBe(202);
    }
    expect(zones).toEqual([
      ["start", "Asia/Tokyo"],
      ["message", "Asia/Tokyo"],
      ["continue", "Asia/Tokyo"],
      ["start", undefined],
      ["message", undefined],
      ["continue", undefined],
    ]);
  });

  test("requires Idempotency-Key and rejects unknown mode or extra fields", async () => {
    const missing = await postMessage(
      { message: "hi" },
      {},
      { "Idempotency-Key": "" },
    );
    expect(missing.status).toBe(400);
    expect((await postMessage({ message: "hi", mode: "steer" })).status).toBe(
      400,
    );
    expect((await postMessage({ message: "hi", extra: 1 })).status).toBe(400);
    expect((await postMessage({ message: "" })).status).toBe(400);
    expect((await postMessage({ message: " \n\t " })).status).toBe(400);
    expect((await postMessage({ message: "x".repeat(33 * 1024) })).status).toBe(
      413,
    );
  });

  test("treats a malformed session id and an unknown session as 404", async () => {
    const malformed = await postMessage(
      { message: "hi" },
      {},
      {},
      "/v1/sessions/not-a-uuid/messages",
    );
    expect(malformed.status).toBe(404);
    const unknown = await postMessage(
      { message: "hi" },
      { appendInputAtomic: async () => ({ outcome: "not_found" }) },
    );
    expect(unknown.status).toBe(404);
    expect(await errorCode(unknown)).toBe("NOT_FOUND");
  });

  test("maps admission states to 409 codes", async () => {
    const cases = [
      ["pausing", "SESSION_PAUSED"],
      ["paused", "SESSION_PAUSED"],
      ["resuming", "SESSION_RESUMING"],
      ["stopping", "SESSION_STOPPED"],
      ["stopped", "SESSION_STOPPED"],
      ["recovery_required", "RECOVERY_REQUIRED"],
      ["closed", "SESSION_CLOSED"],
    ] as const;
    for (const [admissionState, code] of cases) {
      const response = await postMessage(
        { message: "hi" },
        {
          appendInputAtomic: async () => ({
            outcome: "rejected",
            admissionState,
          }),
        },
      );
      expect(response.status, admissionState).toBe(409);
      expect(await errorCode(response), admissionState).toBe(code);
    }
    const conflict = await postMessage(
      { message: "hi" },
      { appendInputAtomic: async () => ({ outcome: "conflict" }) },
    );
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe("IDEMPOTENCY_CONFLICT");
    const full = await postMessage(
      { message: "hi" },
      { appendInputAtomic: async () => ({ outcome: "storage_exhausted" }) },
    );
    expect(full.status).toBe(413);
    expect(await errorCode(full)).toBe("STORAGE_LIMIT_EXCEEDED");
    const unpinned = await postMessage(
      { message: "hi" },
      { appendInputAtomic: async () => ({ outcome: "pin_required" }) },
    );
    expect(unpinned.status).toBe(422);
    expect(await errorCode(unpinned)).toBe("UNSUPPORTED_CAPABILITY");
  });

  test("maps storage connection failures to a retryable 503", async () => {
    const response = await postMessage(
      { message: "hi" },
      {
        appendInputAtomic: async () => {
          throw new Error("query failed", {
            cause: Object.assign(new Error("down"), { code: "08006" }),
          });
        },
      },
    );
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("BACKEND_UNAVAILABLE");
  });
});

describe("POST /v1/sessions/{id}/turns/{turn_id}/continue", () => {
  const continuePath = `/v1/sessions/${sessionId}/turns/3/continue`;
  const accepted = {
    turn_id: "4",
    receipt_id: crypto.randomUUID(),
    receipt_status: "accepted",
  } as const;
  const press = (
    overrides: Partial<SessionUnitOfWork & SessionReader> = {},
    headers: Record<string, string> = {},
    path = continuePath,
  ) =>
    app(overrides).request(path, {
      method: "POST",
      headers: {
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
        ...headers,
      },
    });

  test("answers 202 with the new turn, keyed by the lost turn and not the header", async () => {
    const response = await press({
      appendInputAtomic: async (input) => {
        expect(input).toMatchObject({
          principal: { ownerId: "owner-a" },
          sessionId,
          continueTurn: 3,
          idempotencyKey: "continue:3",
          message: "",
        });
        return { outcome: "accepted", response: accepted };
      },
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual(accepted);
  });

  test("a later turn already following it is 409 CONTROL_SUPERSEDED", async () => {
    const response = await press({
      appendInputAtomic: async () => ({ outcome: "superseded" }),
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("CONTROL_SUPERSEDED");
  });

  test("a turn that was not cut off, or a malformed id, is 404; the header is required", async () => {
    const other = await press({
      appendInputAtomic: async () => ({ outcome: "not_found" }),
    });
    expect(other.status).toBe(404);
    expect(await errorCode(other)).toBe("NOT_FOUND");
    expect(
      (await press({}, {}, `/v1/sessions/${sessionId}/turns/x/continue`))
        .status,
    ).toBe(404);
    expect((await press({}, { "Idempotency-Key": "" })).status).toBe(400);
  });

  test("a full store is 413", async () => {
    const stored = await press({
      appendInputAtomic: async () => ({ outcome: "storage_exhausted" }),
    });
    expect(stored.status).toBe(413);
    expect(await errorCode(stored)).toBe("STORAGE_LIMIT_EXCEEDED");
  });
});

describe("GET /v1/sessions/{id}/turns validation", () => {
  const headers = { Authorization: bearerFor("owner-a") };

  test("answers 404 for a foreign session, 400 for a bad limit or cursor", async () => {
    expect(
      (await app().request(`/v1/sessions/${sessionId}/turns`, { headers }))
        .status,
    ).toBe(404);
    expect(
      (
        await app().request(`/v1/sessions/${sessionId}/turns?limit=0`, {
          headers,
        })
      ).status,
    ).toBe(400);
    const badCursor = await app({
      listTurns: async () => {
        throw new InvalidCursorError();
      },
    }).request(`/v1/sessions/${sessionId}/turns?cursor=nope`, { headers });
    expect(badCursor.status).toBe(400);
  });

  for (const stored of ["a_reason_of_a_later_build", ""]) {
    test(`lists a turn whose stored terminal reason is ${JSON.stringify(stored)} as it is stored`, async () => {
      const turn = {
        turn_id: "1",
        session_id: sessionId,
        status: "failed",
        message: "Check the release",
        channel: "web",
        created_by: null,
        slack_permalink: null,
        slack_channel: null,
        terminal_reason: stored,
        error_code: null,
        checkpoint_revision: null,
        created_at: "2026-10-11T08:00:00Z",
        started_at: null,
        ended_at: null,
      } as unknown as TurnSummary;
      const listed = await app({
        listTurns: async () => ({
          items: [turn, { ...turn, turn_id: "2", terminal_reason: null }],
          next_cursor: null,
        }),
      }).request(`/v1/sessions/${sessionId}/turns`, { headers });
      expect(listed.status).toBe(200);
      const { items } = (await listed.json()) as { items: TurnSummary[] };
      expect(items.map((item) => item.terminal_reason)).toEqual([stored, null]);
    });
  }

  test("answers 404 for a turn the reader does not return", async () => {
    expect(
      (
        await app().request(`/v1/sessions/${sessionId}/turns/1`, {
          headers,
        })
      ).status,
    ).toBe(404);
    const foreign = await app().request(`/v1/sessions/${sessionId}/turns/1`, {
      headers: { Authorization: bearerFor("owner-b") },
    });
    expect(foreign.status).toBe(404);
    expect(
      apiErrorResponseSchema.parse(await foreign.json()).error.details,
    ).toBeNull();
  });
});

describe("POST /v1/sessions/{id}/terminate validation", () => {
  const terminatePath = `/v1/sessions/${sessionId}/terminate`;
  const terminate = (
    body: unknown,
    overrides: Partial<SessionControl> = {},
    headers: Record<string, string> = {},
    path = terminatePath,
  ) =>
    app(overrides).request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  test("answers 202 with the receipt and says external effects are not reverted", async () => {
    const receiptId = crypto.randomUUID();
    const response = await terminate(
      { expected_revision: 3, reason: "stuck" },
      {
        terminateAtomic: async (input) => {
          expect(input).toMatchObject({
            principal: { ownerId: "owner-a" },
            sessionId,
            idempotencyKey: "key-1",
            expectedRevision: 3,
            reason: "stuck",
          });
          return {
            outcome: "accepted",
            response: { receipt_id: receiptId, receipt_status: "accepted" },
          };
        },
      },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      receipt_id: receiptId,
      receipt_status: "accepted",
      external_effects_reverted: false,
    });
  });

  test("logs API latency with the request id and route template", async () => {
    const sink = new MemoryLogSink();
    const logger = new StructuredLogger({ sinks: [sink] });
    const receiptId = crypto.randomUUID();
    const response = await app(
      {
        terminateAtomic: async () => ({
          outcome: "accepted",
          response: { receipt_id: receiptId, receipt_status: "accepted" },
        }),
      },
      logger,
    ).request(terminatePath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify({ expected_revision: 3 }),
    });

    expect(response.status).toBe(202);
    const record = sink.records.find(
      ({ event }) => event === "api.request.completed",
    );
    const responseRequestId = response.headers.get("X-Request-Id");
    expect(responseRequestId).not.toBeNull();
    expect(record?.request_id).toBe(responseRequestId ?? undefined);
    expect(record?.fields).toMatchObject({
      operation: "api_request",
      outcome: "succeeded",
      reason_code: "none",
      route_template: "/v1/sessions/:id/terminate",
      method: "POST",
      status: 202,
      duration_ms: expect.any(Number),
    });
    expect(JSON.stringify(record)).not.toContain(sessionId);
  });

  test("requires Idempotency-Key, expected_revision, and rejects extra fields", async () => {
    expect(
      (await terminate({ expected_revision: 1 }, {}, { "Idempotency-Key": "" }))
        .status,
    ).toBe(400);
    expect((await terminate({ reason: "no revision" })).status).toBe(400);
    expect(
      (await terminate({ expected_revision: 1, force: true })).status,
    ).toBe(400);
    expect(
      (await terminate({ expected_revision: 1, reason: "x".repeat(65 * 1024) }))
        .status,
    ).toBe(413);
  });

  test("maps revision conflict, closed session and unknown session", async () => {
    const conflict = await terminate(
      { expected_revision: 1 },
      {
        terminateAtomic: async () => ({
          outcome: "revision_conflict",
          currentRevision: 4,
        }),
      },
    );
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe("REVISION_CONFLICT");
    const closed = await terminate(
      { expected_revision: 1 },
      {
        terminateAtomic: async () => ({
          outcome: "rejected",
          admissionState: "closed",
        }),
      },
    );
    expect(closed.status).toBe(409);
    expect(await errorCode(closed)).toBe("SESSION_CLOSED");
    const missing = await terminate(
      { expected_revision: 1 },
      { terminateAtomic: async () => ({ outcome: "not_found" }) },
    );
    expect(missing.status).toBe(404);
    const legacy = await terminate(
      { expected_revision: 1 },
      { terminateAtomic: async () => ({ outcome: "unsupported" }) },
    );
    expect(legacy.status).toBe(422);
    expect(await errorCode(legacy)).toBe("UNSUPPORTED_CAPABILITY");
    expect(
      (
        await terminate(
          { expected_revision: 1 },
          {},
          {},
          "/v1/sessions/not-a-uuid/terminate",
        )
      ).status,
    ).toBe(404);
  });
});

describe("POST /v1/sessions/{id}/recovery-decisions validation", () => {
  const path = `/v1/sessions/${sessionId}/recovery-decisions`;
  const decide = (
    body: unknown,
    overrides: Partial<SessionControl> = {},
    headers: Record<string, string> = {},
  ) =>
    app(overrides).request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const abandon = {
    decision: "abandon",
    expected_revision: 3,
    target_turn_id: "1",
    reason: "reviewed",
  };

  test("answers 202 with the decision receipt", async () => {
    const receiptId = crypto.randomUUID();
    const response = await decide(abandon, {
      decideRecoveryAtomic: async (input) => {
        expect(input).toMatchObject({
          principal: { ownerId: "owner-a" },
          sessionId,
          idempotencyKey: "key-1",
          decision: abandon,
        });
        return {
          outcome: "accepted",
          response: { receipt_id: receiptId, receipt_status: "succeeded" },
        };
      },
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      receipt_id: receiptId,
      receipt_status: "succeeded",
    });
  });

  test("confirm_completed without evidence_ref, unknown decision and extra fields are 400", async () => {
    expect(
      (
        await decide({
          decision: "confirm_completed",
          expected_revision: 1,
          target_turn_id: "1",
          reason: "r",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await decide({
          decision: "retry",
          expected_revision: 1,
          target_turn_id: "1",
          reason: "r",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await decide({
          decision: "close",
          expected_revision: 1,
          reason: "r",
          target_turn_id: "1",
        })
      ).status,
    ).toBe(400);
    expect((await decide(abandon, {}, { "Idempotency-Key": "" })).status).toBe(
      400,
    );
    expect(
      (await decide({ ...abandon, reason: "x".repeat(65 * 1024) })).status,
    ).toBe(413);
    // start_fresh's turn, when named, is a turn id.
    expect(
      (
        await decide({
          decision: "start_fresh",
          expected_revision: 1,
          reason: "r",
          target_turn_id: "",
        })
      ).status,
    ).toBe(400);
  });

  test("start_fresh and retry_restore reach the transaction as they were sent", async () => {
    for (const body of [
      {
        decision: "start_fresh" as const,
        expected_revision: 3,
        reason: "the checkpoint is gone; continue without it",
      },
      {
        decision: "start_fresh" as const,
        expected_revision: 3,
        reason: "no save point yet; run the first turn again",
        target_turn_id: "1",
      },
      {
        decision: "retry_restore" as const,
        expected_revision: 3,
        reason: "the proxy is fixed; restore the same checkpoint",
      },
    ]) {
      const response = await decide(body, {
        decideRecoveryAtomic: async (input) => {
          expect(input.decision).toEqual(body);
          return {
            outcome: "accepted",
            response: {
              receipt_id: crypto.randomUUID(),
              receipt_status: "succeeded",
            },
          };
        },
      });
      expect(response.status).toBe(202);
    }
    // retry_restore names no turn either: it restores the same pointer.
    expect(
      (
        await decide({
          decision: "retry_restore",
          expected_revision: 1,
          reason: "r",
          target_turn_id: "1",
        })
      ).status,
    ).toBe(400);
  });

  test("maps every refusal to its status and code", async () => {
    const cases: Array<
      [
        Awaited<ReturnType<SessionControl["decideRecoveryAtomic"]>>,
        number,
        ApiErrorCode,
      ]
    > = [
      [{ outcome: "conflict" }, 409, "IDEMPOTENCY_CONFLICT"],
      [{ outcome: "not_found" }, 404, "NOT_FOUND"],
      [
        { outcome: "revision_conflict", currentRevision: 4 },
        409,
        "REVISION_CONFLICT",
      ],
      [
        { outcome: "rejected", admissionState: "closed" },
        409,
        "SESSION_CLOSED",
      ],
      [{ outcome: "execution_unconfirmed" }, 409, "RECOVERY_REQUIRED"],
      [
        { outcome: "turn_not_unknown", turnStatus: "completed" },
        409,
        "REQUEST_STALE",
      ],
      [{ outcome: "turn_not_unknown", turnStatus: null }, 404, "NOT_FOUND"],
      [{ outcome: "unsupported" }, 422, "UNSUPPORTED_CAPABILITY"],
      [{ outcome: "pin_required" }, 422, "UNSUPPORTED_CAPABILITY"],
      [{ outcome: "checkpoint_not_covering" }, 409, "CHECKPOINT_UNAVAILABLE"],
      [
        { outcome: "not_in_recovery", admissionState: "active" },
        409,
        "REQUEST_STALE",
      ],
      [{ outcome: "unknown_turn_left", turnId: "2" }, 409, "RECOVERY_REQUIRED"],
      [{ outcome: "workspace_reclaiming" }, 503, "BACKEND_UNAVAILABLE"],
      [
        { outcome: "not_restore_failed", admissionState: "recovery_required" },
        409,
        "REQUEST_STALE",
      ],
    ];
    for (const [result, status, code] of cases) {
      const response = await decide(abandon, {
        decideRecoveryAtomic: async () => result,
      });
      expect(response.status, code).toBe(status);
      expect(await errorCode(response)).toBe(code);
    }
  });

  // Who may decide: the policy answers each action with `denials`; the
  // transaction counts what got through and `asked` the recorded asks.
  async function decideAs(
    denials: Partial<Record<string, "role" | "not_found">>,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    let reached = 0;
    const asked: string[] = [];
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: {
        authorize: async ({ action }, options) => {
          if (options?.record !== false) asked.push(action);
          const reason = denials[action];
          return {
            outcome: reason === undefined ? "allow" : "deny",
            reason_code: reason ?? "ok",
            effective_scopes: [],
            policy_version: "test",
            decision_id: crypto.randomUUID(),
          };
        },
      },
      catalog,
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      controls: {
        terminateAtomic: async () => {
          throw new Error("not reached");
        },
        pauseAtomic: async () => {
          throw new Error("not reached");
        },
        closeAtomic: async () => {
          throw new Error("not reached");
        },
        decideRecoveryAtomic: async () => {
          reached += 1;
          return {
            outcome: "accepted",
            response: {
              receipt_id: crypto.randomUUID(),
              receipt_status: "succeeded",
            },
          };
        },
        resumeAtomic: async () => {
          throw new Error("not reached");
        },
        renameAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: async () => null,
      },
    });
    const scoped = createApiApp({
      registerRoutes: (router) => registerSessionRoutes(router, service),
    });
    const response = await scoped.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      code: response.status === 202 ? null : await errorCode(response),
      reached,
      asked,
    };
  }
  const writerOnly = { "session.recover": "role" } as const;
  const startFresh = {
    decision: "start_fresh",
    expected_revision: 3,
    reason: "reviewed",
  };
  const operatorOnly = [
    {
      decision: "confirm_completed",
      expected_revision: 3,
      target_turn_id: "1",
      evidence_ref: "log",
      reason: "reviewed",
    },
    { decision: "close", expected_revision: 3, reason: "reviewed" },
    { decision: "retry_restore", expected_revision: 3, reason: "reviewed" },
  ];

  test("a principal without sessions:recover is 403 FORBIDDEN, not 404, for confirm_completed, close and retry_restore", async () => {
    for (const body of operatorOnly) {
      const decided = await decideAs(writerOnly, body);
      expect(decided, body.decision).toMatchObject({
        status: 403,
        code: "FORBIDDEN",
        reached: 0,
        asked: ["session.recover"],
      });
    }
  });

  test("abandon and start_fresh are also the call of whoever may write to the session", async () => {
    for (const body of [abandon, startFresh]) {
      const decided = await decideAs(writerOnly, body);
      // The recover probe is not recorded: one decision row, the one that
      // allowed it.
      expect(decided, body.decision).toMatchObject({
        status: 202,
        reached: 1,
        asked: ["session.submit"],
      });
    }
  });

  test("an operator's abandon is judged as one, not as a write", async () => {
    const decided = await decideAs({ "session.submit": "role" }, abandon);
    expect(decided).toMatchObject({
      status: 202,
      reached: 1,
      asked: ["session.recover"],
    });
  });

  test("abandon and start_fresh refuse one who may neither write nor recover", async () => {
    for (const body of [abandon, startFresh]) {
      const decided = await decideAs(
        { "session.recover": "role", "session.submit": "role" },
        body,
      );
      expect(decided, body.decision).toMatchObject({
        status: 403,
        code: "FORBIDDEN",
        reached: 0,
      });
    }
  });

  test("a private channel's session hidden from a non-member is 404 for abandon and start_fresh", async () => {
    for (const body of [abandon, startFresh]) {
      const decided = await decideAs(
        { "session.recover": "not_found", "session.submit": "not_found" },
        body,
      );
      expect(decided, body.decision).toMatchObject({
        status: 404,
        code: "NOT_FOUND",
        reached: 0,
      });
    }
  });
});

describe("POST /v1/sessions/{id}/resume validation", () => {
  const path = `/v1/sessions/${sessionId}/resume`;
  const resume = (body: unknown, overrides: Partial<SessionControl> = {}) =>
    app(overrides).request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify(body),
    });

  test("an oversized body is 413", async () => {
    expect(
      (await resume({ expected_revision: 1, pad: "x".repeat(65 * 1024) }))
        .status,
    ).toBe(413);
  });

  test("answers 202 with the receipt", async () => {
    const receiptId = crypto.randomUUID();
    const response = await resume(
      { expected_revision: 7 },
      {
        resumeAtomic: async (input) => {
          expect(input).toMatchObject({
            principal: { ownerId: "owner-a" },
            sessionId,
            idempotencyKey: "key-1",
            expectedRevision: 7,
          });
          return {
            outcome: "accepted",
            response: { receipt_id: receiptId, receipt_status: "succeeded" },
          };
        },
      },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      receipt_id: receiptId,
      receipt_status: "succeeded",
    });
    expect((await resume({})).status).toBe(400);
    expect(
      (await resume({ expected_revision: 1, reason: "extra" })).status,
    ).toBe(400);
  });

  test("says a caller limit held back the parked turn", async () => {
    const refused = {
      reason_code: "caller_limited" as const,
      dimension: "tool" as const,
    };
    const response = await resume(
      { expected_revision: 7 },
      {
        resumeAtomic: async () => ({
          outcome: "accepted",
          response: {
            receipt_id: crypto.randomUUID(),
            receipt_status: "accepted",
            refused,
          },
        }),
      },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ refused });
  });

  test("maps every refusal to its status and code", async () => {
    const cases: Array<
      [
        Awaited<ReturnType<SessionControl["resumeAtomic"]>>,
        number,
        ApiErrorCode,
      ]
    > = [
      [
        { outcome: "recovery_required", unconfirmedTurnId: "1" },
        409,
        "RECOVERY_REQUIRED",
      ],
      [
        { outcome: "recovery_required", unconfirmedTurnId: null },
        409,
        "RECOVERY_REQUIRED",
      ],
      [{ outcome: "checkpoint_unavailable" }, 409, "CHECKPOINT_UNAVAILABLE"],
      [
        { outcome: "rejected", admissionState: "closed" },
        409,
        "SESSION_CLOSED",
      ],
      [{ outcome: "rejected", admissionState: "active" }, 409, "REQUEST_STALE"],
      [{ outcome: "pause_committing" }, 409, "PAUSE_COMMITTING"],
      [
        { outcome: "rejected", admissionState: "resuming" },
        409,
        "SESSION_RESUMING",
      ],
      [{ outcome: "unsupported" }, 422, "UNSUPPORTED_CAPABILITY"],
      [{ outcome: "pin_required" }, 422, "UNSUPPORTED_CAPABILITY"],
      [{ outcome: "workspace_reclaiming" }, 503, "BACKEND_UNAVAILABLE"],
      [{ outcome: "not_found" }, 404, "NOT_FOUND"],
      [
        { outcome: "revision_conflict", currentRevision: 2 },
        409,
        "REVISION_CONFLICT",
      ],
    ];
    for (const [result, status, code] of cases) {
      const response = await resume(
        { expected_revision: 1 },
        { resumeAtomic: async () => result },
      );
      expect(response.status, code).toBe(status);
      expect(await errorCode(response)).toBe(code);
    }
  });

  test("a workspace being reclaimed is worth retrying; the other refusals are not", async () => {
    const refused = async (
      result: Awaited<ReturnType<SessionControl["resumeAtomic"]>>,
    ) => {
      const response = await resume(
        { expected_revision: 1 },
        { resumeAtomic: async () => result },
      );
      return apiErrorResponseSchema.parse(await response.json()).error;
    };

    expect(await refused({ outcome: "workspace_reclaiming" })).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(await refused({ outcome: "checkpoint_unavailable" })).toMatchObject({
      code: "CHECKPOINT_UNAVAILABLE",
      retryable: false,
    });
  });
});

describe("session titles (94S-804)", () => {
  const path = `/v1/sessions/${sessionId}`;
  const record: SessionDetailRecord = {
    id: sessionId,
    title: "Renamed",
    title_deleted_at: null,
    agent: null,
    preview: false,
    agent_hidden: false,
    created_by: null,
    channel: null,
    slack_permalink: null,
    slack_channel: null,
    revision: 2,
    admission_state: "active",
    status: "idle",
    repository_id: "sample-app",
    repository: { id: "sample-app", full_name: "sample-app", branch: "main" },
    current_turn_id: null,
    queued_turn_count: 0,
    turn_time_ms: 0,
    last_turn_cut_off: false,
    last_event_at: null,
    created_at: "2026-10-23T00:00:00.000Z",
    updated_at: "2026-10-23T00:00:00.000Z",
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: null,
    durability: {
      last_transcript_persisted_at: null,
      checkpoint_committed_at: null,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    spec: null,
    model: "claude-sonnet-5",
    spent_usd: 0,
    provider_tokens: 0,
    repo_url: "https://example.invalid/app.git",
    branch: "main",
    repository_mode: "repository",
    github_policy_source: "release",
    holds_execution: false,
    budget_account_refused: null,
    session_limit_refused: null,
  };
  const accepted = {
    session_id: sessionId,
    turn_id: "1",
    receipt_id: crypto.randomUUID(),
    receipt_status: "accepted",
    status: "queued",
  } as const;

  test("shows routine provenance only to readers of the routine", async () => {
    const routine = {
      id: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      name: "Weekly report",
      scheduleText: "Weekly on Wed at 14:00 (Asia/Seoul)",
      schedule: {
        kind: "weekly" as const,
        days: [3],
        time: "14:00" as RoutineLocalTime,
      },
      timeZone: "Asia/Seoul",
      deleted: false,
    };
    const schedule = {
      schedule: routine.schedule,
      time_zone: routine.timeZone,
    };
    const readable = {
      id: routine.id,
      name: routine.name,
      schedule_text: "Weekly on Wed at 14:00 (Asia/Seoul)",
    };
    const withheld = { withheld: true };
    const anotherSessionId = crypto.randomUUID();
    for (const [canRead, expected] of [
      [true, readable],
      [false, withheld],
    ] as const) {
      const api = app(
        {
          listSessions: async () => ({
            items: [
              { ...record, startingRoutine: routine },
              { ...record, id: anotherSessionId, startingRoutine: null },
              { ...record, id: crypto.randomUUID() },
            ],
            next_cursor: null,
          }),
          getSession: async () => ({ ...record, startingRoutine: routine }),
        },
        undefined,
        {
          authorize: async ({ action }) => ({
            outcome: action === "agent.read" && !canRead ? "deny" : "allow",
            reason_code: action === "agent.read" && !canRead ? "role" : "ok",
            effective_scopes: [],
            policy_version: "test",
            decision_id: crypto.randomUUID(),
          }),
        },
      );
      const headers = { Authorization: bearerFor("owner-a") };
      const list = await api.request("/v1/sessions", { headers });
      expect(list.status).toBe(200);
      const page = (await list.json()) as {
        items: Array<{ routine_source: unknown; routine_schedule?: unknown }>;
      };
      expect(page.items.map((item) => item.routine_schedule)).toEqual([
        canRead ? schedule : undefined,
        undefined,
        undefined,
      ]);
      expect(page.items.map((item) => item.routine_source)).toEqual([
        expected,
        withheld,
        null,
      ]);
      const detail = await api.request(path, { headers });
      expect(detail.status).toBe(200);
      expect(await detail.json()).toHaveProperty("routine_source", expected);
    }
  });

  async function createdTitle(body: unknown) {
    let title: string | null | undefined;
    const response = await app({
      acceptInputAtomic: async (input) => {
        title = input.title;
        return { outcome: "accepted", response: accepted };
      },
    }).request("/v1/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(201);
    return title;
  }

  test("create keeps a given title, whitespace collapsed", async () => {
    expect(await createdTitle({ ...valid, title: "  My\n  session " })).toBe(
      "My session",
    );
  });

  test("create without a title derives it from the message", async () => {
    expect(
      await createdTitle({ ...valid, message: "Fix the\n\nflaky test" }),
    ).toBe("Fix the flaky test");
  });

  test("create refuses a message of whitespace alone, and keeps a padded one as sent", async () => {
    const blank = await post({ ...valid, message: " \n\t " });
    expect(blank.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(await blank.json());
    expect(
      requestBodyInvalidDetailsSchema
        .parse(error.details)
        .issues.map((issue) => issue.path),
    ).toEqual(["message"]);
    let message: string | undefined;
    const padded = await app({
      acceptInputAtomic: async (input) => {
        message = input.message;
        return { outcome: "accepted", response: accepted };
      },
    }).request("/v1/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify({ ...valid, message: "  Fix it\n" }),
    });
    expect(padded.status).toBe(201);
    expect(message).toBe("  Fix it\n");
  });

  test("create refuses an empty or overlong title", async () => {
    expect((await post({ ...valid, title: "  " })).status).toBe(400);
    expect((await post({ ...valid, title: "x".repeat(81) })).status).toBe(400);
  });

  function patch(
    body: unknown,
    overrides: Partial<SessionUnitOfWork & SessionReader & SessionControl>,
    authorization: AuthorizationPolicy = allowing,
  ) {
    return app(overrides, undefined, authorization).request(path, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("owner-a"),
      },
      body: JSON.stringify(body),
    });
  }

  test("rename stores the collapsed title and answers the detail", async () => {
    let stored: string | undefined;
    const response = await patch(
      { title: " Renamed\n" },
      {
        renameAtomic: async (input) => {
          stored = input.title;
          return { outcome: "renamed", changed: true };
        },
        getSession: async () => record,
      },
    );
    expect(response.status).toBe(200);
    expect(stored).toBe("Renamed");
    expect(await response.json()).toMatchObject({
      id: sessionId,
      title: "Renamed",
    });
  });

  test("rename refuses a bad body with 400 and an oversized one with 413", async () => {
    const untouched = {
      renameAtomic: async () => {
        throw new Error("not reached");
      },
    };
    for (const body of [
      {},
      { title: "" },
      { title: null },
      { title: "a", x: 1 },
    ]) {
      const response = await patch(body, untouched);
      expect(response.status).toBe(400);
    }
    const large = await patch({ title: "x".repeat(65 * 1024) }, untouched);
    expect(large.status).toBe(413);
  });

  test("rename of an unknown session is 404", async () => {
    const response = await patch(
      { title: "T" },
      { renameAtomic: async () => ({ outcome: "not_found" }) },
    );
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("NOT_FOUND");
  });

  test("rename refused by the policy is 403 and never reaches the store", async () => {
    const response = await patch(
      { title: "T" },
      {
        renameAtomic: async () => {
          throw new Error("not reached");
        },
      },
      {
        authorize: async ({ action }) => ({
          outcome: action === "session.rename" ? "deny" : "allow",
          reason_code: action === "session.rename" ? "role" : "ok",
          effective_scopes: ["sessions:write"],
          policy_version: "test",
          decision_id: crypto.randomUUID(),
        }),
      },
    );
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("FORBIDDEN");
  });

  test("rename needs the read it answers with: without it the store is never reached", async () => {
    const response = await patch(
      { title: "T" },
      {
        renameAtomic: async () => {
          throw new Error("not reached");
        },
      },
      {
        authorize: async ({ action }) => ({
          outcome: action === "session.read" ? "deny" : "allow",
          reason_code: action === "session.read" ? "role" : "ok",
          effective_scopes: ["sessions:write"],
          policy_version: "test",
          decision_id: crypto.randomUUID(),
        }),
      },
    );
    expect(response.status).toBe(403);
  });

  test("rename by a member offboarded since the check is 403", async () => {
    const response = await patch(
      { title: "T" },
      { renameAtomic: async () => ({ outcome: "actor_inactive" }) },
    );
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("FORBIDDEN");
  });

  test("rename maps a storage connection failure to 503", async () => {
    const response = await patch(
      { title: "T" },
      {
        renameAtomic: async () => {
          throw Object.assign(new Error("connection terminated"), {
            code: "57P01",
          });
        },
      },
    );
    expect(response.status).toBe(503);
  });
});
