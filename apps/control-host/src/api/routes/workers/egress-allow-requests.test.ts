import { describe, expect, test } from "bun:test";
import {
  createEgressAllowRequestResponseSchema,
  type EgressAllowRequest,
  egressAllowRequestSchema,
  listAgentEgressAllowRequestsResponseSchema,
  listEgressAllowRequestsResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  returnOpenEgressAllowRequestsResponseSchema,
  TIME_ZONE_HEADER,
} from "@werft-ai/contracts";
import {
  type EgressAllowRequestService,
  SessionServiceError,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerEgressAllowRequestRoutes } from "./egress-allow-requests.ts";

const createApiApp = recordRouteErrors(
  "routes/workers/egress-allow-requests.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ID = crypto.randomUUID();
const headers = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};
const base = "/v1/workspace/egress-allow-requests";
const agentPath = `/v1/agents/${AGENT}/egress-allow-requests`;

const REQUEST: EgressAllowRequest = {
  id: ID,
  host: "api.example.com",
  port: 443,
  state: "open",
  agents: [
    {
      agent_id: AGENT,
      requested_by: null,
      note: null,
      first_denied_on: "2026-12-08",
      last_denied_on: "2026-12-08",
      recorded_denied_turns: 2,
      requested_at: "2026-12-08T00:06:00.000Z",
    },
  ],
  created_at: "2026-12-08T00:06:00.000Z",
  decided_by: null,
  decided_at: null,
  scope: null,
  reason: null,
  last_returned: null,
};

const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};
const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

const send = (
  service: Partial<EgressAllowRequestService>,
  method: string,
  path: string,
  body?: string,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerEgressAllowRequestRoutes(
        router,
        service as EgressAllowRequestService,
      ),
  }).request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });

async function expectCodes(
  call: (failing: () => Promise<never>) => Response | Promise<Response>,
  cases: readonly (readonly [
    ConstructorParameters<typeof SessionServiceError>[0],
    number,
  ])[],
) {
  for (const [code, status] of cases) {
    const response = await call(async () => fail(code));
    expect({ code, status: response.status }).toEqual({ code, status });
    expect((await errorOf(response)).code).toBe(code);
  }
  expect((await call(outage)).status).toBe(503);
}

/** A body past the request limit is 413 before anything parses it. */
const oversized = (method: string, path: string) =>
  send(
    {},
    method,
    path,
    JSON.stringify({ reason: "x".repeat(REQUEST_BODY_MAX_BYTES) }),
  );

describe("POST /v1/agents/{id}/egress-allow-requests", () => {
  const ask = JSON.stringify({ host: "api.example.com", port: 443 });

  test("201 for a new request, 200 when joined or already asked", async () => {
    const asked: unknown[] = [];
    for (const [outcome, status] of [
      ["created", 201],
      ["joined", 200],
      ["already_requested", 200],
    ] as const) {
      const response = await send(
        {
          create: async (_caller, agentId, body) => {
            asked.push([agentId, body]);
            return { outcome, request: REQUEST };
          },
        },
        "POST",
        agentPath,
        JSON.stringify({ host: "api.example.com", port: 443, note: "  why " }),
      );
      expect(response.status).toBe(status);
      expect(
        createEgressAllowRequestResponseSchema.parse(await response.json()),
      ).toEqual({ outcome, request: REQUEST });
    }
    expect(asked[0]).toEqual([
      AGENT,
      { host: "api.example.com", port: 443, note: "why" },
    ]);
  });

  test("a bad body or id never reaches the service; refusals keep their codes", async () => {
    for (const body of [
      "{}",
      "not json",
      JSON.stringify({ host: "api.example.com" }),
      JSON.stringify({ host: "", port: 443 }),
      JSON.stringify({ host: "api.example.com", port: 0 }),
      JSON.stringify({ host: "api.example.com", port: 443, scope: "agent" }),
      JSON.stringify({ host: "api.example.com", port: 443, note: "" }),
    ]) {
      expect([body, (await send({}, "POST", agentPath, body)).status]).toEqual([
        body,
        400,
      ]);
    }
    expect(
      (
        await send(
          {},
          "POST",
          "/v1/agents/not-a-uuid/egress-allow-requests",
          ask,
        )
      ).status,
    ).toBe(404);
    expect((await oversized("POST", agentPath)).status).toBe(413);
    await expectCodes(
      (failing) => send({ create: failing }, "POST", agentPath, ask),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["REVISION_CONFLICT", 409],
      ],
    );
  });
});

describe("GET /v1/agents/{id}/egress-allow-requests", () => {
  test("pages the agent's requests", async () => {
    const asked: unknown[] = [];
    const response = await send(
      {
        listOfAgent: async (_caller, agentId, query) => {
          asked.push([agentId, query]);
          return { items: [REQUEST], next_cursor: null };
        },
      },
      "GET",
      `${agentPath}?limit=10`,
    );
    expect(response.status).toBe(200);
    expect(
      listAgentEgressAllowRequestsResponseSchema.parse(await response.json()),
    ).toEqual({ items: [REQUEST], next_cursor: null });
    expect(asked).toEqual([[AGENT, { limit: 10 }]]);
  });

  test("refusals and a missing agent keep their codes", async () => {
    await expectCodes(
      (failing) => send({ listOfAgent: failing }, "GET", agentPath),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("GET /v1/workspace/egress-allow-requests", () => {
  test("the open ones by default, the closed ones when asked", async () => {
    const asked: unknown[] = [];
    for (const path of [base, `${base}?state=closed`]) {
      const response = await send(
        {
          list: async (_caller, query) => {
            asked.push(query.state);
            return { items: [REQUEST], next_cursor: null, open_count: 1 };
          },
        },
        "GET",
        path,
      );
      expect(response.status).toBe(200);
      expect(
        listEgressAllowRequestsResponseSchema.parse(await response.json()),
      ).toEqual({ items: [REQUEST], next_cursor: null, open_count: 1 });
    }
    expect(asked).toEqual(["open", "closed"]);
    expect((await send({}, "GET", `${base}?state=allowed`)).status).toBe(400);
  });

  test("the reader's time zone goes along; a name that is none does not", async () => {
    const asked: unknown[] = [];
    const app = createApiApp({
      registerRoutes: (router) =>
        registerEgressAllowRequestRoutes(router, {
          list: async (_caller: unknown, _query: unknown, reader: unknown) => {
            asked.push(reader);
            return { items: [], next_cursor: null, open_count: 0 };
          },
        } as unknown as EgressAllowRequestService),
    });
    for (const zone of ["Asia/Seoul", "Nowhere/None"]) {
      await app.request(base, {
        headers: { ...headers, [TIME_ZONE_HEADER]: zone },
      });
    }
    expect(asked).toEqual([{ timeZone: "Asia/Seoul" }, {}]);
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) => send({ list: failing }, "GET", base),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
      ],
    );
  });
});

describe("POST /v1/workspace/egress-allow-requests/{id}/decision", () => {
  const decision = `${base}/${ID}/decision`;
  const allow = JSON.stringify({ decision: "allow", scope: "workspace" });

  test("allow and return reach the service as sent", async () => {
    const asked: unknown[] = [];
    for (const body of [
      { decision: "allow", scope: "agent", acknowledge_private: true },
      { decision: "return", reason: "Use the mirror" },
    ]) {
      const response = await send(
        {
          decide: async (_caller, id, sent) => {
            asked.push([id, sent]);
            return REQUEST;
          },
        },
        "POST",
        decision,
        JSON.stringify(body),
      );
      expect(response.status).toBe(200);
      expect(egressAllowRequestSchema.parse(await response.json())).toEqual(
        REQUEST,
      );
    }
    expect(asked).toEqual([
      [ID, { decision: "allow", scope: "agent", acknowledge_private: true }],
      [ID, { decision: "return", reason: "Use the mirror" }],
    ]);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of [
      "{}",
      JSON.stringify({ decision: "allow" }),
      JSON.stringify({ decision: "allow", scope: "everyone" }),
      JSON.stringify({ decision: "return" }),
      JSON.stringify({ decision: "return", reason: "" }),
      JSON.stringify({ decision: "deny", reason: "no" }),
    ]) {
      expect([body, (await send({}, "POST", decision, body)).status]).toEqual([
        body,
        400,
      ]);
    }
    expect((await oversized("POST", decision)).status).toBe(413);
    await expectCodes(
      (failing) => send({ decide: failing }, "POST", decision, allow),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["REVISION_CONFLICT", 409],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("POST /v1/workspace/egress-allow-requests/return-open", () => {
  const path = `${base}/return-open`;

  test("answers how many it returned", async () => {
    let reason: unknown;
    const response = await send(
      {
        returnOpen: async (_caller, sent) => {
          reason = sent;
          return { returned: 3 };
        },
      },
      "POST",
      path,
      JSON.stringify({ reason: "Not now" }),
    );
    expect(response.status).toBe(200);
    expect(
      returnOpenEgressAllowRequestsResponseSchema.parse(await response.json()),
    ).toEqual({ returned: 3 });
    expect(reason).toBe("Not now");
    expect((await send({}, "POST", path, "{}")).status).toBe(400);
    expect((await oversized("POST", path)).status).toBe(413);
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send(
          { returnOpen: failing },
          "POST",
          path,
          JSON.stringify({ reason: "x" }),
        ),
      [["FORBIDDEN", 403]],
    );
  });
});
