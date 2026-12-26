import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  apiErrorResponseSchema,
  type HandoffId,
  type HandoffView,
  listSessionHandoffsResponseSchema,
  type SessionId,
} from "@werft-ai/contracts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSessionHandoffRoutes } from "./session-handoffs.ts";

const createApiApp = recordRouteErrors(
  "routes/handoffs/session-handoffs.test.ts",
);

const SESSION = crypto.randomUUID() as SessionId;
const HIDDEN = crypto.randomUUID();
const headers = { Authorization: bearerFor("owner-a") };

const given: HandoffView = {
  id: crypto.randomUUID() as HandoffId,
  state: "opening",
  end_reason: null,
  readable: true,
  title: "The numbers of the third quarter",
  giver: {
    agent_id: crypto.randomUUID(),
    name: "Planner",
    session_id: SESSION,
    session_title: "Third quarter",
    turn_id: "1",
  },
  receiver: { agent_id: crypto.randomUUID(), name: "Analyst", session: null },
  created_at: "2026-12-12T00:00:00.000Z",
  ended_at: null,
  message_count: 1,
  messages: [
    {
      id: crypto.randomUUID(),
      kind: "request",
      text: "Add up the third quarter's sales.",
      created_at: "2026-12-12T00:00:00.000Z",
    },
  ],
};

const read: string[] = [];
const app = createApiApp({
  registerRoutes: (router) =>
    registerSessionHandoffRoutes(router, {
      authorization: {
        authorize: async (request) =>
          (request.resource.id === HIDDEN
            ? { outcome: "deny", reason_code: "not_found" }
            : {
                outcome: "allow",
                reason_code: "ok",
              }) as unknown as AuthorizationDecision,
      },
      handoffs: {
        ofSession: async (sessionId) => {
          read.push(sessionId);
          return { received: null, given: [given] };
        },
      },
    }),
});

const path = (sessionId: string) => `/v1/sessions/${sessionId}/handoffs`;

describe("GET /v1/sessions/{id}/handoffs", () => {
  test("answers the session's handoffs", async () => {
    const response = await app.request(path(SESSION), { headers });
    expect(response.status).toBe(200);
    expect(
      listSessionHandoffsResponseSchema.parse(await response.json()),
    ).toEqual({ session_id: SESSION, received: null, given: [given] });
  });

  test("a session the caller may not read answers 404, and nothing is read", async () => {
    read.length = 0;
    const response = await app.request(path(HIDDEN), { headers });
    expect(response.status).toBe(404);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "NOT_FOUND",
    );
    expect(read).toEqual([]);
  });
});
