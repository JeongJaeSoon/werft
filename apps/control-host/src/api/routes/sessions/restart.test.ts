import { describe, expect, test } from "bun:test";
import { apiErrorResponseSchema } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
  type StopQueuedInput,
  type StopQueuedResult,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerRestartRoutes } from "./restart.ts";

const createApiApp = recordRouteErrors("routes/sessions/restart.test.ts");

const SESSION = "11111111-1111-4111-8111-111111111111";

function restart(
  queued: StopQueuedResult,
  options: {
    headers?: Record<string, string>;
    authorization?: AuthorizationPolicy;
    query?: string;
  } = {},
) {
  const cancels: StopQueuedInput[] = [];
  const interrupts: unknown[] = [];
  const response = createApiApp({
    registerRoutes: (router) =>
      registerRestartRoutes(
        router,
        options.authorization ?? createAuthorizationPolicy(),
        {
          cancelQueued: async (input) => {
            cancels.push(input);
            return queued;
          },
          stoppedIn: async () => {
            throw new Error("not asked here");
          },
        },
        {
          interrupt: async (_actor, sessionId, input) => {
            interrupts.push({ sessionId, ...input });
            return { receipt_id: "r", receipt_status: "accepted" };
          },
        },
      ),
  }).request(`/v1/sessions/${SESSION}/restart${options.query ?? ""}`, {
    method: "POST",
    headers: {
      Authorization: bearerFor("owner-a"),
      ...(options.headers ?? { "Idempotency-Key": "key-1" }),
    },
  });
  return { response, cancels, interrupts };
}

async function errorOf(response: Response | Promise<Response>) {
  const settled = await response;
  return {
    status: settled.status,
    code: apiErrorResponseSchema.parse(await settled.json()).error.code,
  };
}

const denying = (reason: "role" | "not_found") =>
  ({
    authorize: async () => ({
      outcome: "deny",
      reason_code: reason,
      effective_scopes: [],
    }),
  }) as unknown as AuthorizationPolicy;

describe("restart route", () => {
  test("stops the work under the request's key, asks for the restart with it, and says what it did", async () => {
    const { response, cancels, interrupts } = restart({
      outcome: "cancelled",
      cancelled: 2,
      waits: 0,
      runningTurnId: "3",
      closed: false,
    });
    const settled = await response;
    expect(settled.status).toBe(200);
    expect(await settled.json()).toEqual({
      interrupted: true,
      cancelled_turn_count: 2,
      closed: false,
    });
    expect(cancels).toMatchObject([
      {
        principal: { ownerId: "owner-a" },
        sessionId: SESSION,
        idempotencyKey: "key-1",
        restart: true,
      },
    ]);
    expect(interrupts).toEqual([
      {
        sessionId: SESSION,
        idempotencyKey: "key-1",
        body: { target_turn_id: "3" },
        ofRestart: true,
      },
    ]);
  });

  test.each([
    ["", false],
    ["?discard_unsaved=false", false],
    ["?discard_unsaved=true", true],
  ])(
    "gives up work that could not be saved only when asked to (%p)",
    async (query, discards) => {
      const { response, cancels } = restart(
        {
          outcome: "cancelled",
          cancelled: 0,
          waits: 0,
          runningTurnId: null,
          closed: false,
        },
        { query },
      );
      expect((await response).status).toBe(200);
      expect(cancels.map((cancel) => cancel.discardUnsaved === true)).toEqual([
        discards,
      ]);
    },
  );

  test.each(["?discard_unsaved=yes", "?discard=true"])(
    "%p is 400, and nothing is stopped",
    async (query) => {
      const { response, cancels } = restart({ outcome: "closed" }, { query });
      expect((await response).status).toBe(400);
      expect(cancels).toHaveLength(0);
    },
  );

  test("with nothing running it is still a restart", async () => {
    const settled = await restart({
      outcome: "cancelled",
      cancelled: 0,
      waits: 0,
      runningTurnId: null,
      closed: false,
    }).response;
    expect(settled.status).toBe(200);
    expect(await settled.json()).toEqual({
      interrupted: false,
      cancelled_turn_count: 0,
      closed: false,
    });
  });

  test("a closed session is 409 SESSION_CLOSED, and one an operator decides on 409 RECOVERY_REQUIRED", async () => {
    expect(await errorOf(restart({ outcome: "closed" }).response)).toEqual({
      status: 409,
      code: "SESSION_CLOSED",
    });
    expect(
      await errorOf(restart({ outcome: "recovery_required" }).response),
    ).toEqual({ status: 409, code: "RECOVERY_REQUIRED" });
  });

  test("a key a stop of the session used is 409 IDEMPOTENCY_CONFLICT, and nothing is interrupted", async () => {
    const reused = restart({ outcome: "conflict" });
    expect(await errorOf(reused.response)).toEqual({
      status: 409,
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(reused.interrupts).toHaveLength(0);
  });

  test("an unknown session is 404", async () => {
    expect(await errorOf(restart({ outcome: "not_found" }).response)).toEqual({
      status: 404,
      code: "NOT_FOUND",
    });
  });

  test("a caller who may not control the session is answered as the policy refuses, and nothing is stopped", async () => {
    const forbidden = restart(
      { outcome: "closed" },
      { authorization: denying("role") },
    );
    expect(await errorOf(forbidden.response)).toEqual({
      status: 403,
      code: "FORBIDDEN",
    });
    expect(forbidden.cancels).toHaveLength(0);

    const hidden = restart(
      { outcome: "closed" },
      { authorization: denying("not_found") },
    );
    expect(await errorOf(hidden.response)).toEqual({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(hidden.cancels).toHaveLength(0);
  });

  test("the store is not reached without an Idempotency-Key", async () => {
    const missingKey = restart({ outcome: "closed" }, { headers: {} });
    expect(await errorOf(missingKey.response)).toMatchObject({ status: 400 });
    expect(missingKey.cancels).toHaveLength(0);
  });
});
