import { describe, expect, test } from "bun:test";
import {
  type ConversationTurnId,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
} from "@werft-ai/contracts";
import {
  cancelFollowUpResponseSchema,
  type FollowUpItem,
  listFollowUpsResponseSchema,
} from "@werft-ai/contracts/follow-ups-api";
import {
  type ConversationFollowUpService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerConversationFollowUpRoutes } from "./conversation-follow-ups.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/conversation-follow-ups.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const FOLLOW_UP = crypto.randomUUID();
const { cookieFor, identity } = fakeWebSessions(WORKSPACE);
const path = `/v1/agents/${AGENT}/follow-ups`;

const ITEM: FollowUpItem = {
  id: FOLLOW_UP,
  state: "pending",
  end_reason: null,
  due_at: "2026-12-16T00:00:00.000Z",
  created_at: "2026-12-15T00:00:00.000Z",
  ended_at: null,
  held_at: null,
  asked_by: { kind: "slack_user" },
  ended_by_user_id: null,
  armed_turn_id: crypto.randomUUID() as ConversationTurnId,
  woken_turn_id: null,
  slack_thread: null,
  note: null,
  withheld: true,
};

type List = ConversationFollowUpService["list"];
type Cancel = ConversationFollowUpService["cancel"];

const unusedList: List = async () => {
  throw new Error("not listed here");
};
const unusedCancel: Cancel = async () => {
  throw new Error("not cancelled here");
};

function app(list: List, cancel: Cancel = unusedCancel) {
  return createApiApp({
    identity,
    registerRoutes: (router) =>
      registerConversationFollowUpRoutes(router, { list, cancel }),
  });
}

const signedIn = (csrf = true) => ({
  Cookie: cookieFor("admin"),
  ...(csrf ? { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE } : {}),
});

describe("GET /v1/agents/{id}/follow-ups", () => {
  test("answers the service's page for the agent and query given", async () => {
    const asked: Parameters<List>[] = [];
    const page = { items: [ITEM], next_cursor: "eyJ4IjoxfQ", pending_count: 4 };
    const response = await app(async (...args) => {
      asked.push(args);
      return page;
    }).request(`${path}?limit=2&cursor=abc&state=pending`, {
      headers: signedIn(),
    });
    expect(response.status).toBe(200);
    expect(listFollowUpsResponseSchema.parse(await response.json())).toEqual(
      page,
    );
    expect(asked.map(([, agentId, query]) => [agentId, query])).toEqual([
      [AGENT, { limit: 2, cursor: "abc", state: "pending" }],
    ]);
  });

  test("defaults to 50 a page and every state", async () => {
    const asked: Parameters<List>[2][] = [];
    await app(async (_caller, _agent, query) => {
      asked.push(query);
      return { items: [], next_cursor: null, pending_count: 0 };
    }).request(path, { headers: signedIn() });
    expect(asked).toEqual([{ limit: 50 }]);
  });

  test("refuses a bad query or agent id before the service", async () => {
    let called = false;
    const list: List = async () => {
      called = true;
      return { items: [], next_cursor: null, pending_count: 0 };
    };
    for (const [url, status] of [
      [`${path}?state=woken`, 400],
      [`${path}?limit=101`, 400],
      ["/v1/agents/not-a-uuid/follow-ups", 404],
    ] as const) {
      const response = await app(list).request(url, { headers: signedIn() });
      expect(response.status).toBe(status);
    }
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: cursor, permission, missing agent, store down", async () => {
    const cursor = await app(async () => {
      throw new InvalidCursorError();
    }).request(`${path}?cursor=forged`, { headers: signedIn() });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app(async () => {
        throw new SessionServiceError(code, "refused");
      }).request(path, { headers: signedIn() });
      expect(response.status).toBe(status);
    }
  });
});

describe("POST /v1/agents/{id}/follow-ups/{follow_up_id}/cancel", () => {
  const url = `${path}/${FOLLOW_UP}/cancel`;
  const cancelledItem: FollowUpItem = {
    ...ITEM,
    state: "cancelled",
    end_reason: "cancelled_by_person",
    ended_at: "2026-12-15T01:00:00.000Z",
    withheld: false,
  };

  test("answers the service's cancel for the agent and follow-up given", async () => {
    const asked: [string, string][] = [];
    const result = {
      follow_up: cancelledItem,
      receipt_id: crypto.randomUUID(),
    };
    const response = await app(unusedList, async (_caller, agentId, id) => {
      asked.push([agentId, id]);
      return result;
    }).request(url, { method: "POST", headers: signedIn() });
    expect(response.status).toBe(200);
    expect(cancelFollowUpResponseSchema.parse(await response.json())).toEqual(
      result,
    );
    expect(asked).toEqual([[AGENT, FOLLOW_UP]]);
  });

  test("a cookie write without the CSRF header is refused before the service", async () => {
    let called = false;
    const response = await app(unusedList, async () => {
      called = true;
      return { follow_up: cancelledItem, receipt_id: null };
    }).request(url, { method: "POST", headers: signedIn(false) });
    expect(response.status).toBe(403);
    expect(called).toBe(false);
  });

  test("refuses a follow-up id that is no UUID before the service, and keeps its refusals", async () => {
    let called = false;
    const bad = await app(unusedList, async () => {
      called = true;
      return { follow_up: cancelledItem, receipt_id: null };
    }).request(`${path}/not-a-uuid/cancel`, {
      method: "POST",
      headers: signedIn(),
    });
    expect(bad.status).toBe(404);
    expect(called).toBe(false);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app(unusedList, async () => {
        throw new SessionServiceError(code, "refused");
      }).request(url, { method: "POST", headers: signedIn() });
      expect(response.status).toBe(status);
    }
  });
});
