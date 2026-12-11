import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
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

function appWith() {
  const app = createApiApp({
    authMode: "api-key",
    identity,
    keyStore,
    registerRoutes: (router) => {
      // As the server registers it, ahead of every route under an agent.
      refuseDeletedAgents(router, async (_workspace, id) => id === DELETED);
      registerEnvVariableRoutes(router);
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
  test("each of the seven routes answers 410 to a console session, whoever asks", async () => {
    const call = appWith();
    for (const [method, path] of ROUTES) {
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
    for (const [method, path] of ROUTES) {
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

  test("an API key is told the same", async () => {
    const call = appWith();
    for (const [method, path] of ROUTES) {
      const answer = await call(method, path, { key: true });
      expect([method, path, answer.status]).toEqual([method, path, 410]);
      expect(error(answer.json)).toMatchObject(RETIRED);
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
