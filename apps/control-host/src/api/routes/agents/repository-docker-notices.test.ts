import { describe, expect, test } from "bun:test";
import { SessionServiceError } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerRepositoryDockerNoticeRoutes } from "./repository-docker-notices.ts";

const createApiApp = recordRouteErrors(
  "routes/agents/repository-docker-notices.test.ts",
);

const WORKSPACE = crypto.randomUUID();

const get = (
  noticesFor: Parameters<typeof registerRepositoryDockerNoticeRoutes>[1],
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerRepositoryDockerNoticeRoutes(router, noticesFor),
  }).request("/v1/repository-docker-notices", {
    headers: { Authorization: bearerFor(WORKSPACE) },
  });

describe("GET /v1/repository-docker-notices", () => {
  test("answers the repositories waiting on the caller", async () => {
    const response = await get(async (workspaceId) => [
      {
        agentId: workspaceId,
        agentName: "Builder",
        repositoryId: "acme/billing",
        notifiedAt: new Date("2026-12-01T00:00:00.000Z"),
      },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          agent_id: WORKSPACE,
          agent_name: "Builder",
          repository_id: "acme/billing",
          notified_at: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
  });

  test("a refusal is 403 and an outage 503", async () => {
    const refused = await get(async () => {
      throw new SessionServiceError("FORBIDDEN", "no");
    });
    expect(refused.status).toBe(403);
    const down = await get(() =>
      Promise.reject(
        Object.assign(new Error("connection refused"), {
          code: "ECONNREFUSED",
        }),
      ),
    );
    expect(down.status).toBe(503);
  });
});
