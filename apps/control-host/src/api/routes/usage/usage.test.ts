import { expect, test } from "bun:test";
import { apiErrorResponseSchema } from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createUsageService,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor, keyBearerFor } from "../../test-support/bearer.ts";
import { registerUsageRoutes } from "./usage.ts";

const createApiApp = recordRouteErrors("routes/usage/usage.test.ts");

const app = createApiApp({
  registerRoutes: (router) =>
    registerUsageRoutes(
      router,
      createUsageService({
        authorization: createAuthorizationPolicy(),
        limits: {
          executionSeats: { seats: 1, basis: "configured" },
          storageLimitBytes: 1e15,
          maxTurnSeconds: 60,
          sessionCostLimitUsd: 1,
          sessionTokenLimit: null,
          providerMaxRetries: 0,
        },
        reader: {
          installationUsage: async () => ({
            readAt: new Date("2026-09-26T00:00:00.000Z"),
            executionSlotsUsed: 0,
            sessionsInLine: 0,
            sessionsAfterSlotReturn: 0,
            queuedInputCount: 0,
            mentionsWaiting: 0,
            mentionsWaitingSince: null,
            storageUsedBytes: 0,
            storageUpdatedAt: null,
            outputsUsedBytes: 0,
            outputsUpdatedAt: null,
            outputsComplete: true,
            archivedEventsBytes: 0,
            archivedEventsUpdatedAt: null,
            sessions: {
              queued: 0,
              running: 0,
              needsInput: 0,
              counted: { idle: 0, failed: 0, stopped: 0, total: 0 },
              sampled: { idle: null, failed: null, stopped: null, total: null },
            },
          }),
          executionQueueFlow: async () => {
            throw new Error("not read in these tests");
          },
          seatSessions: async () => {
            throw new Error("not read in these tests");
          },
          agentExists: async () => false,
          agentsHiddenFrom: async () => [],
          agentSpans: async () => [],
          // Every id asked is the owner's agent that spent a dollar.
          agentCosts: async (_owner, agentIds) =>
            new Map(agentIds.map((id) => [id, 1_000_000])),
          sessionUsage: async () => null,
          sessionCostSeen: async () => true,
          usageSummary: async () => {
            throw new Error("not read in these tests");
          },
          unknownPriceUsage: async () => {
            throw new Error("not read in these tests");
          },
          adminZeroedUsage: async () => {
            throw new Error("not read in these tests");
          },
          usageSummaryGroups: async () => {
            throw new Error("not read in these tests");
          },
          usageSeries: async () => {
            throw new Error("not read in these tests");
          },
          usageBreakdown: async () => {
            throw new Error("not read in these tests");
          },
          usagePeople: async () => {
            throw new Error("not read in these tests");
          },
          usageSeatTime: async () => {
            throw new Error("not read in these tests");
          },
          usageSessions: async () => {
            throw new Error("not read in these tests");
          },
          usageTools: async () => {
            throw new Error("not read in these tests");
          },
          usageToolFindings: async () => {
            throw new Error("not read in these tests");
          },
          usageToolCalls: async () => {
            throw new Error("not read in these tests");
          },
          usageToolDays: async () => {
            throw new Error("not read in these tests");
          },
          usageToolHours: async () => {
            throw new Error("not read in these tests");
          },
          usageOutcomes: async () => {
            throw new Error("not read in these tests");
          },
          usageAchievements: async () => {
            throw new Error("not read in these tests");
          },
        },
      }),
    ),
});

const headers = { Authorization: bearerFor("owner-a") };
const ids100 = Array.from({ length: 100 }, () => crypto.randomUUID()).join(",");

test("refuses installation figures to a key that is not the installation's owner", async () => {
  for (const path of [
    "/v1/usage/summary?scope=installation&since=2026-10-01",
    "/v1/usage/series?scope=installation&since=2026-10-01",
    "/v1/usage/breakdown?scope=installation&since=2026-10-01&by=model",
    "/v1/usage/seat-time?since=2026-10-01",
    "/v1/usage/sessions?scope=installation&since=2026-10-01",
    "/v1/usage/tools?scope=installation&since=2026-10-01",
    "/v1/usage/tools/Bash/calls?scope=installation&since=2026-10-01",
    "/v1/usage/outcomes?scope=installation&since=2026-10-01",
    "/v1/usage/achievements?scope=installation&since=2026-10-01",
  ]) {
    const response = await app.request(path, { headers });
    expect(response.status, path).toBe(403);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "FORBIDDEN",
    );
  }
});

test("refuses the installation's limits, queue and people to any key, before the service", async () => {
  // No key reads these: the key table refuses them, even an operator's.
  const keyHeaders = { Authorization: keyBearerFor("owner-a") };
  for (const path of [
    "/v1/limits",
    "/v1/execution-queue",
    "/v1/usage/people?since=2026-10-01",
    "/v1/usage/seat-time?since=2026-10-01",
  ]) {
    const response = await app.request(path, { headers: keyHeaders });
    expect(response.status, path).toBe(403);
    const error = apiErrorResponseSchema.parse(await response.json()).error;
    expect(error.code, path).toBe("FORBIDDEN");
    expect(error.details, path).toEqual({
      reason_code: "web_session_required",
    });
  }
});

test("answers 400 for a summary query it cannot read", async () => {
  for (const query of [
    "scope=me",
    "scope=team&since=2026-10-01",
    "scope=me&since=2026-10-01T00:00:00",
    "scope=me&since=2026-10-02&until=2026-10-01",
    "scope=agent&since=2026-10-01",
    `scope=agent&agent_id=${crypto.randomUUID()}&since=2026-10-01&group_by=user`,
    // scope=me takes agent_id and team_id as a narrowing, ids alone.
    "scope=me&agent_id=not-a-uuid&since=2026-10-01",
    "scope=me&team_id=not-a-uuid&since=2026-10-01",
  ]) {
    const response = await app.request(`/v1/usage/summary?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("answers 400 for a seat time query it cannot read", async () => {
  for (const query of [
    "",
    "since=2026-10-02&until=2026-10-01",
    "since=2025-01-01&until=2026-10-01",
    "since=2026-10-01&agent_id=not-a-uuid",
    "since=2026-10-01&team_id=not-a-uuid",
  ]) {
    const response = await app.request(`/v1/usage/seat-time?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("answers 400 for a costliest sessions query it cannot read", async () => {
  for (const query of [
    "scope=me",
    "scope=agent&since=2026-10-01",
    "scope=me&since=2025-01-01&until=2026-10-01",
    "scope=me&since=2026-10-01&limit=0",
    "scope=me&since=2026-10-01&limit=51",
  ]) {
    const response = await app.request(`/v1/usage/sessions?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
  }
});

test("answers 400 for an outcomes query it cannot read, and 404 for an agent the owner does not have", async () => {
  for (const query of [
    "scope=me",
    "scope=team&since=2026-10-01",
    "scope=agent&since=2026-10-01",
    `scope=agent&agent_id=${crypto.randomUUID()}&since=2026-10-01&group_by=agent`,
    "scope=me&since=2026-10-01&group_by=user",
    "scope=me&agent_id=not-a-uuid&since=2026-10-01",
    "scope=me&team_id=not-a-uuid&since=2026-10-01",
  ]) {
    const response = await app.request(`/v1/usage/outcomes?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
  const response = await app.request(
    `/v1/usage/outcomes?scope=agent&agent_id=${crypto.randomUUID()}&since=2026-10-01`,
    { headers },
  );
  expect(response.status).toBe(404);
});

test("answers 400 for an achievements query it cannot read, and 404 for an agent the owner does not have", async () => {
  for (const query of [
    "scope=me",
    "scope=team&since=2026-10-01",
    "scope=agent&since=2026-10-01",
    "scope=me&since=2026-10-02&until=2026-10-01",
    "scope=me&since=2026-10-01&agent_id=not-a-uuid",
    "scope=me&since=2026-10-01&type_id=pull_request",
    "scope=me&since=2026-10-01&category_id=dev",
  ]) {
    const response = await app.request(`/v1/usage/achievements?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
  const response = await app.request(
    `/v1/usage/achievements?scope=agent&agent_id=${crypto.randomUUID()}&since=2026-10-01`,
    { headers },
  );
  expect(response.status).toBe(404);
});

test("answers 400 for agent costs asked of more than 100 agents, none, or not agent ids", async () => {
  const ids = (count: number) =>
    Array.from({ length: count }, () => crypto.randomUUID()).join(",");
  for (const query of [
    "",
    "ids=",
    `ids=${ids(101)}`,
    "ids=review-bot",
    `ids=${ids(2)},`,
  ]) {
    const response = await app.request(`/v1/usage/agent-costs?${query}`, {
      headers,
    });
    expect(response.status, query.slice(0, 40)).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

// A person who administers none of the agents is answered, with nothing in
// it, so a page never learns which ids name an agent it may not read.
test("answers agent costs a caller may not read with no item, not an error", async () => {
  const response = await app.request(`/v1/usage/agent-costs?ids=${ids100}`, {
    headers,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ items: [] });
});

test("agent costs are read with the console login only, never with a key", async () => {
  const path = `/v1/usage/agent-costs?ids=${crypto.randomUUID()}`;
  const refused = await app.request(path, {
    headers: { Authorization: keyBearerFor("owner-a") },
  });
  expect(refused.status).toBe(403);
  expect(
    apiErrorResponseSchema.parse(await refused.json()).error.details,
  ).toEqual({ reason_code: "web_session_required" });
  expect((await app.request(path, { headers })).status).toBe(200);
});

test("answers 400 for a limits scope it does not know", async () => {
  const response = await app.request("/v1/limits?scope=team", { headers });
  expect(response.status).toBe(400);
  expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
    "BAD_REQUEST",
  );
});

test("answers 404 for an agent summary of an agent the owner does not have", async () => {
  const response = await app.request(
    `/v1/usage/summary?scope=agent&agent_id=${crypto.randomUUID()}&since=2026-10-01`,
    { headers },
  );
  expect(response.status).toBe(404);
  expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
    "NOT_FOUND",
  );
});

test("answers 400 for a tools query it cannot read", async () => {
  for (const query of [
    "scope=me",
    "scope=me&since=2026-10-02&until=2026-10-01",
    "scope=me&since=2026-10-01&agent_id=not-a-uuid",
  ]) {
    const response = await app.request(`/v1/usage/tools?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("answers 400 for a series query it cannot read", async () => {
  for (const query of [
    "scope=me",
    "scope=me&since=2026-10-01&bucket=month",
    "scope=me&since=2026-10-02&until=2026-10-01",
    // 367 days: past the longest series.
    "scope=me&since=2025-10-01&until=2026-10-03",
    // 32 days of hours: past the longest hour series.
    "scope=me&since=2026-10-01&until=2026-11-02&bucket=hour",
    "scope=me&since=2026-10-01&team_id=not-a-uuid",
    "scope=me&since=2026-10-01&agent_id=not-a-uuid",
  ]) {
    const response = await app.request(`/v1/usage/series?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("takes 31 days of hours and any bucket up to the read, which refuses this key the installation", async () => {
  for (const bucket of [
    "bucket=hour&until=2026-11-01",
    "bucket=day",
    "bucket=week",
    "bucket=auto",
  ]) {
    const response = await app.request(
      `/v1/usage/series?scope=installation&since=2026-10-01&${bucket}`,
      { headers },
    );
    expect(response.status, bucket).toBe(403);
  }
});

test("answers 400 for a breakdown query it cannot read", async () => {
  for (const query of [
    "scope=me&since=2026-10-01",
    "scope=me&since=2026-10-01&by=person",
    "scope=me&since=2026-10-01&by=team&limit=0",
    "scope=me&since=2026-10-01&by=team&limit=1001",
    "scope=me&since=2026-10-01&by=user&q=",
    "scope=me&since=2026-10-02&until=2026-10-01&by=model",
    "scope=me&since=2025-10-01&until=2026-10-03&by=agent",
    "scope=me&since=2026-10-01&by=agent&team_id=not-a-uuid",
    "scope=me&since=2026-10-01&by=agent&agent_id=not-a-uuid",
  ]) {
    const response = await app.request(`/v1/usage/breakdown?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("answers 400 for a people query it cannot read, and 404 for an agent it does not have", async () => {
  for (const query of [
    "",
    "since=2026-10-02&until=2026-10-01",
    "since=2026-10-01&agent_id=not-a-uuid",
    "since=2026-10-01&team_id=not-a-uuid",
    "since=2025-10-01&until=2026-10-03",
  ]) {
    const response = await app.request(`/v1/usage/people?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
  }
  const missing = await app.request(
    `/v1/usage/people?since=2026-10-01&agent_id=${crypto.randomUUID()}`,
    { headers },
  );
  expect(missing.status).toBe(404);
  expect(apiErrorResponseSchema.parse(await missing.json()).error.code).toBe(
    "NOT_FOUND",
  );
});

test("answers 400 for a tool calls query it cannot read", async () => {
  for (const query of [
    "scope=me",
    "scope=me&since=2026-10-02&until=2026-10-01",
    "scope=me&since=2026-10-01&agent_id=not-a-uuid",
    "scope=me&since=2026-10-01&sort=oldest",
    "scope=me&since=2026-10-01&limit=0",
    "scope=me&since=2026-10-01&limit=101",
    "scope=me&since=2026-10-01&cursor=",
    // per_day lists every date: at most 366 of them.
    "scope=me&since=2025-01-01&until=2026-01-03",
  ]) {
    const response = await app.request(`/v1/usage/tools/Bash/calls?${query}`, {
      headers,
    });
    expect(response.status, query).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("answers 404 for an unknown or malformed session id", async () => {
  for (const id of ["0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d", "not-a-uuid"]) {
    const response = await app.request(`/v1/sessions/${id}/usage`, {
      headers,
    });
    expect(response.status, id).toBe(404);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "NOT_FOUND",
    );
  }
});
