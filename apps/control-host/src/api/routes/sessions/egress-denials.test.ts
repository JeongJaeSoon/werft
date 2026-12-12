import { describe, expect, test } from "bun:test";
import {
  listEgressDenialSummariesResponseSchema,
  listSessionEgressDenialsResponseSchema,
} from "@werft-ai/contracts";
import {
  type EgressDenialReadService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSessionEgressDenialRoutes } from "./egress-denials.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/egress-denials.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/sessions/${SESSION}/egress-denials`;

const PAGE = {
  items: [
    {
      turn_id: "2",
      host: "api.example.com",
      port: 443,
      created_at: "2026-12-08T09:12:44.000Z",
    },
  ],
  next_cursor: null,
};

const unused = async (): Promise<never> => {
  throw new Error("not this route");
};

function app(
  listSessionEgressDenials: EgressDenialReadService["listSessionEgressDenials"],
  more: Partial<EgressDenialReadService> = {},
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSessionEgressDenialRoutes(router, {
        listSessionEgressDenials,
        listWorkspaceEgressDenials: unused,
        listAgentEgressDenials: unused,
        ...more,
      }),
  });
}

const AGENT = crypto.randomUUID();
const SUMMARIES = {
  items: [
    {
      agent_id: AGENT,
      host: "api.example.com",
      port: 443,
      first_denied_at: "2026-12-08T09:12:44.000Z",
      last_denied_at: "2026-12-11T02:40:05.000Z",
      denied_turns: 3,
    },
  ],
  next_cursor: null,
};

describe("GET /v1/sessions/{id}/egress-denials", () => {
  test("answers the service's page for the session in the path", async () => {
    const asked: unknown[] = [];
    const response = await app(async (_caller, sessionId, query) => {
      asked.push([sessionId, query]);
      return PAGE;
    }).request(`${path}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(
      listSessionEgressDenialsResponseSchema.parse(await response.json()),
    ).toEqual(PAGE);
    expect(asked).toEqual([[SESSION, { cursor: "abc", limit: 2 }]]);
  });

  test("a limit out of range is 400 and asks no service", async () => {
    let called = false;
    const server = app(async () => {
      called = true;
      return PAGE;
    });
    for (const query of ["limit=0", "limit=101", "limit=x"]) {
      const response = await server.request(`${path}?${query}`, {
        headers: owner,
      });
      expect(response.status).toBe(400);
    }
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: a cursor, permission, missing session, store down", async () => {
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      [new SessionServiceError("FORBIDDEN", "refused"), 403],
      [new SessionServiceError("NOT_FOUND", "refused"), 404],
      [new SessionServiceError("BACKEND_UNAVAILABLE", "refused"), 503],
    ] as const) {
      const response = await app(async () => {
        throw error;
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/workspace/egress-denials and GET /v1/agents/{id}/egress-denials", () => {
  const workspacePath = "/v1/workspace/egress-denials";
  const agentPath = `/v1/agents/${AGENT}/egress-denials`;

  test("answer the service's lines, the agent's for the agent in the path", async () => {
    const asked: unknown[] = [];
    const server = app(unused, {
      listWorkspaceEgressDenials: async (_caller, query) => {
        asked.push(["workspace", query]);
        return SUMMARIES;
      },
      listAgentEgressDenials: async (_caller, agentId, query) => {
        asked.push([agentId, query]);
        return SUMMARIES;
      },
    });
    for (const at of [
      `${workspacePath}?limit=2&cursor=abc`,
      `${agentPath}?limit=2&cursor=abc`,
    ]) {
      const response = await server.request(at, { headers: owner });
      expect(response.status).toBe(200);
      expect(
        listEgressDenialSummariesResponseSchema.parse(await response.json()),
      ).toEqual(SUMMARIES);
    }
    expect(asked).toEqual([
      ["workspace", { cursor: "abc", limit: 2 }],
      [AGENT, { cursor: "abc", limit: 2 }],
    ]);
  });

  test("a limit out of range is 400, an agent id that is no UUID 404, and neither asks the service", async () => {
    let called = false;
    const answer = async () => {
      called = true;
      return SUMMARIES;
    };
    const server = app(unused, {
      listWorkspaceEgressDenials: answer,
      listAgentEgressDenials: answer,
    });
    for (const [at, status] of [
      [`${workspacePath}?limit=0`, 400],
      [`${workspacePath}?limit=101`, 400],
      [`${agentPath}?limit=x`, 400],
      ["/v1/agents/not-a-uuid/egress-denials", 404],
    ] as const) {
      const response = await server.request(at, { headers: owner });
      expect({ at, status: response.status }).toEqual({ at, status });
    }
    expect(called).toBe(false);
  });

  test("keep the service's refusals: a cursor, permission, missing agent, store down", async () => {
    for (const [error, status, paths] of [
      [new InvalidCursorError(), 400, [workspacePath, agentPath]],
      [
        new SessionServiceError("FORBIDDEN", "refused"),
        403,
        [workspacePath, agentPath],
      ],
      [new SessionServiceError("NOT_FOUND", "refused"), 404, [agentPath]],
      [
        new SessionServiceError("BACKEND_UNAVAILABLE", "refused"),
        503,
        [workspacePath, agentPath],
      ],
    ] as const) {
      const refuse = async () => {
        throw error;
      };
      const server = app(unused, {
        listWorkspaceEgressDenials: refuse,
        listAgentEgressDenials: refuse,
      });
      for (const at of paths) {
        const response = await server.request(at, { headers: owner });
        expect(response.status).toBe(status);
      }
    }
  });
});
