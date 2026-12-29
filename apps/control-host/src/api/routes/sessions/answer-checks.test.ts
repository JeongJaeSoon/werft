import { expect, test } from "bun:test";
import type { ListAnswerChecksResponse } from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAnswerCheckRoutes } from "./answer-checks.ts";

const createApiApp = recordRouteErrors("routes/sessions/answer-checks.test.ts");

const SESSION = crypto.randomUUID();
const LISTED: ListAnswerChecksResponse = {
  items: [
    {
      turn_id: "3",
      outcome: "differs",
      mismatches: [
        { kind: "changed_after", quote: "All passed.", tool_calls: [4, 6] },
      ],
      checked_at: "2026-12-29T03:10:42.000Z",
    },
  ],
};

const get = (list: () => Promise<ListAnswerChecksResponse>) =>
  createApiApp({
    registerRoutes: (router) => registerAnswerCheckRoutes(router, { list }),
  }).request(`/v1/sessions/${SESSION}/answer-checks`, {
    headers: { Authorization: bearerFor(crypto.randomUUID()) },
  });

test("answers what the service lists, and its refusals", async () => {
  const response = await get(async () => LISTED);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(LISTED);
  for (const [code, status] of [
    ["NOT_FOUND", 404],
    ["BACKEND_UNAVAILABLE", 503],
  ] as const) {
    const refused = await get(async () => {
      throw new SessionServiceError(code, "refused");
    });
    expect(refused.status).toBe(status);
  }
});
