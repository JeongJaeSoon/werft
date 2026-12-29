import { describe, expect, test } from "bun:test";
import {
  type AuthorizationRequest,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SESSION_SCOPE_VALUES,
} from "@werft-ai/contracts";
import type { ApiKeyRecord } from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  authenticatedIdentity,
  createAuthorizationPolicy,
  type IdentityReader,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import {
  type ApiKeyKind,
  KEY_ROUTES,
  keyMayCall,
  keyRouteOf,
} from "./key-routes.ts";
import { generateApiKey, hashApiKey } from "./keys.ts";
import { API_ROUTE_DECLARATIONS, type ApiOperationId } from "./openapi.ts";

type Declaration = {
  method: string;
  path: string;
  operationId: ApiOperationId;
  auth?: string;
  scope?: string;
};

const DECLARATIONS: readonly Declaration[] = API_ROUTE_DECLARATIONS;
const KINDS: readonly ApiKeyKind[] = ["personal", "agent", "operator"];

// Declared routes the /v1 middleware sees: probes outside /v1 and the public
// routes never reach it.
const GUARDED = DECLARATIONS.filter(
  (declaration) =>
    declaration.path.startsWith("/v1") && declaration.auth !== "public",
);

// The key kinds each route is open to, written out here and not read from the
// table under test: a row changed in key-routes.ts differs from this list.
// An operator key is in no row: it is refused everywhere.
const ALL: readonly ApiKeyKind[] = ["personal", "agent"];
const EXPECTED = {
  getApiRoot: ALL,
  getAuthMe: ALL,
  createSession: ALL,
  listSessions: ["personal"],
  getSession: ALL,
  getSessionUsage: ALL,
  listSessionOutputs: ALL,
  downloadSessionOutput: ALL,
  downloadSessionFile: ALL,
  appendSessionMessage: ALL,
  listSessionTurns: ALL,
  carrySession: ["personal"],
  previewSessionCarry: ["personal"],
  listCarriedTurns: ALL,
  getSessionTurn: ALL,
  continueSessionTurn: ALL,
  streamSessionEvents: ALL,
  listPendingRequests: ALL,
  listSessionPushes: ALL,
  listPullRequests: ALL,
  openPullRequest: ALL,
  updatePullRequest: ALL,
  commentPullRequest: ALL,
  interruptSession: ALL,
  pauseSession: ALL,
  closeSession: ALL,
  terminateSession: ALL,
  restartSession: ALL,
  resumeSession: ALL,
  decideSessionRecovery: ALL,
  listUsableAgents: ALL,
  getReceipt: ALL,
} as const satisfies Partial<Record<ApiOperationId, readonly ApiKeyKind[]>>;

const EXPECTED_KINDS: Partial<Record<ApiOperationId, readonly ApiKeyKind[]>> =
  EXPECTED;

const WORKSPACE = crypto.randomUUID();
const OWNER_OF_OPERATOR_KEY = crypto.randomUUID();

function filled(path: string): string {
  return path.replace(/\{\w+\}/g, "x");
}

function keyRecord(
  kind: ApiKeyKind,
  scopes: ApiKeyRecord["scopes"] = [...SESSION_SCOPE_VALUES],
): ApiKeyRecord {
  return {
    id: crypto.randomUUID(),
    ownerId: kind === "operator" ? OWNER_OF_OPERATOR_KEY : WORKSPACE,
    workspaceId: kind === "operator" ? null : WORKSPACE,
    scopes,
    kind,
    createdByUserId: kind === "personal" ? crypto.randomUUID() : null,
    creatorRole: kind === "personal" ? "owner" : null,
    agentId: kind === "agent" ? crypto.randomUUID() : null,
  };
}

// Every request that gets past the /v1 middleware is recorded; a refused one
// never reaches it. The body stream records that someone pulled from it.
function setup() {
  const web = fakeWebSessions(WORKSPACE);
  const tokens = new Map<ApiKeyKind, string>();
  const records = new Map<string, ApiKeyRecord>();
  for (const kind of KINDS) {
    const token = `csp_${crypto.randomUUID()}`;
    tokens.set(kind, token);
    records.set(
      Buffer.from(hashApiKey(token)).toString("hex"),
      keyRecord(kind),
    );
  }
  // A personal key that holds no scope at all.
  const bareToken = generateApiKey();
  records.set(
    Buffer.from(hashApiKey(bareToken)).toString("hex"),
    keyRecord("personal", []),
  );
  const reached: string[] = [];
  const authorized: AuthorizationRequest[] = [];
  const authorization = {
    async authorize(request: AuthorizationRequest) {
      authorized.push(request);
      return {
        outcome: "deny",
        reason_code: "role",
      };
    },
  } as unknown as AuthorizationPolicy;
  const logs = new MemoryLogSink();
  const app = createApiApp({
    identity: web.identity,
    logger: new StructuredLogger({ sinks: [logs] }),
    authorization,
    keyStore: {
      async find(hash) {
        return records.get(Buffer.from(hash).toString("hex")) ?? null;
      },
    },
    registerRoutes: (router) => {
      router.use("*", async (context, next) => {
        reached.push(`${context.req.method} ${context.req.path}`);
        await next();
      });
    },
  });

  async function call(
    credential: { token: string } | { cookie: string },
    declaration: Declaration,
  ) {
    const method = declaration.method.toUpperCase();
    let bodyRead = false;
    const hasBody = method !== "GET" && method !== "DELETE";
    const body = hasBody
      ? new ReadableStream(
          {
            pull(controller) {
              bodyRead = true;
              controller.enqueue(new TextEncoder().encode("{}"));
              controller.close();
            },
          },
          // No pull until someone reads.
          { highWaterMark: 0 },
        )
      : null;
    const headers: Record<string, string> =
      "token" in credential
        ? { Authorization: `Bearer ${credential.token}` }
        : {
            Cookie: credential.cookie,
            [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          };
    const response = await app.request(filled(declaration.path), {
      method,
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": "k-1",
      },
      ...(body ? { body, duplex: "half" } : {}),
    } as RequestInit);
    return { response, bodyRead: () => bodyRead };
  }

  // The recorder is registered after the root route, so GET /v1 answers
  // without it: its 200 is the proof there.
  async function passes(
    credential: { token: string } | { cookie: string },
    declaration: Declaration,
  ): Promise<boolean> {
    const before = reached.length;
    const { response } = await call(credential, declaration);
    if (response.status === 401) return false;
    return declaration.operationId === "getApiRoot"
      ? response.status === 200
      : reached.length - before === 1;
  }

  return {
    app,
    web,
    logs,
    tokens,
    bareToken,
    reached,
    authorized,
    call,
    passes,
  };
}

const world = setup();

describe("a key against every declared route", () => {
  for (const kind of KINDS) {
    describe(`${kind} key`, () => {
      for (const declaration of GUARDED) {
        const label = `${declaration.method.toUpperCase()} ${declaration.path}`;
        const open = EXPECTED_KINDS[declaration.operationId]?.includes(kind);

        if (open) {
          test(`${label} gets past the middleware`, async () => {
            const token = world.tokens.get(kind) as string;
            expect(await world.passes({ token }, declaration)).toBe(true);
          });
        } else {
          test(`${label} is refused before the body or any service`, async () => {
            const before = world.reached.length;
            const authorizedBefore = world.authorized.length;
            const token = world.tokens.get(kind) as string;
            const { response, bodyRead } = await world.call(
              { token },
              declaration,
            );
            expect(response.status).toBe(403);
            const error = (await response.json()) as {
              error: { code: string; details: { reason_code: string } };
            };
            expect(error.error.code).toBe("FORBIDDEN");
            expect(error.error.details.reason_code).toBe(
              "web_session_required",
            );
            expect(world.reached.length).toBe(before);
            expect(bodyRead()).toBe(false);
            // The refusal is kept as a role action no key can hold.
            expect(world.authorized.length - authorizedBefore).toBe(1);
            const request = world.authorized.at(-1);
            expect(request?.action).toBe("workspace.manage");
            expect(request?.resource.kind).toBe("workspace");
          });
        }
      }
    });
  }
});

test("a request refused for what its sender is or sent is an info line, not a warning", async () => {
  const { app, bareToken, logs, tokens, web } = setup();
  const send = (method: string, path: string, headers: HeadersInit) =>
    app.request(path, { method, headers });
  const bearer = (token: string | undefined) => ({
    Authorization: `Bearer ${token}`,
  });
  const refusals = [
    [401, await send("GET", "/v1/sessions", {})],
    [403, await send("GET", "/v1/teams", bearer(tokens.get("personal")))],
    [403, await send("GET", "/v1/sessions", bearer(bareToken))],
    // A cookie without the header only the console's own pages send.
    [403, await send("POST", "/v1/teams", { Cookie: web.cookieFor("owner") })],
  ] as const;
  for (const [status, response] of refusals) {
    expect(response.status).toBe(status);
  }
  expect(
    logs.records
      .filter(({ message }) => /failed|refused/.test(message))
      .map(({ level, message }) => [level, message]),
  ).toEqual([
    ["info", "API authentication failed"],
    ["info", "API request refused: route not open to API keys"],
    ["info", "API request refused for a missing scope"],
    ["info", "API request refused by CSRF check"],
  ]);
  expect(logs.records.map(({ level }) => level)).not.toContain("warn");
});

describe("a signed-in person on the routes keys no longer reach", () => {
  const PERSON_ONLY = [
    "GET /v1/agents",
    "GET /v1/connections",
    "GET /v1/sessions/{id}/share",
    "GET /v1/agents/counts",
    "GET /v1/agents/{id}",
    "GET /v1/agents/{id}/additional-teams",
    "GET /v1/agents/{id}/manager-candidates",
    "GET /v1/agents/{id}/managers",
    "GET /v1/agents/{id}/routines",
    "GET /v1/routines/{id}",
    "GET /v1/repository-docker-notices",
    "GET /v1/workspace/mcp-servers",
    "GET /v1/workspace/skills",
    "GET /v1/workspace/image-packages",
    "POST /v1/agents/{id}/routines",
    "POST /v1/agents/{id}/routines/preview",
    "POST /v1/routines/{id}/pause",
    "POST /v1/routines/{id}/resume",
    "POST /v1/routines/{id}/run",
    "PUT /v1/routines/{id}",
    "PUT /v1/routines/{id}/channels",
    "PUT /v1/routines/{id}/instructions",
    "POST /v1/workspace/sessions/{id}/recovery-decisions",
    "GET /v1/sessions/counts",
    "PATCH /v1/sessions/{id}",
    "GET /v1/sessions/{id}/checkpoints",
    "GET /v1/sessions/{id}/turns/{turn_id}/tool-calls",
    "GET /v1/sessions/{id}/handoffs",
    "GET /v1/console/stream",
    "GET /v1/pending-requests",
    "POST /v1/sessions/{id}/github/workflow-dispatches",
    "GET /v1/sessions/{id}/github/workflow-runs/{run_id}",
    "POST /v1/sessions/{id}/github/workflow-runs/{run_id}/rerun",
    "GET /v1/sessions/{id}/github/attribution",
    "GET /v1/sessions/{id}/github/refusals",
    "GET /v1/sessions/{id}/outcomes",
    "GET /v1/sessions/{id}/achievements",
    "GET /v1/sessions/{id}/answer-checks",
    "POST /v1/sessions/{id}/github/pull-requests/{number}/reviews",
    "GET /v1/teams",
    "GET /v1/teams/{team_id}",
    "GET /v1/achievement-categories",
    "GET /v1/achievement-types",
    "GET /v1/achievement-rules",
    "GET /v1/workspaces/{id}/achievement-judge",
    "GET /v1/usage/summary",
    "GET /v1/usage/outcomes",
    "GET /v1/usage/achievements",
    "GET /v1/usage/series",
    "GET /v1/usage/breakdown",
    "GET /v1/usage/sessions",
    "GET /v1/usage/tools",
    "GET /v1/usage/tools/{name}/calls",
  ];
  for (const label of PERSON_ONLY) {
    test(`${label} passes the middleware with an owner's cookie`, async () => {
      const declaration = GUARDED.find(
        (candidate) =>
          `${candidate.method.toUpperCase()} ${candidate.path}` === label,
      );
      expect(declaration).toBeDefined();
      expect(
        await world.passes(
          { cookie: world.web.cookieFor("owner") },
          declaration as Declaration,
        ),
      ).toBe(true);
      expect(
        keyMayCall(
          "personal",
          declaration?.method ?? "",
          declaration?.path ?? "",
        ),
      ).toBe(false);
    });
  }

  test("no declared route is refused to a cookie by the key table", async () => {
    for (const declaration of GUARDED) {
      const label = `${declaration.method} ${declaration.path}`;
      expect(
        await world.passes(
          { cookie: world.web.cookieFor("owner") },
          declaration,
        ),
        label,
      ).toBe(true);
    }
  });
});

describe("keyRouteOf", () => {
  test("every guarded declaration is found again by its own path", () => {
    for (const declaration of GUARDED) {
      expect(
        keyRouteOf(declaration.method, filled(declaration.path)),
        `${declaration.method} ${declaration.path}`,
      ).toBe(declaration.operationId);
    }
  });

  test("a literal segment beats a parameter", () => {
    expect(keyRouteOf("GET", "/v1/sessions/counts")).toBe("countSessions");
    expect(keyRouteOf("GET", "/v1/sessions/abc")).toBe("getSession");
    expect(keyRouteOf("GET", "/v1/sessions/counts/")).toBe("countSessions");
  });

  test("HEAD is a GET, an undeclared path is nobody's", () => {
    expect(keyRouteOf("HEAD", "/v1/sessions")).toBe("listSessions");
    expect(keyRouteOf("GET", "/v1/caller-probe")).toBeNull();
    expect(keyRouteOf("DELETE", "/v1/sessions")).toBeNull();
    expect(keyMayCall("operator", "GET", "/v1/caller-probe")).toBe(true);
  });

  test("the public routes are not in the table", () => {
    expect(keyRouteOf("POST", "/v1/auth/login")).toBeNull();
    expect(keyMayCall("personal", "POST", "/v1/auth/login")).toBe(true);
  });

  test("a path parameter is one segment, never several", () => {
    // `{id}` must not swallow `a/turns`: this path is a turn of session `a`
    // named "usage", not the usage of a session called `a/turns`.
    expect(keyRouteOf("GET", "/v1/sessions/a/turns/usage")).toBe(
      "getSessionTurn",
    );
    expect(keyRouteOf("GET", "/v1/sessions/a/b")).toBeNull();
    expect(keyRouteOf("GET", "/v1/agents/a/b/c/d")).toBeNull();
    expect(keyRouteOf("GET", "/v1/sessions/a/turns/b/c/d")).toBeNull();
    // An undeclared path stays the router's, so no key kind is refused it.
    expect(keyMayCall("personal", "GET", "/v1/agents/a/b/c/d")).toBe(true);
  });
});

describe("the key table is read before the scope check", () => {
  test("a key without the scope is refused for the route, not for the scope", async () => {
    const declaration = GUARDED.find(
      (candidate) => candidate.operationId === "answerPendingRequest",
    ) as Declaration;
    const authorizedBefore = world.authorized.length;
    const { response } = await world.call(
      { token: world.bareToken },
      declaration,
    );
    expect(response.status).toBe(403);
    const error = (await response.json()) as {
      error: { message: string; details?: { reason_code?: string } };
    };
    expect(error.error.details?.reason_code).toBe("web_session_required");
    expect(error.error.message).not.toContain("does not hold");
    expect(world.authorized.length - authorizedBefore).toBe(1);
    expect(world.authorized.at(-1)?.action).toBe("workspace.manage");
  });

  test("a route open to the key still asks the key for its scope", async () => {
    const declaration = GUARDED.find(
      (candidate) => candidate.operationId === "listSessions",
    ) as Declaration;
    const { response } = await world.call(
      { token: world.bareToken },
      declaration,
    );
    expect(response.status).toBe(403);
    const error = (await response.json()) as {
      error: { message: string; details?: { reason_code?: string } };
    };
    expect(error.error.message).toContain("does not hold");
    expect(error.error.details?.reason_code).not.toBe("web_session_required");
  });
});

// The tool-call list and the checkpoint list have no route test of their own
// that names a key, so each is held here by its own path, apart from the loop
// over the declarations.
describe("a turn's tool calls and a session's checkpoints take no key", () => {
  const ROUTES = [
    {
      method: "get",
      path: "/v1/sessions/{id}/turns/{turn_id}/tool-calls",
      operationId: "listSessionTurnToolCalls",
    },
    {
      method: "get",
      path: "/v1/sessions/{id}/checkpoints",
      operationId: "listSessionCheckpoints",
    },
  ] as const satisfies readonly Declaration[];
  for (const route of ROUTES) {
    for (const kind of KINDS) {
      test(`${route.operationId}: a ${kind} key is 403 web_session_required before the body or any service`, async () => {
        const before = world.reached.length;
        const token = world.tokens.get(kind) as string;
        const { response, bodyRead } = await world.call({ token }, route);
        expect(response.status).toBe(403);
        const error = (await response.json()) as {
          error: { code: string; details: { reason_code: string } };
        };
        expect(error.error.code).toBe("FORBIDDEN");
        expect(error.error.details.reason_code).toBe("web_session_required");
        expect(world.reached.length).toBe(before);
        expect(bodyRead()).toBe(false);
      });
    }
    test(`${route.operationId}: a signed-in owner's cookie passes the middleware`, async () => {
      expect(
        await world.passes({ cookie: world.web.cookieFor("owner") }, route),
      ).toBe(true);
    });
  }
});

// What the identity store says of a key's row: the person behind a personal
// key, the agent of an agent key.
function identityOf(kind: ApiKeyKind, record: ApiKeyRecord): IdentityReader {
  return {
    async reread(subject) {
      const { principal } = subject;
      if (principal.kind !== "api_key") {
        return authenticatedIdentity.reread(subject);
      }
      if (kind === "personal") {
        return {
          status: "ok",
          principal,
          keyCreator: { userId: record.createdByUserId ?? "", role: "owner" },
        };
      }
      if (kind === "agent") {
        return { status: "ok", principal, keyAgentId: record.agentId ?? "" };
      }
      return { status: "ok", principal };
    },
  };
}

// The approval-card judgment that tells a key the session's own key from any
// other (`self_approval`) is behind this refusal: an HTTP answer from a
// personal or agent key ends at the middleware, and the real policy hears only
// of the role action, never of approving. The judgment itself stays, because
// listing a session's pending requests still evaluates it for a key.
describe("a key's answer never reaches the self-approval judgment", () => {
  for (const kind of ["personal", "agent"] as const) {
    test(`a ${kind} key's answer is refused at the middleware, while the policy still judges the key that made the session self_approval`, async () => {
      const record = keyRecord(kind);
      const asked: AuthorizationRequest[] = [];
      const policy = createAuthorizationPolicy({
        identity: identityOf(kind, record),
        agents: {
          agentOf: async () => record.agentId ?? null,
          relationTo: async () => null,
          usageOf: async () => ({
            allowed: true,
            basis: "public",
            teamId: null,
          }),
        },
        sessions: {
          visibleTo: async () => true,
          originOf: async () => ({
            creatorUserId: null,
            creatorApiKeyId: record.id,
          }),
          requestPlace: async () => null,
          cleanedUp: async () => null,
          hiddenByAdmin: async () => false,
        },
      });
      const app = createApiApp({
        logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
        keyStore: { find: async () => record },
        authorization: {
          authorize(request, options) {
            asked.push(request);
            return policy.authorize(request, options);
          },
        },
      });
      const declaration = GUARDED.find(
        (candidate) => candidate.operationId === "answerPendingRequest",
      ) as Declaration;
      const response = await app.request(filled(declaration.path), {
        method: declaration.method.toUpperCase(),
        headers: {
          Authorization: `Bearer csp_${crypto.randomUUID()}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      expect(response.status).toBe(403);
      const error = (await response.json()) as {
        error: { details?: { reason_code?: string } };
      };
      expect(error.error.details?.reason_code).toBe("web_session_required");
      expect(asked.map((request) => request.action)).toEqual([
        "workspace.manage",
      ]);

      // The same caller, asked about approving the session its own key made.
      const decided = await policy.authorize({
        subject: asked[0]?.subject as AuthorizationRequest["subject"],
        action: "session.approve",
        resource: {
          kind: "session",
          id: crypto.randomUUID(),
          owner_scope: record.ownerId,
          pending_request_id: "toolu_card",
        },
        request_id: "r",
      });
      expect(decided.reason_code).toBe("self_approval");
    });
  }
});

describe("the key table and the declarations", () => {
  const byId = new Map(
    DECLARATIONS.map((declaration) => [declaration.operationId, declaration]),
  );

  test("G1: every row names a declared route that takes a key", () => {
    for (const operationId of Object.keys(KEY_ROUTES)) {
      const declaration = byId.get(operationId as ApiOperationId);
      expect(declaration, operationId).toBeDefined();
      expect(declaration?.auth, operationId).toBeUndefined();
      expect(declaration?.scope, operationId).toBeDefined();
    }
  });

  test("G2: every route the documents say takes a key is in the table", () => {
    const missing = DECLARATIONS.filter(
      (declaration) =>
        declaration.auth === undefined &&
        declaration.scope !== undefined &&
        !(declaration.operationId in KEY_ROUTES),
    ).map((declaration) => declaration.operationId);
    expect(missing).toEqual([]);
  });

  test("the table gives each route the key kinds written out in this file", () => {
    const sorted = (rows: Partial<Record<string, readonly string[]>>) =>
      Object.fromEntries(
        Object.entries(rows).map(([operationId, kinds]) => [
          operationId,
          [...(kinds ?? [])].sort(),
        ]),
      );
    expect(sorted(KEY_ROUTES)).toEqual(sorted(EXPECTED));
  });

  test("every row names at least one key kind", () => {
    for (const [operationId, kinds] of Object.entries(KEY_ROUTES)) {
      expect(kinds.length, operationId).toBeGreaterThan(0);
    }
  });
});

describe("the refusal on record, over the real policy", () => {
  for (const kind of KINDS) {
    test(`a ${kind} key's refusal is kept as a role deny of workspace.manage`, async () => {
      const record = keyRecord(kind);
      const rows: { action: string; outcome: string; reason: string }[] = [];
      const app = createApiApp({
        logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
        keyStore: { find: async () => record },
        authorization: createAuthorizationPolicy({
          identity: identityOf(kind, record),
          decisions: {
            async record({ request, decision }) {
              rows.push({
                action: request.action,
                outcome: decision.outcome,
                reason: decision.reason_code,
              });
            },
          },
        }),
      });
      const response = await app.request("/v1/agents/x", {
        headers: { Authorization: `Bearer csp_${crypto.randomUUID()}` },
      });
      expect(response.status).toBe(403);
      expect(rows).toEqual([
        { action: "workspace.manage", outcome: "deny", reason: "role" },
      ]);
    });
  }
});
