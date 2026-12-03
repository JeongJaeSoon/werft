import { describe, expect, test } from "bun:test";
import { listMemoryHarvestRefusalsResponseSchema } from "@werft-ai/contracts";
import {
  InvalidCursorError,
  type MemoryRefusalListService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerMemoryRefusalRoutes } from "./memory-refusals.ts";

const createApiApp = recordRouteErrors("routes/memory/memory-refusals.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f2";
const AGENT = "019a0000-0000-7000-8000-0000000000b2";
const owner = { "X-Owner-Id": WORKSPACE };
const path = `/v1/agents/${AGENT}/memory/refusals`;

const PAGE = listMemoryHarvestRefusalsResponseSchema.parse({
  items: [
    {
      path: "(turn)",
      reason: "memory_not_mounted",
      first_at: "2026-12-03T00:00:00.000Z",
      last_at: "2026-12-03T00:00:00.000Z",
    },
  ],
  next_cursor: "eyJ4IjoxfQ",
});

type List = MemoryRefusalListService["listMemoryHarvestRefusals"];

function app(listMemoryHarvestRefusals: List) {
  return createApiApp({
    authMode: "none",
    registerRoutes: (router) =>
      registerMemoryRefusalRoutes(router, { listMemoryHarvestRefusals }),
  });
}

describe("GET /v1/agents/{id}/memory/refusals", () => {
  test("answers the service's page for the agent and query given", async () => {
    const asked: Parameters<List>[] = [];
    const response = await app(async (...args) => {
      asked.push(args);
      return PAGE;
    }).request(`${path}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          path: "(turn)",
          reason: "memory_not_mounted",
          first_at: "2026-12-03T00:00:00.000Z",
          last_at: "2026-12-03T00:00:00.000Z",
        },
      ],
      next_cursor: "eyJ4IjoxfQ",
    });
    expect(asked.map(([, agentId, query]) => [agentId, query])).toEqual([
      [AGENT, { limit: 2, cursor: "abc" }],
    ]);
  });

  test("defaults to 50 a page", async () => {
    const asked: Parameters<List>[2][] = [];
    await app(async (_caller, _agent, query) => {
      asked.push(query);
      return { items: [], next_cursor: null };
    }).request(path, { headers: owner });
    expect(asked).toEqual([{ limit: 50 }]);
  });

  test("refuses a bad limit or agent id before the service", async () => {
    let called = false;
    const list: List = async () => {
      called = true;
      return PAGE;
    };
    for (const url of [`${path}?limit=101`, `${path}?limit=0`]) {
      const response = await app(list).request(url, { headers: owner });
      expect(response.status).toBe(400);
    }
    const response = await app(list).request(
      "/v1/agents/not-a-uuid/memory/refusals",
      { headers: owner },
    );
    expect(response.status).toBe(404);
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: cursor, permission, missing agent, store down", async () => {
    const cursor = await app(async () => {
      throw new InvalidCursorError();
    }).request(`${path}?cursor=forged`, { headers: owner });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app(async () => {
        throw new SessionServiceError(code, "refused");
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});
