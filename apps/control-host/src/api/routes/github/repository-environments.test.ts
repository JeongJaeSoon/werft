import { expect, test } from "bun:test";
import {
  type ApiErrorCode,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  type EnvironmentScreen,
  type IdentityStore,
  SessionServiceError,
} from "@werft-ai/platform";
import { generateWebSessionToken } from "../../auth.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerRepositoryEnvironmentRoutes } from "./repository-environments.ts";

const createApiApp = recordRouteErrors(
  "routes/github/repository-environments.test.ts",
);
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const SESSION = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";

test("each call carries the list it is made from, and only a signed-in person's", async () => {
  const calls: unknown[][] = [];
  let refused: ApiErrorCode | null = null;
  const answers =
    (answer: unknown) =>
    async (_caller: unknown, ...rest: unknown[]) => {
      if (refused !== null) throw new SessionServiceError(refused, "Refused");
      calls.push(rest);
      return answer;
    };
  const app = createApiApp({
    identity: {
      resolveWebSession: async () => ({
        sessionId: crypto.randomUUID(),
        userId: crypto.randomUUID(),
        email: "owner@example.com",
        displayName: "owner",
        locale: null,
        workspaceId: "019a0000-0000-7000-8000-0000000000a1",
        role: "owner",
        expiresAt: new Date(Date.now() + 60_000),
      }),
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    keyStore: { find: async () => null },
    registerRoutes: (router) =>
      registerRepositoryEnvironmentRoutes(router, {
        list: answers({ items: [] }),
        get: answers(null),
        log: answers({ log: "$ install\n" }),
        again: answers(undefined),
        ask: answers({ started: true, session_id: SESSION }),
      } as unknown as EnvironmentScreen),
  });
  const call = async (
    method: string,
    path: string,
    { body, signedIn = true }: { body?: unknown; signedIn?: boolean } = {},
  ) => {
    const response = await app.request(`/v1/repository-environments${path}`, {
      method,
      headers: {
        ...(signedIn
          ? {
              Cookie: `${WEB_SESSION_COOKIE_NAME}=${generateWebSessionToken()}`,
            }
          : {}),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Type": "application/json",
        "Idempotency-Key": "k",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return [response.status, await response.text()];
  };
  const from = `?agent_id=${AGENT}`;
  const asked = { agent_id: AGENT, locale: "ja" };

  expect(await call("GET", "")).toEqual([200, '{"items":[]}']);
  expect((await call("GET", `/web/log${from}`))[0]).toBe(200);
  expect(await call("POST", `/web/preparations${from}`)).toEqual([204, ""]);
  expect((await call("POST", `/web/sessions${from}`, { body: asked }))[0]).toBe(
    200,
  );
  expect(calls).toEqual([
    [undefined],
    ["web", AGENT],
    ["web", AGENT],
    ["k", "web", asked, AGENT],
  ]);

  expect((await call("GET", "", { signedIn: false }))[0]).toBe(401);
  const routes = [
    ["GET", "", undefined],
    ["GET", "/web", undefined],
    ["GET", "/web/log", undefined],
    ["POST", "/web/preparations", undefined],
    ["POST", "/web/sessions", asked],
  ] as const;
  for (const [method, path, body] of routes) {
    refused = null;
    const wrong = await call(method, `${path}?agent_id=x`, { body });
    expect(wrong[0]).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
    ] as const) {
      refused = code;
      expect((await call(method, path, { body }))[0]).toBe(status);
    }
  }
  // What starting a session refuses is told as it is.
  for (const [code, status] of [
    ["AGENT_NOT_RUNNABLE", 409],
    ["STORAGE_LIMIT_EXCEEDED", 413],
    ["UNSUPPORTED_CAPABILITY", 422],
  ] as const) {
    refused = code;
    const answer = await call("POST", "/web/sessions", { body: asked });
    expect(answer[0]).toBe(status);
  }
  expect(calls).toHaveLength(4);
});
