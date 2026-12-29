import { describe, expect, test } from "bun:test";
import {
  adminRestoreSessionExecutionResponseSchema,
  adminRevokeSessionExecutionResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type ExecutionRevocationAdminService,
  SessionServiceError,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerExecutionRevocationRoutes } from "./execution-revocations.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/execution-revocations.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const OVERSIZED = { reason: "x".repeat(REQUEST_BODY_MAX_BYTES) };
// A NUL Postgres refuses, a lone surrogate it would change.
const UNSTORABLE = ["a\u0000b", "a\ud800b"];

const refused =
  (
    code: ConstructorParameters<typeof SessionServiceError>[0],
    details?: Record<string, unknown>,
  ) =>
  async (): Promise<never> => {
    throw new SessionServiceError(code, "refused", undefined, details);
  };

function app(revocations: Partial<ExecutionRevocationAdminService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerExecutionRevocationRoutes(
        router,
        revocations as ExecutionRevocationAdminService,
      ),
  });
}

const post = (
  api: ReturnType<typeof app>,
  action: "execution-revocation" | "execution-restore",
  body: unknown = { reason: "suspected leak" },
  id: string = SESSION,
) =>
  api.request(`/v1/workspace/sessions/${id}/${action}`, {
    method: "POST",
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

describe("POST /v1/workspace/sessions/{id}/execution-revocation", () => {
  test("hands the trimmed reason over and answers the revocation", async () => {
    const asked: [string, string][] = [];
    const response = await post(
      app({
        revoke: async (_caller, sessionId, reason) => {
          asked.push([sessionId, reason]);
          return {
            session_id: sessionId,
            state: "revoked",
            revoked_at: "2026-12-16T00:00:00.000Z",
            receipt_id: RECEIPT,
            receipt_status: "accepted",
          };
        },
      }),
      "execution-revocation",
      { reason: "  suspected leak  " },
    );
    expect(response.status).toBe(200);
    expect(
      adminRevokeSessionExecutionResponseSchema.parse(await response.json()),
    ).toMatchObject({ session_id: SESSION, receipt_id: RECEIPT });
    expect(asked).toEqual([[SESSION, "suspected leak"]]);
  });

  test("refuses no reason, no owner, a session it does not have, and one it cannot stop", async () => {
    expect(
      (await post(app({}), "execution-revocation", { reason: "   " })).status,
    ).toBe(400);
    expect(
      (await post(app({}), "execution-revocation", OVERSIZED)).status,
    ).toBe(413);
    expect(
      (
        await post(
          app({ revoke: refused("FORBIDDEN") }),
          "execution-revocation",
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await post(
          app({ revoke: refused("NOT_FOUND") }),
          "execution-revocation",
        )
      ).status,
    ).toBe(404);
    const closed = await post(
      app({ revoke: refused("SESSION_CLOSED") }),
      "execution-revocation",
    );
    expect(closed.status).toBe(409);
    expect((await errorOf(closed)).code).toBe("SESSION_CLOSED");
  });

  test("refuses a reason Postgres would not keep as sent, before the service", async () => {
    for (const reason of UNSTORABLE) {
      const response = await post(app({}), "execution-revocation", { reason });
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toMatchObject({
        code: "BAD_REQUEST",
        details: { issues: [{ path: "reason" }] },
      });
    }
  });
});

describe("POST /v1/workspace/sessions/{id}/execution-restore", () => {
  test("answers whether there was a revocation to lift", async () => {
    const response = await post(
      app({
        restore: async (_caller, sessionId) => ({
          session_id: sessionId,
          state: "not_revoked",
        }),
      }),
      "execution-restore",
    );
    expect(response.status).toBe(200);
    expect(
      adminRestoreSessionExecutionResponseSchema.parse(await response.json()),
    ).toEqual({ session_id: SESSION, state: "not_revoked" });
  });

  test("refuses no reason, no owner, a session it does not have, and an execution not yet gone", async () => {
    expect((await post(app({}), "execution-restore", {})).status).toBe(400);
    expect((await post(app({}), "execution-restore", OVERSIZED)).status).toBe(
      413,
    );
    expect(
      (await post(app({ restore: refused("FORBIDDEN") }), "execution-restore"))
        .status,
    ).toBe(403);
    expect(
      (await post(app({ restore: refused("NOT_FOUND") }), "execution-restore"))
        .status,
    ).toBe(404);
    const executionId = crypto.randomUUID();
    const stale = await post(
      app({
        restore: refused("REQUEST_STALE", {
          reason_code: "execution_unconfirmed",
          execution_id: executionId,
        }),
      }),
      "execution-restore",
    );
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toMatchObject({
      code: "REQUEST_STALE",
      details: {
        reason_code: "execution_unconfirmed",
        execution_id: executionId,
      },
    });
    const operators = await post(
      app({
        restore: refused("REQUEST_STALE", { reason_code: "operator_revoked" }),
      }),
      "execution-restore",
    );
    expect(operators.status).toBe(409);
    expect(await errorOf(operators)).toMatchObject({
      code: "REQUEST_STALE",
      details: { reason_code: "operator_revoked" },
    });
  });

  test("refuses a reason Postgres would not keep as sent, before the service", async () => {
    for (const reason of UNSTORABLE) {
      const response = await post(app({}), "execution-restore", { reason });
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toMatchObject({
        code: "BAD_REQUEST",
        details: { issues: [{ path: "reason" }] },
      });
    }
  });
});
