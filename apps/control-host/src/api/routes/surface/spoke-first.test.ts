import { describe, expect, test } from "bun:test";
import { getAgentSpokeFirstResponseSchema } from "@werft-ai/contracts";
import {
  SessionServiceError,
  type SpokeFirstService,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSpokeFirstRoutes } from "./spoke-first.ts";

const createApiApp = recordRouteErrors("routes/surface/spoke-first.test.ts");

const AGENT = crypto.randomUUID();
const headers = { Authorization: bearerFor(crypto.randomUUID()) };
const path = `/v1/agents/${AGENT}/spoke-first`;

const app = (getAgentSpokeFirst: SpokeFirstService["getAgentSpokeFirst"]) =>
  createApiApp({
    registerRoutes: (router) =>
      registerSpokeFirstRoutes(router, { getAgentSpokeFirst }),
  });

describe("GET /v1/agents/{id}/spoke-first", () => {
  test("answers the service's counts for the agent in the path, or none", async () => {
    for (const counts of [{ spoke_first: 12, answered: 5, quieted: 2 }, null]) {
      const asked: string[] = [];
      const response = await app(async (_caller, agentId) => {
        asked.push(agentId);
        return { window_days: 30, counts };
      }).request(path, { headers });
      expect(response.status).toBe(200);
      expect(
        getAgentSpokeFirstResponseSchema.parse(await response.json()),
      ).toEqual({ window_days: 30, counts });
      expect(asked).toEqual([AGENT]);
    }
  });

  test("keeps the service's refusals: permission, missing agent, store down", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app(async () => {
        throw new SessionServiceError(code, "refused");
      }).request(path, { headers });
      expect(response.status).toBe(status);
    }
  });
});
