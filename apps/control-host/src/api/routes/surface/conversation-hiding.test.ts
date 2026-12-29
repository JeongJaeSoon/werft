import { describe, expect, test } from "bun:test";
import {
  type HideConversationRequest,
  hiddenConversationSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type ConversationHidingService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerConversationHidingRoutes } from "./conversation-hiding.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/conversation-hiding.test.ts",
);

const ID = crypto.randomUUID();
const headers = {
  Authorization: bearerFor(crypto.randomUUID()),
  "Content-Type": "application/json",
};

type Method = keyof ConversationHidingService;

const app = (hiding: Partial<ConversationHidingService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerConversationHidingRoutes(
        router,
        hiding as ConversationHidingService,
      ),
  });

const HIDE = { conversation: ID, reason: "sensitive" };
const ASK = { conversation_id: ID, reason: null };
const ADMIN = "/v1/workspace/hidden-conversations";
const PREVIEW = "/v1/workspace/conversation-hiding-preview";
const REQUESTS = "/v1/workspace/conversation-hide-requests";

const REFUSALS = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  REQUEST_STALE: 409,
  BACKEND_UNAVAILABLE: 503,
} as const;
type Refusal = keyof typeof REFUSALS;

const ALWAYS: readonly Refusal[] = ["FORBIDDEN", "BACKEND_UNAVAILABLE"];
const FOUND: readonly Refusal[] = [...ALWAYS, "NOT_FOUND"];
const CHANGED: readonly Refusal[] = [...FOUND, "REQUEST_STALE"];

test.each([
  ["preview", "GET", `${PREVIEW}?conversation=${ID}`, null, FOUND],
  ["hide", "POST", ADMIN, HIDE, CHANGED],
  ["list", "GET", ADMIN, null, ALWAYS],
  ["get", "GET", `${ADMIN}/${ID}`, null, FOUND],
  ["restore", "POST", `${ADMIN}/${ID}/restore`, null, CHANGED],
  ["cancelDeletion", "DELETE", `${ADMIN}/${ID}/deletion`, null, CHANGED],
  ["requests", "GET", REQUESTS, null, ALWAYS],
  ["refuse", "POST", `${REQUESTS}/${ID}/refuse`, null, FOUND],
  [
    "told",
    "GET",
    `/v1/conversation-hiding?conversation_id=${ID}`,
    null,
    ALWAYS,
  ],
  ["request", "POST", "/v1/conversation-hide-requests", ASK, FOUND],
  ["withdraw", "DELETE", `/v1/conversation-hide-requests/${ID}`, null, FOUND],
] as const)(
  "%s keeps the service's refusals",
  async (name, method, path, body, refusals) => {
    for (const code of refusals) {
      const refuse = async (): Promise<never> => {
        throw new SessionServiceError(code, "refused");
      };
      const response = await app({ [name as Method]: refuse }).request(path, {
        method,
        headers,
        ...(body && { body: JSON.stringify(body) }),
      });
      expect(response.status).toBe(REFUSALS[code]);
    }
  },
);

test("a query or body that is not the declared one is 400, and one too large 413", async () => {
  const server = app({});
  for (const path of [ADMIN, "/v1/conversation-hide-requests"]) {
    const response = await server.request(path, {
      method: "POST",
      headers,
      body: " ".repeat(REQUEST_BODY_MAX_BYTES + 1),
    });
    expect([path, response.status]).toEqual([path, 413]);
  }
  for (const [method, path, body] of [
    ["GET", PREVIEW, null],
    ["GET", `${ADMIN}?limit=0`, null],
    ["GET", "/v1/conversation-hiding?conversation_id=x", null],
    ["POST", ADMIN, { conversation: ID }],
    // Why one was asked to be hidden is the request's own reason.
    ["POST", ADMIN, { hide_request_id: ID, reason: "other" }],
    ["POST", "/v1/conversation-hide-requests", { reason: null }],
  ] as const) {
    const response = await server.request(path, {
      method,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    });
    expect([path, response.status]).toEqual([path, 400]);
  }
});

describe("POST /v1/workspace/hidden-conversations", () => {
  test("hides what was named, leaving no copy out unless told, and answers the line it made", async () => {
    const asked: HideConversationRequest[] = [];
    const line = hiddenConversationSchema.parse({
      id: ID,
      state: "hidden",
      reason: "sensitive",
      hidden_at: "2026-12-25T00:00:00.000Z",
      hidden_by_user_id: null,
      delete_reason: null,
      delete_after: null,
      deleted_at: null,
      deletion_released_at: null,
      name_id: ID,
      restorable: false,
      conversation: null,
    });
    const response = await app({
      hide: async (_caller, request) => {
        asked.push(request);
        return line;
      },
    }).request(ADMIN, { method: "POST", headers, body: JSON.stringify(HIDE) });
    expect([response.status, await response.json()]).toEqual([201, line]);
    expect(asked).toEqual([
      { ...HIDE, keep_session_ids: [] } as HideConversationRequest,
    ]);
  });
});
