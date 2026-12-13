import { describe, expect, test } from "bun:test";
import {
  deleteEgressDestinationResponseSchema,
  type EgressDestination,
  egressDestinationListSchema,
  egressDestinationSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type EgressDestinationService,
  SessionServiceError,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerEgressDestinationRoutes } from "./egress-destinations.ts";

const createApiApp = recordRouteErrors(
  "routes/workers/egress-destinations.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const ID = crypto.randomUUID();
const headers = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};
const base = "/v1/workspace/egress-destinations";

const ROW: EgressDestination = {
  id: ID,
  agent_id: null,
  host: "api.example.com",
  port: 443,
  network: "public",
  created_by: null,
  created_at: "2026-12-08T00:00:00.000Z",
};

const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};
const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

const send = (
  service: Partial<EgressDestinationService>,
  method: string,
  path: string,
  body?: string,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerEgressDestinationRoutes(
        router,
        service as EgressDestinationService,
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

describe("GET /v1/workspace/egress-destinations", () => {
  test("lists the rows", async () => {
    const response = await send(
      { list: async () => ({ items: [ROW] }) },
      "GET",
      base,
    );
    expect(response.status).toBe(200);
    expect(
      egressDestinationListSchema.parse(await response.json()).items,
    ).toEqual([ROW]);
  });

  test("a refusal and an outage", async () => {
    await expectCodes(
      (failing) => send({ list: failing }, "GET", base),
      [["FORBIDDEN", 403]],
    );
  });
});

describe("GET /v1/agents/{id}/egress-destinations", () => {
  const AGENT = crypto.randomUUID();
  const agentPath = `/v1/agents/${AGENT}/egress-destinations`;

  test("lists the rows that apply to the agent in the path", async () => {
    const asked: string[] = [];
    const response = await send(
      {
        listOfAgent: async (_caller, agentId) => {
          asked.push(agentId);
          return { items: [ROW] };
        },
      },
      "GET",
      agentPath,
    );
    expect(response.status).toBe(200);
    expect(
      egressDestinationListSchema.parse(await response.json()).items,
    ).toEqual([ROW]);
    expect(asked).toEqual([AGENT]);
  });

  test("an id that is no UUID is 404 and never reaches the service", async () => {
    let called = false;
    const response = await send(
      {
        listOfAgent: async () => {
          called = true;
          return { items: [] };
        },
      },
      "GET",
      "/v1/agents/not-a-uuid/egress-destinations",
    );
    expect(response.status).toBe(404);
    expect(called).toBe(false);
  });

  test("a refusal, a missing agent and an outage", async () => {
    await expectCodes(
      (failing) => send({ listOfAgent: failing }, "GET", agentPath),
      [
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("POST /v1/workspace/egress-destinations", () => {
  test("201 for a new row, 200 for the one already there", async () => {
    const asked: unknown[] = [];
    for (const [created, status] of [
      [true, 201],
      [false, 200],
    ] as const) {
      const response = await send(
        {
          add: async (_caller, body) => {
            asked.push(body);
            return { destination: ROW, created };
          },
        },
        "POST",
        base,
        JSON.stringify({ host: "api.example.com", acknowledge_private: true }),
      );
      expect(response.status).toBe(status);
      expect(egressDestinationSchema.parse(await response.json())).toEqual(ROW);
    }
    expect(asked[0]).toEqual({
      host: "api.example.com",
      acknowledge_private: true,
    });
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of [
      "{}",
      "not json",
      JSON.stringify({ host: "" }),
      JSON.stringify({ host: "api.example.com", port: 0 }),
      JSON.stringify({ host: "api.example.com", port: 65536 }),
      JSON.stringify({ host: "api.example.com", agent_id: "agent-a" }),
      JSON.stringify({ host: "api.example.com", scope: "all" }),
      JSON.stringify({ host: `api.example.com${String.fromCharCode(0)}` }),
    ]) {
      expect([body, (await send({}, "POST", base, body)).status]).toEqual([
        body,
        400,
      ]);
    }
    expect(
      (
        await send(
          {},
          "POST",
          base,
          JSON.stringify({ host: "x".repeat(REQUEST_BODY_MAX_BYTES) }),
        )
      ).status,
    ).toBe(413);
    await expectCodes(
      (failing) =>
        send(
          { add: failing },
          "POST",
          base,
          JSON.stringify({ host: "api.example.com" }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("DELETE /v1/workspace/egress-destinations/{id}", () => {
  test("answers the id that is gone", async () => {
    let asked: unknown;
    const response = await send(
      {
        remove: async (_caller, id) => {
          asked = id;
          return { id, deleted: true };
        },
      },
      "DELETE",
      `${base}/${ID}`,
    );
    expect(response.status).toBe(200);
    expect(asked).toBe(ID);
    expect(
      deleteEgressDestinationResponseSchema.parse(await response.json()),
    ).toEqual({ id: ID, deleted: true });
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) => send({ remove: failing }, "DELETE", `${base}/${ID}`),
      [
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});
