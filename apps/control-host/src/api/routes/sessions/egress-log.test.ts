import { describe, expect, test } from "bun:test";
import type { ListEgressLogResponse } from "@werft-ai/contracts";
import {
  type EgressLogReadService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerEgressLogRoutes } from "./egress-log.ts";

const createApiApp = recordRouteErrors("routes/sessions/egress-log.test.ts");

const AGENT = crypto.randomUUID();
const headers = { Authorization: bearerFor(crypto.randomUUID()) };
const workspacePath = "/v1/workspace/egress-log";
const agentPath = `/v1/agents/${AGENT}/egress-log`;

const app = (service: EgressLogReadService) =>
  createApiApp({
    registerRoutes: (router) => registerEgressLogRoutes(router, service),
  });

describe("the egress-log routes", () => {
  test("hand the filters on and answer the service's page; one out of range is 400 or 404 and asks nothing", async () => {
    const asked: unknown[] = [];
    const page: ListEgressLogResponse = {
      items: [
        {
          result: "reached",
          agent_id: AGENT,
          agent_name: "Release helper",
          host: "github.com",
          port: 443,
          first_on: "2026-12-08",
          last_on: "2026-12-11",
          route: "repository",
          route_ref: "sample-app",
          network: "public",
          allowed_by: [],
          requests: null,
          bytes_sent: null,
          bytes_received: null,
        },
      ],
      next_cursor: "next",
    };
    const server = app({
      listWorkspaceEgressLog: async (_caller, query) => {
        asked.push(query);
        return page;
      },
      listAgentEgressLog: async (_caller, agentId, query) => {
        asked.push([agentId, query]);
        return page;
      },
      listSessionRefusedAddresses: async () => ({
        items: [],
        may_request_any: false,
      }),
    });
    const query = "result=reached&from=2026-12-01&q=GitHub&limit=2&cursor=abc";
    for (const at of [
      `${workspacePath}?${query}&agent_id=${AGENT}`,
      `${agentPath}?${query}`,
    ]) {
      const response = await server.request(at, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(page);
    }
    const read = {
      result: "reached",
      from: "2026-12-01",
      q: "GitHub",
      limit: 2,
      cursor: "abc",
    };
    expect(asked).toEqual([{ ...read, agent_id: AGENT }, [AGENT, read]]);

    for (const [at, status] of [
      [`${workspacePath}?limit=101`, 400],
      [`${workspacePath}?agent_id=none`, 400],
      [`${agentPath}?result=allowed`, 400],
      [`${agentPath}?from=2026-12-01T09:00:00Z`, 400],
      ["/v1/agents/not-a-uuid/egress-log", 404],
    ] as const) {
      const response = await server.request(at, { headers });
      expect({ at, status: response.status }).toEqual({ at, status });
    }
    expect(asked).toHaveLength(2);
  });

  test("keep the service's refusals", async () => {
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      [new SessionServiceError("FORBIDDEN", "refused"), 403],
      [new SessionServiceError("NOT_FOUND", "refused"), 404],
      [new SessionServiceError("BACKEND_UNAVAILABLE", "refused"), 503],
    ] as const) {
      const refuse = async () => {
        throw error;
      };
      const server = app({
        listWorkspaceEgressLog: refuse,
        listAgentEgressLog: refuse,
        listSessionRefusedAddresses: refuse,
      });
      const ofSession = `/v1/sessions/${crypto.randomUUID()}/refused-addresses`;
      for (const at of [workspacePath, agentPath, ofSession]) {
        const response = await server.request(at, { headers });
        expect(response.status).toBe(status);
      }
    }
  });
});
