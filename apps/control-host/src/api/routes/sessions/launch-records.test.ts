import { describe, expect, test } from "bun:test";
import {
  InvalidCursorError,
  type LaunchRecordReadService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerLaunchRecordRoutes } from "./launch-records.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/launch-records.test.ts",
);

const owner = { Authorization: bearerFor(crypto.randomUUID()) };
const path = `/v1/sessions/${crypto.randomUUID()}/launch-records`;

const app = (
  listSessionLaunchRecords: LaunchRecordReadService["listSessionLaunchRecords"],
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerLaunchRecordRoutes(router, { listSessionLaunchRecords }),
  });

describe("the launch-records route", () => {
  test("keeps the service's refusals, and rejects a limit out of range", async () => {
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      [new SessionServiceError("FORBIDDEN", "refused"), 403],
      [new SessionServiceError("NOT_FOUND", "refused"), 404],
      [new SessionServiceError("BACKEND_UNAVAILABLE", "refused"), 503],
    ] as const) {
      const server = app(async () => {
        throw error;
      });
      const response = await server.request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
    const unasked = app(async () => {
      throw new Error("not asked");
    });
    const response = await unasked.request(`${path}?limit=0`, {
      headers: owner,
    });
    expect(response.status).toBe(400);
  });
});
