import { expect, test } from "bun:test";
import {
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

const HIDE = { conversation: ID };
const DELETE = { conversation: ID, reason: "personal_data" };
const HIDDEN = "/v1/workspace/hidden-conversations";
const PREVIEW = "/v1/workspace/conversation-hiding-preview";
const DELETIONS = "/v1/workspace/conversation-deletions";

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
  ["hide", "POST", HIDDEN, HIDE, CHANGED],
  ["list", "GET", HIDDEN, null, ALWAYS],
  ["get", "GET", `${HIDDEN}/${ID}`, null, FOUND],
  ["restore", "POST", `${HIDDEN}/${ID}/restore`, {}, CHANGED],
  ["delete", "POST", DELETIONS, DELETE, CHANGED],
  ["cancelDeletion", "DELETE", `${HIDDEN}/${ID}/deletion`, null, CHANGED],
  [
    "told",
    "GET",
    `/v1/conversation-hiding?conversation_id=${ID}`,
    null,
    ALWAYS,
  ],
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
  for (const path of [HIDDEN, `${HIDDEN}/${ID}/restore`, DELETIONS]) {
    const response = await server.request(path, {
      method: "POST",
      headers,
      body: " ".repeat(REQUEST_BODY_MAX_BYTES + 1),
    });
    expect([path, response.status]).toEqual([path, 413]);
  }
  for (const [method, path, body] of [
    ["GET", PREVIEW, null],
    ["GET", `${HIDDEN}?limit=0`, null],
    ["GET", "/v1/conversation-hiding?conversation_id=x", null],
    ["POST", HIDDEN, DELETE],
    ["POST", HIDDEN, { ...HIDE, justification: " " }],
    ["POST", `${HIDDEN}/${ID}/restore`, HIDE],
    ["POST", DELETIONS, HIDE],
    ["POST", DELETIONS, { ...DELETE, justification: "Asked for by legal" }],
    ["POST", DELETIONS, { ...HIDE, reason: "" }],
  ] as const) {
    const response = await server.request(path, {
      method,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    });
    expect([path, response.status]).toEqual([path, 400]);
  }
});

test.each([
  ["hide", HIDDEN, HIDE],
  ["delete", DELETIONS, DELETE],
] as const)(
  "%s acts on what was named and answers its line",
  async (name, path, body) => {
    const asked: unknown[] = [];
    const line = hiddenConversationSchema.parse({
      id: ID,
      state: "hidden",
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
      [name]: async (_caller: unknown, request: unknown) => {
        asked.push(request);
        return line;
      },
    }).request(path, { method: "POST", headers, body: JSON.stringify(body) });
    expect([response.status, await response.json()]).toEqual([201, line]);
    expect(asked).toEqual([body]);
  },
);
