import { describe, expect, test } from "bun:test";
import {
  type ListSessionCleanupsQuery,
  type ListSessionCleanupsResponse,
  listSessionCleanupsResponseSchema,
  restoreSessionCleanupResponseSchema,
} from "@werft-ai/contracts";
import {
  type SessionCleanupAdminService,
  SessionServiceError,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSessionCleanupRoutes } from "./session-cleanups.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/session-cleanups.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

// A put-off session as the list will carry one once the cleanup keeps them.
const PAGE: ListSessionCleanupsResponse = {
  counts: { notified: 0, deleted: 0, purging: 0, purged: 0, deferred: 1 },
  items: [
    {
      session_id: SESSION,
      state: "notified",
      title: null,
      agent_id: null,
      requested_by_user_id: null,
      slack_permalink: null,
      last_used_at: "2026-08-01T00:00:00.000Z",
      notified_at: "2026-11-01T00:00:00.000Z",
      delete_after: null,
      slack_notice: "pending",
      deleted_at: null,
      purge_after: null,
      restorable: false,
      deferred_at: "2026-11-08T00:00:00.000Z",
      deferred_reason: "push_request_undecided",
    },
  ],
  next_cursor: null,
};

const refused =
  (
    code: ConstructorParameters<typeof SessionServiceError>[0],
    details?: Record<string, unknown>,
  ) =>
  async (): Promise<never> => {
    throw new SessionServiceError(code, "refused", undefined, details);
  };

function app(cleanups: Partial<SessionCleanupAdminService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSessionCleanupRoutes(
        router,
        cleanups as SessionCleanupAdminService,
      ),
  });
}

describe("GET /v1/workspace/session-cleanups", () => {
  test("answers the list asked for, put-off sessions included", async () => {
    const asked: ListSessionCleanupsQuery[] = [];
    const response = await app({
      list: async (_caller, query) => {
        asked.push(query);
        return PAGE;
      },
    }).request("/v1/workspace/session-cleanups?state=deferred&limit=10", {
      headers: owner,
    });
    expect(response.status).toBe(200);
    expect(
      listSessionCleanupsResponseSchema.parse(await response.json()),
    ).toEqual(PAGE);
    expect(asked).toEqual([{ state: "deferred", limit: 10 }]);
  });

  test("refuses a list it does not have, and a caller who is no admin", async () => {
    const api = app({ list: async () => PAGE });
    for (const query of ["", "?state=purged", "?state=deleted&limit=0"]) {
      const response = await api.request(
        `/v1/workspace/session-cleanups${query}`,
        {
          headers: owner,
        },
      );
      expect(response.status, query).toBe(400);
    }
    const forbidden = await app({ list: refused("FORBIDDEN") }).request(
      "/v1/workspace/session-cleanups?state=notified",
      { headers: owner },
    );
    expect(forbidden.status).toBe(403);
  });
});

describe("POST /v1/workspace/session-cleanups/{session_id}/restore", () => {
  const restore = (api: ReturnType<typeof app>, id: string = SESSION) =>
    api.request(`/v1/workspace/session-cleanups/${id}/restore`, {
      method: "POST",
      headers: owner,
    });

  test("brings the session back", async () => {
    const response = await restore(
      app({
        restore: async (_caller, sessionId) => ({
          session_id: sessionId,
          state: "restored",
          restored_at: "2026-11-10T09:00:00.000Z",
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(
      restoreSessionCleanupResponseSchema.parse(await response.json()),
    ).toEqual({
      session_id: SESSION,
      state: "restored",
      restored_at: "2026-11-10T09:00:00.000Z",
    });
  });

  test("refuses an id that is no session's, a caller who is no admin, and a session it does not have", async () => {
    expect((await restore(app({}), "not-a-session")).status).toBe(404);
    expect((await restore(app({ restore: refused("FORBIDDEN") }))).status).toBe(
      403,
    );
    expect((await restore(app({ restore: refused("NOT_FOUND") }))).status).toBe(
      404,
    );
  });

  test("answers 409 with the cleanup's state for a session it can no longer bring back", async () => {
    const response = await restore(
      app({
        restore: refused("REQUEST_STALE", {
          reason_code: "not_restorable",
          state: "purging",
        }),
      }),
    );
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({
      code: "REQUEST_STALE",
      details: { reason_code: "not_restorable", state: "purging" },
    });
  });
});
