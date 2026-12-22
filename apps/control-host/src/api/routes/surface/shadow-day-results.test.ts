import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  type ShadowDayResults,
  shadowDayResultsSchema,
} from "@werft-ai/contracts";
import {
  SessionServiceError,
  type ShadowDayResultService,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerShadowDayResultRoutes } from "./shadow-day-results.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/shadow-day-results.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";

const RESULTS: ShadowDayResults = {
  items: [
    {
      agent_id: "019a0000-0000-7000-8000-0000000000b1",
      name: "Deploy keeper",
      started_at: "2026-12-21T05:10:00.000Z",
      ended_at: "2026-12-22T05:10:00.000Z",
      judged: 212,
      would_speak: 4,
      quiet: 208,
      examples: [],
    },
  ],
};

function request(service: Partial<ShadowDayResultService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerShadowDayResultRoutes(router, service as ShadowDayResultService),
  }).request("/v1/agents/shadow-day-results", {
    headers: { Authorization: bearerFor(WORKSPACE) },
  });
}

describe("shadow day result routes", () => {
  test("GET answers what the service lists for the caller", async () => {
    const response = await request({ list: async () => RESULTS });
    expect(response.status).toBe(200);
    expect(shadowDayResultsSchema.parse(await response.json())).toEqual(
      RESULTS,
    );
  });

  test("GET answers 403 web_session_required when the service refuses a key", async () => {
    const response = await request({
      list: async () => {
        throw new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "web_session_required",
        });
      },
    });
    expect(response.status).toBe(403);
    const { error } = apiErrorResponseSchema.parse(await response.json());
    expect(error.details).toMatchObject({
      reason_code: "web_session_required",
    });
  });
});
