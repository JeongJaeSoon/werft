import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  deleteEnvVariableResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type EnvVariableService,
  SessionServiceError,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { refuseDeletedAgents } from "../agents/agents.ts";
import { registerEnvVariableRoutes } from "./env-variables.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/env-variables.test.ts",
);

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const DELETED = randomUUID();

const { cookieFor, identity, keyStore, key: KEY } = fakeWebSessions(WORKSPACE);

const routesOf = (agent: string) =>
  [
    ["GET", "/v1/workspace/variables"],
    ["PUT", "/v1/workspace/variables/REGION"],
    ["DELETE", "/v1/workspace/variables/REGION"],
    ["PUT", "/v1/workspace/variables/REGION/grants"],
    ["GET", `/v1/agents/${agent}/variables`],
    ["PUT", `/v1/agents/${agent}/variables/REGION`],
    ["DELETE", `/v1/agents/${agent}/variables/REGION`],
  ] as const;
const ROUTES = routesOf(AGENT);
// The two deletes are not retired: they still clear a value.
const RETIRED_ROUTES = ROUTES.filter(([method]) => method !== "DELETE");
const DELETE_ROUTES = ROUTES.filter(([method]) => method === "DELETE");

const unreached = (): never => {
  throw new Error("a retired route reached the service");
};

function appWith(service: Partial<EnvVariableService> = {}) {
  const app = createApiApp({
    identity,
    keyStore,
    registerRoutes: (router) => {
      // As the server registers it, ahead of every route under an agent.
      refuseDeletedAgents(router, async (_workspace, id) => id === DELETED);
      registerEnvVariableRoutes(router, {
        deleteWorkspace: unreached,
        deleteAgent: unreached,
        ...service,
      });
    },
  });
  return async (
    method: string,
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

const RETIRED = {
  code: "ENDPOINT_RETIRED",
  details: { reason_code: "user_variables_retired" },
};
const error = (json: unknown) => apiErrorResponseSchema.parse(json).error;

describe("the retired user variable API", () => {
  test("each of the five retired routes answers 410 to a console session, whoever asks", async () => {
    const call = appWith();
    for (const [method, path] of RETIRED_ROUTES) {
      for (const role of ["admin", "member"] as const) {
        const answer = await call(method, path, { cookie: cookieFor(role) });
        expect([method, path, answer.status]).toEqual([method, path, 410]);
        expect(error(answer.json)).toMatchObject(RETIRED);
      }
    }
  });

  test("a write is 410 whatever its body, the body it once took included", async () => {
    const call = appWith();
    const bodies = [
      { kind: "plain", value: "ap-northeast-1" },
      { grant_all: true, agents: [] },
      { nothing: "it ever took" },
    ];
    for (const [method, path] of RETIRED_ROUTES) {
      if (method === "GET") continue;
      for (const body of bodies) {
        const answer = await call(method, path, {
          cookie: cookieFor("admin"),
          body,
        });
        expect([method, path, answer.status]).toEqual([method, path, 410]);
        expect(error(answer.json)).toMatchObject(RETIRED);
      }
    }
  });

  test("an API key is turned away by the /v1 middleware: these are a person's routes", async () => {
    const call = appWith();
    for (const [method, path] of RETIRED_ROUTES) {
      const answer = await call(method, path, { key: true });
      expect([method, path, answer.status]).toEqual([method, path, 403]);
      expect(error(answer.json)).toMatchObject({
        code: "FORBIDDEN",
        details: { reason_code: "web_session_required" },
      });
    }
  });

  test("the shared checks still come first: no login is 401, a body past the request limit 413", async () => {
    const call = appWith();
    for (const [method, path] of ROUTES) {
      expect([method, path, (await call(method, path)).status]).toEqual([
        method,
        path,
        401,
      ]);
      if (method !== "PUT") continue;
      const huge = await call(method, path, {
        cookie: cookieFor("admin"),
        body: { pad: "a".repeat(REQUEST_BODY_MAX_BYTES) },
      });
      expect([method, path, huge.status]).toEqual([method, path, 413]);
    }
  });

  test("a deleted agent's three routes are 404, as every route under it", async () => {
    const call = appWith();
    for (const [method, path] of routesOf(DELETED).slice(4)) {
      const answer = await call(method, path, { cookie: cookieFor("admin") });
      expect([method, path, answer.status]).toEqual([method, path, 404]);
    }
  });
});

const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};

describe("the two deletes still clear a value", () => {
  test("each hands the name, the agent and the If-Match it was sent to the service, and answers its counts", async () => {
    const asked: unknown[] = [];
    const app = createApiApp({
      identity,
      keyStore,
      registerRoutes: (router) =>
        registerEnvVariableRoutes(router, {
          deleteWorkspace: async (_caller, name, ifMatch) => {
            asked.push(["workspace", name, ifMatch]);
            return { affected_agents: 3, open_sessions: 1 };
          },
          deleteAgent: async (_caller, agentId, name, ifMatch) => {
            asked.push(["agent", agentId, name, ifMatch]);
            return { affected_agents: 1, open_sessions: 0 };
          },
        }),
    });
    const send = async (path: string) => {
      const response = await app.request(path, {
        method: "DELETE",
        headers: {
          Cookie: cookieFor("admin"),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "If-Match": "7",
        },
      });
      return [
        response.status,
        deleteEnvVariableResponseSchema.parse(await response.json()),
      ];
    };
    expect(await send("/v1/workspace/variables/REGION")).toEqual([
      200,
      { affected_agents: 3, open_sessions: 1 },
    ]);
    expect(await send(`/v1/agents/${AGENT}/variables/REGION`)).toEqual([
      200,
      { affected_agents: 1, open_sessions: 0 },
    ]);
    expect(asked).toEqual([
      ["workspace", "REGION", "7"],
      ["agent", AGENT, "REGION", "7"],
    ]);
  });

  test("the service's refusals keep their codes and statuses", async () => {
    for (const [method, path] of DELETE_ROUTES) {
      for (const [code, status] of [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["VERSION_MISMATCH", 412],
        ["PRECONDITION_REQUIRED", 428],
      ] as const) {
        const call = appWith({
          deleteWorkspace: async () => fail(code),
          deleteAgent: async () => fail(code),
        });
        const answer = await call(method, path, {
          cookie: cookieFor("admin"),
        });
        expect([method, path, answer.status]).toEqual([method, path, status]);
        expect(error(answer.json).code).toBe(code);
      }
    }
  });
});
