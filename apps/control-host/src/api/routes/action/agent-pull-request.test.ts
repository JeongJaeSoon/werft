import { describe, expect, test } from "bun:test";
import {
  type AgentDetail,
  agentPullRequestResponseSchema,
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  DEFAULT_AGENT_PULL_REQUEST_SETTINGS,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  createAgentPullRequestService,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerAgentPullRequestRoutes } from "./agent-pull-request.ts";

const createApiApp = recordRouteErrors(
  "routes/action/agent-pull-request.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const MISSING = "019a0000-0000-7000-8000-0000000000c9";

const { cookieFor, identity, keyStore, key: KEY } = fakeWebSessions(WORKSPACE);

function appWith() {
  const app = createApiApp({
    authMode: "api-key",
    identity,
    keyStore,
    registerRoutes: (router) =>
      registerAgentPullRequestRoutes(
        router,
        createAgentPullRequestService({
          authorization: createAuthorizationPolicy({}),
          agents: {
            async get(_workspaceId, agentId) {
              return agentId === AGENT
                ? ({ active_release: null } as unknown as AgentDetail)
                : null;
            },
          },
        }),
      ),
  });
  return async (
    method: "GET" | "PUT",
    path: string,
    request: { cookie?: string; key?: boolean; body?: unknown } = {},
  ) => {
    const response = await app.request(path, {
      method,
      headers: {
        ...(request.cookie ? { Cookie: request.cookie } : {}),
        ...(request.key ? { Authorization: `Bearer ${KEY.plaintext}` } : {}),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        ...(request.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...(request.body === undefined
        ? {}
        : { body: JSON.stringify(request.body) }),
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null };
  };
}

const error = (json: unknown) => apiErrorResponseSchema.parse(json).error;
const path = (id = AGENT) => `/v1/agents/${id}/github/pull-request`;

describe("the retired agent pull request settings API", () => {
  test("the read answers the defaults at revision 0", async () => {
    const call = appWith();
    const read = await call("GET", path(), { cookie: cookieFor("admin") });
    expect(read.status).toBe(200);
    expect(agentPullRequestResponseSchema.parse(read.json)).toEqual({
      pull_request: DEFAULT_AGENT_PULL_REQUEST_SETTINGS,
      pull_request_revision: 0,
    });
  });

  test("the read keeps its refusals: outside the agent 404, an API key 403, no login 401, unknown 404", async () => {
    const call = appWith();
    expect(
      (await call("GET", path(), { cookie: cookieFor("member") })).status,
    ).toBe(404);
    expect((await call("GET", path(), { key: true })).status).toBe(403);
    expect((await call("GET", path())).status).toBe(401);
    expect(
      (await call("GET", path(MISSING), { cookie: cookieFor("admin") })).status,
    ).toBe(404);
  });

  test("a console session's write is 410 whatever the agent or the body", async () => {
    const call = appWith();
    for (const [cookie, target, body] of [
      [cookieFor("admin"), path(), { revision: 0 }],
      [cookieFor("member"), path(MISSING), undefined],
    ] as const) {
      const put = await call("PUT", target, { cookie, body });
      expect(put.status).toBe(410);
      expect(error(put.json)).toMatchObject({
        code: "ENDPOINT_RETIRED",
        details: { reason_code: "pull_request_settings_retired" },
      });
    }
  });

  test("an API key's write is 403, no login 401, a body past the request limit 413", async () => {
    const call = appWith();
    const refused = await call("PUT", path(), { key: true });
    expect(refused.status).toBe(403);
    expect(error(refused.json).details).toEqual({
      reason_code: "web_session_required",
    });
    expect((await call("PUT", path())).status).toBe(401);
    const huge = await call("PUT", path(), {
      cookie: cookieFor("admin"),
      body: { pad: "a".repeat(REQUEST_BODY_MAX_BYTES) },
    });
    expect(huge.status).toBe(413);
  });
});
