import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ListConversationRepliesResponse,
  type OverviewResponse,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  type IdentityStore,
  InvalidCursorError,
  type OverviewService,
  type ResolvedWebSession,
} from "@werft-ai/platform";
import { generateApiKey, hashApiKey } from "../../keys.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerOverviewRoutes } from "./overview.ts";

// The routes over a service that answers what each test says. What the
// database counts is in packages/db sessions/overview-reads.test.ts.

const createApiApp = recordRouteErrors("routes/sessions/overview.test.ts");
const API_KEY = generateApiKey();
const COOKIE = `${WEB_SESSION_COOKIE_NAME}=${randomUUID()}`;
const SINCE = "2026-10-12T00:00:00.000Z";
const OVERVIEW: OverviewResponse = {
  day: {
    finished: 2,
    finished_without_asking: 1,
    failed: 0,
    replies: 3,
    running: 0,
    queued: 0,
  },
  agents: [],
  long_waits: { sessions: 0, oldest_at: null, people: [] },
  stopped_routines: [],
};
const REPLIES: ListConversationRepliesResponse = {
  items: [],
  next_cursor: null,
  people: [],
};

function harness(over: Partial<OverviewService> = {}) {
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
  const app = createApiApp({
    identity: {
      resolveWebSession: async () => session,
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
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
              scopes: ["sessions:read" as const],
            }
          : null,
    },
    registerRoutes: (router) =>
      registerOverviewRoutes(router, {
        read: async (caller, userId, query) => {
          calls.push([caller.ownerId, userId, query]);
          return over.read ? over.read(caller, userId, query) : OVERVIEW;
        },
        replies: async (caller, userId, query) => {
          calls.push([caller.ownerId, userId, query]);
          return over.replies ? over.replies(caller, userId, query) : REPLIES;
        },
      }),
  });
  return {
    calls,
    session,
    mine: (path: string) => app.request(path, { headers: { Cookie: COOKIE } }),
    withKey: (path: string) =>
      app.request(path, { headers: { Authorization: `Bearer ${API_KEY}` } }),
    anonymous: (path: string) => app.request(path),
  };
}

describe.each([
  ["/v1/overview", OVERVIEW, {}],
  ["/v1/conversation-replies", REPLIES, { limit: 50 }],
] as const)("GET %s", (path, answer, defaults) => {
  test("reads the caller's own workspace as its person, and is never cached", async () => {
    const h = harness();
    const response = await h.mine(`${path}?since=${SINCE}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(answer);
    expect(h.calls).toEqual([
      [h.session.workspaceId, h.session.userId, { since: SINCE, ...defaults }],
    ]);
  });

  test("an API key is 403 and no credential 401, and the service is not asked", async () => {
    const h = harness();
    expect((await h.withKey(`${path}?since=${SINCE}`)).status).toBe(403);
    expect((await h.anonymous(`${path}?since=${SINCE}`)).status).toBe(401);
    expect(h.calls).toEqual([]);
  });

  test("a query without a time, or with a word the contract does not name, is 400", async () => {
    const h = harness();
    for (const query of [
      "",
      "since=today",
      "since=0000-01-01T00:00:00Z",
      `since=${SINCE}&cost=1`,
    ]) {
      expect((await h.mine(`${path}?${query}`)).status).toBe(400);
    }
    expect(h.calls).toEqual([]);
  });

  test("a storage outage answers 503", async () => {
    const outage = async () => {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    };
    const h = harness({ read: outage, replies: outage });
    expect((await h.mine(`${path}?since=${SINCE}`)).status).toBe(503);
  });
});

test("a cursor the replies' list did not hand out is 400", async () => {
  const h = harness({
    replies: async () => {
      throw new InvalidCursorError();
    },
  });
  const response = await h.mine(
    `/v1/conversation-replies?since=${SINCE}&cursor=nope`,
  );
  expect(response.status).toBe(400);
});
