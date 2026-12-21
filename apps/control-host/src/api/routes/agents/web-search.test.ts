import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AgentWebSearchService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentWebSearchRoutes } from "./web-search.ts";

const createApiApp = recordRouteErrors("routes/agents/web-search.test.ts");

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/web-search`;

const app = (service: Partial<AgentWebSearchService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentWebSearchRoutes(router, service as AgentWebSearchService),
  });

const put = (body: unknown) => ({
  method: "PUT",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const refusing = (code: "FORBIDDEN" | "NOT_FOUND") => async () => {
  throw new SessionServiceError(code, "refused");
};

describe("GET /v1/agents/{id}/web-search", () => {
  test("answers the agent's switch and its workspace's", async () => {
    const asked: string[] = [];
    const response = await app({
      getAgentWebSearch: async (_caller, agentId) => {
        asked.push(agentId);
        return { web_search_off: true, workspace_web_search: true };
      },
    }).request(path, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      web_search_off: true,
      workspace_web_search: true,
    });
    expect(asked).toEqual([AGENT]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: [number, string][] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const response = await app({
        getAgentWebSearch: refusing(code),
      }).request(path, { headers: owner });
      const body = (await response.json()) as { error: { code: string } };
      seen.push([response.status, body.error.code]);
    }
    expect(seen).toEqual([
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
    ]);
  });
});

describe("PUT /v1/agents/{id}/web-search", () => {
  const reading: AgentWebSearchService["putAgentWebSearch"] = async (
    _caller,
    _agentId,
    read,
  ) => ({ ...(await read()), workspace_web_search: true });

  test("hands the service the agent and the body's value, read only when it asks", async () => {
    const saved: [string, unknown][] = [];
    const response = await app({
      putAgentWebSearch: async (_caller, agentId, read) => {
        const body = await read();
        saved.push([agentId, body]);
        return { ...body, workspace_web_search: false };
      },
    }).request(path, put({ web_search_off: true }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      web_search_off: true,
      workspace_web_search: false,
    });
    expect(saved).toEqual([[AGENT, { web_search_off: true }]]);
  });

  test("a value not true or false, another field, or no field is 400; a body too large 413", async () => {
    const statuses: number[] = [];
    for (const body of [
      { web_search_off: "yes" },
      { web_search_off: true, scope: "all" },
      {},
    ]) {
      statuses.push(
        (await app({ putAgentWebSearch: reading }).request(path, put(body)))
          .status,
      );
    }
    statuses.push(
      (
        await app({ putAgentWebSearch: reading }).request(
          path,
          put({
            web_search_off: true,
            pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
          }),
        )
      ).status,
    );
    expect(statuses).toEqual([400, 400, 400, 413]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: [number, string][] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const response = await app({
        putAgentWebSearch: refusing(code),
      }).request(path, put({ web_search_off: false }));
      const body = (await response.json()) as { error: { code: string } };
      seen.push([response.status, body.error.code]);
    }
    expect(seen).toEqual([
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
    ]);
  });
});
