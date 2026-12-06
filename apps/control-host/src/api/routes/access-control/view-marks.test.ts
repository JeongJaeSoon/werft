import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  REQUEST_BODY_MAX_BYTES,
  viewMarkResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import type { IdentityStore, ResolvedWebSession } from "@werft-ai/platform";
import { generateApiKey, hashApiKey } from "../../keys.ts";
import { PasswordChecks } from "../../password-checks.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerAuthRoutes } from "./auth.ts";

// The routes over a store that answers what each test says. What the
// database does with a mark is in packages/db view-marks.test.ts.

const createApiApp = recordRouteErrors(
  "routes/access-control/view-marks.test.ts",
);
const API_KEY = generateApiKey();
const BROWSER = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
const COOKIE = `${WEB_SESSION_COOKIE_NAME}=${randomUUID()}`;
const HOME = "/v1/auth/me/view-marks/home";
const STORED = new Date("2026-10-12T08:30:00.000Z");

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
    readViewMark: async (...args: unknown[]) => {
      calls.push(["read", ...args]);
      return null;
    },
    markViewSeen: async (...args: unknown[]) => {
      calls.push(["mark", ...args]);
      return STORED;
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
  const send = (
    headers: Record<string, string>,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    app.request(
      path,
      body === undefined
        ? { method, headers }
        : {
            method,
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
  const mine = (method: string, path: string, body?: unknown) =>
    send({ ...BROWSER, Cookie: COOKIE }, method, path, body);
  const withKey = (method: string, path: string, body?: unknown) =>
    send({ Authorization: `Bearer ${API_KEY}` }, method, path, body);
  const owner = { workspaceId: session.workspaceId, userId: session.userId };
  return { calls, owner, mine, withKey };
}

describe("a person's view marks", () => {
  test("a view never marked reads null, from the caller's own workspace and user", async () => {
    const h = harness();
    const read = await h.mine("GET", HOME);
    expect(read.status).toBe(200);
    expect(read.headers.get("Cache-Control")).toBe("no-store");
    expect(viewMarkResponseSchema.parse(await read.json())).toEqual({
      view: "home",
      seen_at: null,
    });
    expect(h.calls).toEqual([["read", h.owner, "home"]]);
  });

  test("marking answers the mark as the store kept it, not as sent", async () => {
    const h = harness();
    const sent = "2026-10-12T09:00:00.000Z";
    const marked = await h.mine("PUT", HOME, { seen_at: sent });
    expect(marked.status).toBe(200);
    expect(viewMarkResponseSchema.parse(await marked.json())).toEqual({
      view: "home",
      seen_at: STORED.toISOString(),
    });
    expect(h.calls).toEqual([["mark", h.owner, "home", new Date(sent)]]);
  });

  test("an API key is refused, read or write, and the store is not asked", async () => {
    const h = harness();
    const read = await h.withKey("GET", HOME);
    const marked = await h.withKey("PUT", HOME, {
      seen_at: STORED.toISOString(),
    });
    expect([read.status, marked.status]).toEqual([403, 403]);
    expect(h.calls).toEqual([]);
  });

  test("a view the contracts do not name is not found", async () => {
    const h = harness();
    const read = await h.mine("GET", "/v1/auth/me/view-marks/settings");
    const marked = await h.mine("PUT", "/v1/auth/me/view-marks/settings", {
      seen_at: STORED.toISOString(),
    });
    expect([read.status, marked.status]).toEqual([404, 404]);
    expect(h.calls).toEqual([]);
  });

  test("a body without a timestamp is a validation error", async () => {
    const h = harness();
    for (const body of [{}, { seen_at: "yesterday" }, { seen_at: null }]) {
      const marked = await h.mine("PUT", HOME, body);
      expect(marked.status).toBe(400);
    }
    expect(h.calls).toEqual([]);
  });

  test("a seen_at in year 0000 is a validation error, not a storage failure", async () => {
    const h = harness();
    const marked = await h.mine("PUT", HOME, {
      seen_at: "0000-01-01T00:00:00Z",
    });
    expect(marked.status).toBe(400);
    expect(h.calls).toEqual([]);
  });

  test("an oversized body is 413", async () => {
    const h = harness();
    const marked = await h.mine("PUT", HOME, {
      seen_at: "x".repeat(REQUEST_BODY_MAX_BYTES),
    });
    expect(marked.status).toBe(413);
    expect(h.calls).toEqual([]);
  });

  test("a storage outage answers 503", async () => {
    const h = harness({
      readViewMark: async () => {
        throw outage();
      },
      markViewSeen: async () => {
        throw outage();
      },
    });
    const read = await h.mine("GET", HOME);
    const marked = await h.mine("PUT", HOME, {
      seen_at: STORED.toISOString(),
    });
    expect([read.status, marked.status]).toEqual([503, 503]);
  });
});
