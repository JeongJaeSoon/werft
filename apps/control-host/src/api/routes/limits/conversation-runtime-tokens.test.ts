import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  type ConversationRuntimeTokenView,
  conversationRuntimeTokensSchema,
  deleteConversationRuntimeTokenResponseSchema,
  revokeConversationRuntimeTokenResponseSchema,
} from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import type { ConversationRuntimeTokensAdmin } from "../../conversation-runtime-tokens-admin.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerConversationRuntimeTokenRoutes } from "./conversation-runtime-tokens.ts";

const createApiApp = recordRouteErrors(
  "routes/limits/conversation-runtime-tokens.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const LIST = "/v1/conversation-runtime-tokens";
const TOKEN: ConversationRuntimeTokenView = {
  id: crypto.randomUUID(),
  seat: "werft-conversation-runtime-7c9d-x2k4q",
  origin: "enrolled",
  enrolled_via: "kubernetes",
  pod_uid: crypto.randomUUID(),
  runtime_id: crypto.randomUUID(),
  created_at: "2026-12-16T09:00:00.000Z",
  first_used_at: "2026-12-16T09:00:01.000Z",
  turns_at_once: 8,
  reported_at: "2026-12-16T09:04:40.000Z",
  revoked_at: null,
  revoke_reason: null,
  held_turns: 1,
  responding: true,
};
const RECEIPT = crypto.randomUUID();
const one = `${LIST}/${TOKEN.id}`;

function request(
  admin: Partial<ConversationRuntimeTokensAdmin>,
  method: "GET" | "POST" | "DELETE",
  path: string,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerConversationRuntimeTokenRoutes(
        router,
        admin as ConversationRuntimeTokensAdmin,
      ),
  }).request(path, {
    method,
    headers: { Authorization: bearerFor(WORKSPACE) },
  });
}

const refusing = (error: SessionServiceError) => async () => {
  throw error;
};
const forbidden = new SessionServiceError("FORBIDDEN", "no", undefined, {
  reason_code: "role",
});
const notFound = new SessionServiceError("NOT_FOUND", "no such token");

describe("conversation runtime token routes", () => {
  test("GET answers every token the service lists for the caller", async () => {
    const callers: unknown[] = [];
    const response = await request(
      {
        list: async (caller) => {
          callers.push(caller.ownerId);
          return { tokens: [TOKEN] };
        },
      },
      "GET",
      LIST,
    );
    expect(response.status).toBe(200);
    expect(
      conversationRuntimeTokensSchema.parse(await response.json()),
    ).toEqual({ tokens: [TOKEN] });
    expect(callers).toEqual([WORKSPACE]);
  });

  test("POST …/revoke hands the service the token's id and answers what ended with it", async () => {
    const asked: string[] = [];
    const answer = {
      token: {
        ...TOKEN,
        revoked_at: "2026-12-16T09:05:00.000Z",
        revoke_reason: "operator" as const,
        held_turns: 0,
      },
      ended_turn_ids: [crypto.randomUUID()],
      receipt_id: RECEIPT,
    };
    const response = await request(
      {
        revoke: async (_caller, id) => {
          asked.push(id);
          return answer;
        },
      },
      "POST",
      `${one}/revoke`,
    );
    expect(response.status).toBe(200);
    expect(
      revokeConversationRuntimeTokenResponseSchema.parse(await response.json()),
    ).toEqual(answer);
    expect(asked).toEqual([TOKEN.id]);
  });

  test("DELETE hands the service the token's id and answers its receipt", async () => {
    const asked: string[] = [];
    const response = await request(
      {
        remove: async (_caller, id) => {
          asked.push(id);
          return { receipt_id: RECEIPT };
        },
      },
      "DELETE",
      one,
    );
    expect(response.status).toBe(200);
    expect(
      deleteConversationRuntimeTokenResponseSchema.parse(await response.json()),
    ).toEqual({ receipt_id: RECEIPT });
    expect(asked).toEqual([TOKEN.id]);
  });

  test("an id that is no UUID is no token: 404 before the service", async () => {
    let called = false;
    const service = async () => {
      called = true;
      throw notFound;
    };
    for (const [method, path] of [
      ["POST", `${LIST}/not-an-id/revoke`],
      ["DELETE", `${LIST}/not-an-id`],
    ] as const) {
      const response = await request(
        { revoke: service, remove: service },
        method,
        path,
      );
      expect(response.status).toBe(404);
    }
    expect(called).toBe(false);
  });

  for (const [method, path, service] of [
    ["GET", LIST, "list"],
    ["POST", `${one}/revoke`, "revoke"],
    ["DELETE", one, "remove"],
  ] as const) {
    test(`${method} ${service} answers 403 when the service refuses the caller`, async () => {
      const response = await request(
        { [service]: refusing(forbidden) },
        method,
        path,
      );
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("FORBIDDEN");
    });
  }

  for (const [method, path, service] of [
    ["POST", `${one}/revoke`, "revoke"],
    ["DELETE", one, "remove"],
  ] as const) {
    test(`${method} ${service} answers 404 for a token the service does not know`, async () => {
      const response = await request(
        { [service]: refusing(notFound) },
        method,
        path,
      );
      expect(response.status).toBe(404);
    });
  }

  for (const reason of [
    "runtime_token_live",
    "runtime_token_holds_turns",
  ] as const) {
    test(`DELETE answers 409 with ${reason} when the token cannot be forgotten yet`, async () => {
      const response = await request(
        {
          remove: refusing(
            new SessionServiceError("REQUEST_STALE", "not yet", undefined, {
              reason_code: reason,
            }),
          ),
        },
        "DELETE",
        one,
      );
      expect(response.status).toBe(409);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect([error.code, error.details]).toEqual([
        "REQUEST_STALE",
        { reason_code: reason },
      ]);
    });
  }
});
