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
  connections: 4,
  bytes_sent: 10,
  bytes_received: 20,
};
const SESSION_PAGE = {
  items: [
    {
      ...LINE,
      first_allowed_at: "2026-12-08T09:12:44.000Z",
      last_at: "2026-12-11T02:40:05.000Z",
      turn_id: "2",
    },
  ],
  next_cursor: null,
};
const SUMMARY_PAGE = {
  items: [
    {
      ...LINE,
      first_on: "2026-12-08",
      last_on: "2026-12-11",
      agent_id: AGENT,
      turns: 3,
    },
  ],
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
        listWorkspaceEgressRequests: unused,
        listAgentEgressRequests: unused,
        exportEgressRequests: () => {
          throw new Error("not this route");
        },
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

  test("the request lists take their filters, keep the service's refusals and refuse a level that is none", async () => {
    const asked: unknown[] = [];
    const answered = { items: [], next_cursor: null };
    const listed = app({
      listWorkspaceEgressRequests: async (_caller, query) => {
        asked.push(query);
        return answered;
      },
      listAgentEgressRequests: async (_caller, agentId, query) => {
        asked.push([agentId, query]);
        return answered;
      },
    });
    const workspace = "/v1/workspace/egress-requests";
    const agent = `/v1/agents/${AGENT}/egress-requests`;
    for (const path of [workspace, agent]) {
      const response = await listed.request(
        `${path}?key_level=none&requester_id=person&limit=2`,
        { headers: owner },
      );
      expect(response.status).toBe(200);
      const bad = await listed.request(`${path}?key_level=person`, {
        headers: owner,
      });
      expect(bad.status).toBe(400);
    }
    const query = { key_level: "none", requester_id: "person", limit: 2 };
    expect(asked).toEqual([query, [AGENT, query]]);
    for (const [error, status, paths] of [
      [
        new SessionServiceError("FORBIDDEN", "refused"),
        403,
        [workspace, agent],
      ],
      [new SessionServiceError("NOT_FOUND", "refused"), 404, [agent]],
      [
        new SessionServiceError("BACKEND_UNAVAILABLE", "refused"),
        503,
        [workspace, agent],
      ],
    ] as const) {
      const refuse = async () => {
        throw error;
      };
      const server = app({
        listWorkspaceEgressRequests: refuse,
        listAgentEgressRequests: refuse,
      });
      for (const at of paths) {
        const response = await server.request(at, { headers: owner });
        expect(response.status).toBe(status);
      }
    }
  });

  test("[보안] a file holds the lines in the asked language, no part of a path's query and no text a spreadsheet runs", async () => {
    const asked: unknown[] = [];
    const LINE = {
      id: crypto.randomUUID(),
      agent_id: AGENT,
      agent_name: "=HYPERLINK(1)",
      session_id: SESSION,
      turn_id: "1",
      requester_kind: "user",
      requester_id: "person",
      requester_name: "Kim, Minji",
      connection_id: crypto.randomUUID(),
      connection_name: "METRICS_TOKEN",
      identity: null,
      key_level: "agent" as const,
      key_version: 1,
      method: "GET",
      host: "metrics.example.com",
      port: 443,
      path: "/v1/query?marker-name=***",
      path_truncated: false,
      allowed_at: "2026-12-11T02:40:05.000Z",
      ended_at: "2026-12-11T02:40:06.000Z",
      status: 200,
      bytes_sent: 4,
      bytes_received: 9,
      end_reason: "done" as const,
    };
    const server = app({
      exportEgressRequests: async function* (_caller, agentId, query) {
        asked.push([agentId, query]);
        yield [LINE];
        const unnamed = { agent_name: null, status: null, end_reason: null };
        yield [{ ...LINE, ...unnamed, recheck_of: crypto.randomUUID() }];
      },
    });
    for (const base of ["/v1/workspace", `/v1/agents/${AGENT}`]) {
      const response = await server.request(
        `${base}/egress-requests/file?key_level=agent&language=ko`,
        { headers: owner },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe(
        "text/csv; charset=utf-8",
      );
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      const [heading, first, second, ...rest] = new TextDecoder("utf-8", {
        ignoreBOM: true,
      })
        .decode(await response.arrayBuffer())
        .split("\r\n");
      expect(heading).toStartWith("\u{feff}보낸 시각 (UTC),에이전트,비밀 값");
      expect(first).toBe(
        `2026-12-11 02:40:05,'=HYPERLINK(1),METRICS_TOKEN,에이전트,GET,metrics.example.com:443,/v1/query,200,끝남,4,9,"Kim, Minji",${SESSION},`,
      );
      expect(second).toContain(`,${AGENT},`);
      expect(second).toEndWith(`,${SESSION},다시 확인한 같은 요청`);
      expect(rest).toEqual([""]);
      for (const query of ["?limit=5", "?cursor=abc", "?key_level=person"]) {
        const bad = await server.request(
          `${base}/egress-requests/file${query}`,
          { headers: owner },
        );
        expect(bad.status).toBe(400);
      }
    }
    expect(asked).toEqual([
      [null, { key_level: "agent" }],
      [AGENT, { key_level: "agent" }],
    ]);
    for (const [code, status, bases] of [
      ["FORBIDDEN", 403, ["/v1/workspace", `/v1/agents/${AGENT}`]],
      ["NOT_FOUND", 404, [`/v1/agents/${AGENT}`]],
      ["BACKEND_UNAVAILABLE", 503, ["/v1/workspace", `/v1/agents/${AGENT}`]],
    ] as const) {
      const refusing = app({
        // biome-ignore lint/correctness/useYield: it refuses before its first chunk.
        exportEgressRequests: async function* () {
          throw new SessionServiceError(code, "refused");
        },
      });
      for (const base of bases) {
        const response = await refusing.request(
          `${base}/egress-requests/file`,
          { headers: owner },
        );
        expect(response.status).toBe(status);
      }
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
