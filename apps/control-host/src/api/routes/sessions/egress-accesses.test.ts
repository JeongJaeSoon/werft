import { describe, expect, test } from "bun:test";
import {
  listEgressAccessSummariesResponseSchema,
  listSessionEgressAccessesResponseSchema,
} from "@werft-ai/contracts";
import {
  type EgressAccessReadService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerEgressAccessRoutes } from "./egress-accesses.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/egress-accesses.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

const LINE = {
  route: "packages" as const,
  route_ref: "npm",
  host: "registry.npmjs.org",
  port: 443,
  network: "public" as const,
  first_allowed_at: "2026-12-08T09:12:44.000Z",
  last_at: "2026-12-11T02:40:05.000Z",
  connections: 4,
  bytes_sent: 10,
  bytes_received: 20,
};
const SESSION_PAGE = {
  items: [{ ...LINE, turn_id: "2" }],
  next_cursor: null,
};
const SUMMARY_PAGE = {
  items: [{ ...LINE, agent_id: AGENT, turns: 3 }],
  next_cursor: null,
};

const unused = async (): Promise<never> => {
  throw new Error("not this route");
};

function app(more: Partial<EgressAccessReadService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerEgressAccessRoutes(router, {
        listSessionEgressAccesses: unused,
        listWorkspaceEgressAccesses: unused,
        listAgentEgressAccesses: unused,
        ...more,
      }),
  });
}

const sessionPath = `/v1/sessions/${SESSION}/egress-accesses`;
const workspacePath = "/v1/workspace/egress-accesses";
const agentPath = `/v1/agents/${AGENT}/egress-accesses`;

describe("the egress-accesses routes", () => {
  test("answer the service's page for the id in the path, with the route and paging asked", async () => {
    const asked: unknown[] = [];
    const server = app({
      listSessionEgressAccesses: async (_caller, sessionId, query) => {
        asked.push([sessionId, query]);
        return SESSION_PAGE;
      },
      listWorkspaceEgressAccesses: async (_caller, query) => {
        asked.push(["workspace", query]);
        return SUMMARY_PAGE;
      },
      listAgentEgressAccesses: async (_caller, agentId, query) => {
        asked.push([agentId, query]);
        return SUMMARY_PAGE;
      },
    });
    const query = "?route=packages&limit=2&cursor=abc";
    const read = async (path: string) => {
      const response = await server.request(`${path}${query}`, {
        headers: owner,
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(
      listSessionEgressAccessesResponseSchema.parse(
        await read(`/v1/sessions/${SESSION.toUpperCase()}/egress-accesses`),
      ),
    ).toEqual(SESSION_PAGE);
    for (const path of [workspacePath, agentPath]) {
      expect(
        listEgressAccessSummariesResponseSchema.parse(await read(path)),
      ).toEqual(SUMMARY_PAGE);
    }
    const page = { route: "packages", cursor: "abc", limit: 2 };
    expect(asked).toEqual([
      [SESSION, page],
      ["workspace", page],
      [AGENT, page],
    ]);
  });

  test("a limit or route out of range is 400, an agent id that is no UUID 404, and none asks the service", async () => {
    const server = app({});
    for (const [at, status] of [
      [`${sessionPath}?limit=0`, 400],
      [`${workspacePath}?limit=101`, 400],
      [`${agentPath}?route=ftp`, 400],
      ["/v1/agents/not-a-uuid/egress-accesses", 404],
    ] as const) {
      const response = await server.request(at, { headers: owner });
      expect({ at, status: response.status }).toEqual({ at, status });
    }
  });

  test("keep the service's refusals: a cursor, permission, missing session or agent, store down", async () => {
    for (const [error, status, paths] of [
      [new InvalidCursorError(), 400, [sessionPath, workspacePath, agentPath]],
      [
        new SessionServiceError("FORBIDDEN", "refused"),
        403,
        [sessionPath, workspacePath, agentPath],
      ],
      [
        new SessionServiceError("NOT_FOUND", "refused"),
        404,
        [sessionPath, agentPath],
      ],
      [
        new SessionServiceError("BACKEND_UNAVAILABLE", "refused"),
        503,
        [sessionPath, workspacePath, agentPath],
      ],
    ] as const) {
      const refuse = async () => {
        throw error;
      };
      const server = app({
        listSessionEgressAccesses: refuse,
        listWorkspaceEgressAccesses: refuse,
        listAgentEgressAccesses: refuse,
      });
      for (const at of paths) {
        const response = await server.request(at, { headers: owner });
        expect(response.status).toBe(status);
      }
    }
  });
});
