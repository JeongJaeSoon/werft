import { describe, expect, test } from "bun:test";
import { listSessionEgressDenialsResponseSchema } from "@werft-ai/contracts";
import {
  type EgressDenialReadService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSessionEgressDenialRoutes } from "./egress-denials.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/egress-denials.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/sessions/${SESSION}/egress-denials`;

const PAGE = {
  items: [
    {
      turn_id: "2",
      host: "api.example.com",
      port: 443,
      created_at: "2026-12-08T09:12:44.000Z",
    },
  ],
  next_cursor: null,
};

function app(
  listSessionEgressDenials: EgressDenialReadService["listSessionEgressDenials"],
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSessionEgressDenialRoutes(router, { listSessionEgressDenials }),
  });
}

describe("GET /v1/sessions/{id}/egress-denials", () => {
  test("answers the service's page for the session in the path", async () => {
    const asked: unknown[] = [];
    const response = await app(async (_caller, sessionId, query) => {
      asked.push([sessionId, query]);
      return PAGE;
    }).request(`${path}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(
      listSessionEgressDenialsResponseSchema.parse(await response.json()),
    ).toEqual(PAGE);
    expect(asked).toEqual([[SESSION, { cursor: "abc", limit: 2 }]]);
  });

  test("a limit out of range is 400 and asks no service", async () => {
    let called = false;
    const server = app(async () => {
      called = true;
      return PAGE;
    });
    for (const query of ["limit=0", "limit=101", "limit=x"]) {
      const response = await server.request(`${path}?${query}`, {
        headers: owner,
      });
      expect(response.status).toBe(400);
    }
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: a cursor, permission, missing session, store down", async () => {
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      [new SessionServiceError("FORBIDDEN", "refused"), 403],
      [new SessionServiceError("NOT_FOUND", "refused"), 404],
      [new SessionServiceError("BACKEND_UNAVAILABLE", "refused"), 503],
    ] as const) {
      const response = await app(async () => {
        throw error;
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});
