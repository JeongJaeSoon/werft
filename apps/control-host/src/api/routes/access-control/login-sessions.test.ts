import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  listLoginSessionsResponseSchema,
  revokeOtherLoginSessionsResponseSchema,
  WEB_SESSION_COOKIE_NAME,
  type WebSessionId,
} from "@werft-ai/contracts";
import type {
  IdentityStore,
  LoginSession,
  ResolvedWebSession,
} from "@werft-ai/platform";
import { generateApiKey, hashApiKey } from "../../keys.ts";
import { PasswordChecks } from "../../password-checks.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerAuthRoutes } from "./auth.ts";

// The routes over a store that answers what each test says. What the
// database does with them is in api/login-sessions.integration.test.ts.

const createApiApp = recordRouteErrors(
  "routes/access-control/login-sessions.test.ts",
);
const API_KEY = generateApiKey();
const BROWSER = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
const COOKIE = `${WEB_SESSION_COOKIE_NAME}=${randomUUID()}`;
const MINE = "/v1/auth/me/login-sessions";

const outage = () =>
  Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });

function harness(store: Partial<IdentityStore> = {}) {
  const session: ResolvedWebSession = {
    sessionId: randomUUID(),
    userId: randomUUID(),
    email: "ada@example.com",
    displayName: "Ada",
    locale: null,
    workspaceId: randomUUID(),
    role: "member",
    expiresAt: new Date(Date.now() + 60_000),
  };
  const calls: unknown[][] = [];
  const identity = {
    resolveWebSession: async () => session,
    renewWebSession: async () => null,
    listLoginSessions: async (...args: unknown[]) => {
      calls.push(["list", ...args]);
      return [];
    },
    revokeLoginSession: async (...args: unknown[]) => {
      calls.push(["revoke", ...args]);
      return true;
    },
    revokeOtherLoginSessions: async (...args: unknown[]) => {
      calls.push(["others", ...args]);
      return 0;
    },
    ...store,
  } as unknown as IdentityStore;
  const app = createApiApp({
    authMode: "api-key",
    identity,
    keyStore: {
      find: async (hash) =>
        Buffer.from(hash).equals(Buffer.from(hashApiKey(API_KEY)))
          ? {
              id: "key-id",
              ownerId: "key-owner",
              workspaceId: null,
              kind: "operator" as const,
              createdByUserId: null,
              creatorRole: null,
              scopes: ["sessions:read" as const, "sessions:write" as const],
            }
          : null,
    },
    registerRoutes: (router) =>
      registerAuthRoutes(router, {
        identity,
        passwords: new PasswordChecks(),
      }),
  });
  const mine = (method: string, path: string) =>
    app.request(path, { method, headers: { ...BROWSER, Cookie: COOKIE } });
  const withKey = (method: string, path: string) =>
    app.request(path, {
      method,
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
  const anonymous = (method: string, path: string) =>
    app.request(path, { method, headers: BROWSER });
  return { session, calls, mine, withKey, anonymous };
}

const sessionOf = (id: string, at: string): LoginSession => ({
  id: id as WebSessionId,
  userAgent: "Mozilla/5.0",
  loginMethod: { kind: "oidc", providerDisplayName: "Example IdP" },
  createdAt: new Date(at),
  lastSeenAt: null,
  expiresAt: new Date(at),
});

describe("a person's own sign-ins", () => {
  test("the list is the caller's, marks the session that asked and holds nothing else", async () => {
    const other = randomUUID();
    let h = harness();
    h = harness({
      listLoginSessions: async (userId) => {
        h.calls.push(["list", userId]);
        return [
          sessionOf(h.session.sessionId, "2026-10-11T09:00:00.000Z"),
          sessionOf(other, "2026-10-10T09:00:00.000Z"),
        ];
      },
    });
    const listed = await h.mine("GET", MINE);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("Cache-Control")).toBe("no-store");
    const body = listLoginSessionsResponseSchema.parse(await listed.json());
    expect(h.calls).toEqual([["list", h.session.userId]]);
    expect(
      body.sessions.map(({ id, current }) => [String(id), current]),
    ).toEqual([
      [h.session.sessionId, true],
      [other, false],
    ]);
    expect(body.sessions[0]).toEqual({
      id: h.session.sessionId as WebSessionId,
      current: true,
      user_agent: "Mozilla/5.0",
      login_method: { kind: "oidc", provider_display_name: "Example IdP" },
      created_at: "2026-10-11T09:00:00.000Z",
      last_seen_at: null,
      expires_at: "2026-10-11T09:00:00.000Z",
    });
  });

  test("ending one asks for the caller's own and clears the cookie only for the session that asked", async () => {
    const h = harness();
    const other = randomUUID();
    const ended = await h.mine("DELETE", `${MINE}/${other}`);
    expect(ended.status).toBe(204);
    expect(ended.headers.getSetCookie()).toEqual([]);
    const self = await h.mine("DELETE", `${MINE}/${h.session.sessionId}`);
    expect(self.status).toBe(204);
    expect(self.headers.getSetCookie().join()).toContain(
      `${WEB_SESSION_COOKIE_NAME}=;`,
    );
    expect(h.calls).toEqual([
      ["revoke", h.session.userId, other],
      ["revoke", h.session.userId, h.session.sessionId],
    ]);
  });

  test("a session the caller has no live one of answers 404, and so does an id that is none", async () => {
    const h = harness({ revokeLoginSession: async () => false });
    for (const id of [randomUUID(), "not-an-id"]) {
      const refused = await h.mine("DELETE", `${MINE}/${id}`);
      expect(refused.status).toBe(404);
      expect((await refused.json()).error.code).toBe("NOT_FOUND");
    }
  });

  test("ending the others keeps the session that asked", async () => {
    let h = harness();
    h = harness({
      revokeOtherLoginSessions: async (userId, keep) => {
        h.calls.push(["others", userId, keep]);
        return 3;
      },
    });
    const ended = await h.mine("POST", `${MINE}/revoke-others`);
    expect(ended.status).toBe(200);
    expect(
      revokeOtherLoginSessionsResponseSchema.parse(await ended.json()),
    ).toEqual({ sessions_revoked: 3 });
    expect(h.calls).toEqual([
      ["others", h.session.userId, h.session.sessionId],
    ]);
  });

  test("an API key is refused, nobody signed in is 401, and an unreachable store is 503", async () => {
    const h = harness();
    const routes = [
      ["GET", MINE],
      ["DELETE", `${MINE}/${randomUUID()}`],
      ["POST", `${MINE}/revoke-others`],
    ] as const;
    for (const [method, path] of routes) {
      expect((await h.withKey(method, path)).status).toBe(403);
      expect((await h.anonymous(method, path)).status).toBe(401);
    }
    expect(h.calls).toEqual([]);
    const down = harness({
      listLoginSessions: async () => {
        throw outage();
      },
      revokeLoginSession: async () => {
        throw outage();
      },
      revokeOtherLoginSessions: async () => {
        throw outage();
      },
    });
    for (const [method, path] of routes) {
      expect((await down.mine(method, path)).status).toBe(503);
    }
  });
});
