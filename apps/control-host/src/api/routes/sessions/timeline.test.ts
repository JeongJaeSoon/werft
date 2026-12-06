import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type TimelineResponse,
  timelineResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  type IdentityStore,
  InvalidCursorError,
  type ResolvedWebSession,
  type TimelineService,
} from "@werft-ai/platform";
import { generateApiKey, hashApiKey } from "../../keys.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerTimelineRoutes } from "./timeline.ts";

// The route over a service that answers what each test says. What the
// database lists is in packages/db sessions/timeline-events.test.ts.

const createApiApp = recordRouteErrors("routes/sessions/timeline.test.ts");
const API_KEY = generateApiKey();
const BROWSER = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
const COOKIE = `${WEB_SESSION_COOKIE_NAME}=${randomUUID()}`;
const SINCE = "2026-10-05T09:00:00.000Z";
const PAGE: TimelineResponse = {
  items: [
    {
      id: "42",
      kind: "turn_ended",
      at: "2026-10-12T08:30:00.000Z",
      agent: { id: randomUUID(), name: "release-helper" },
      session_id: randomUUID(),
      outcome: "succeeded",
      request_kind: null,
    },
  ],
  next_cursor: null,
  as_of: "2026-10-12T09:00:00.000Z",
};

const outage = () =>
  Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });

function harness(read?: TimelineService["read"]) {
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
  } as unknown as IdentityStore;
  const timeline: TimelineService = {
    read: async (caller, userId, query) => {
      calls.push([caller.ownerId, userId, query]);
      return read ? read(caller, userId, query) : PAGE;
    },
  };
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
              scopes: ["sessions:read" as const],
            }
          : null,
    },
    registerRoutes: (router) => registerTimelineRoutes(router, timeline),
  });
  const mine = (path: string) =>
    app.request(path, { headers: { ...BROWSER, Cookie: COOKIE } });
  const withKey = (path: string) =>
    app.request(path, { headers: { Authorization: `Bearer ${API_KEY}` } });
  const anonymous = (path: string) => app.request(path);
  return { calls, session, mine, withKey, anonymous };
}

describe("the timeline route", () => {
  test("reads the caller's own workspace as its person, and is never cached", async () => {
    const h = harness();
    const response = await h.mine(`/v1/timeline?since=${SINCE}&limit=5`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(timelineResponseSchema.parse(await response.json())).toEqual(PAGE);
    expect(h.calls).toEqual([
      [h.session.workspaceId, h.session.userId, { since: SINCE, limit: 5 }],
    ]);
  });

  test("an item answers its ids, agent and time and nothing else", async () => {
    const h = harness();
    const body = (await (
      await h.mine(`/v1/timeline?since=${SINCE}`)
    ).json()) as TimelineResponse;
    expect(Object.keys(body).sort()).toEqual(["as_of", "items", "next_cursor"]);
    expect(Object.keys(body.items[0] ?? {}).sort()).toEqual([
      "agent",
      "at",
      "id",
      "kind",
      "outcome",
      "request_kind",
      "session_id",
    ]);
  });

  test("an API key is refused and the service is not asked", async () => {
    const h = harness();
    const response = await h.withKey(`/v1/timeline?since=${SINCE}`);
    expect(response.status).toBe(403);
    expect(h.calls).toEqual([]);
  });

  test("no credential is 401", async () => {
    const h = harness();
    expect((await h.anonymous(`/v1/timeline?since=${SINCE}`)).status).toBe(401);
    expect(h.calls).toEqual([]);
  });

  test("a query without since, or with a filter the contracts do not name, is 400", async () => {
    const h = harness();
    for (const query of [
      "",
      "since=yesterday",
      `since=${SINCE}&outcome=lost`,
      `since=${SINCE}&limit=101`,
      `since=${SINCE}&body=1`,
    ]) {
      expect((await h.mine(`/v1/timeline?${query}`)).status).toBe(400);
    }
    expect(h.calls).toEqual([]);
  });

  test("a since in year 0000 is 400, not a storage failure", async () => {
    const h = harness();
    const response = await h.mine("/v1/timeline?since=0000-01-01T00:00:00Z");
    expect(response.status).toBe(400);
    expect(h.calls).toEqual([]);
  });

  test("an until in year 0000 is 400, not a storage failure", async () => {
    const h = harness();
    const response = await h.mine(
      `/v1/timeline?since=${SINCE}&until=0000-01-01T00:00:00Z`,
    );
    expect(response.status).toBe(400);
    expect(h.calls).toEqual([]);
  });

  test("a cursor the list did not hand out is 400", async () => {
    const h = harness(async () => {
      throw new InvalidCursorError();
    });
    const response = await h.mine(`/v1/timeline?since=${SINCE}&cursor=nope`);
    expect(response.status).toBe(400);
  });

  test("a storage outage answers 503", async () => {
    const h = harness(async () => {
      throw outage();
    });
    expect((await h.mine(`/v1/timeline?since=${SINCE}`)).status).toBe(503);
  });
});
