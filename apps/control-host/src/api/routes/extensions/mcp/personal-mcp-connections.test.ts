import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  disconnectPersonalMcpConnectionResponseSchema,
  type PersonalMcpConnection,
  personalMcpConnectionListSchema,
  personalMcpConnectionSchema,
  REQUEST_BODY_MAX_BYTES,
  startWorkspaceMcpOAuthResponseSchema,
} from "@werft-ai/contracts";
import {
  SessionServiceError,
  type WorkspaceMcpService,
} from "@werft-ai/platform";
import { errorOf } from "../../../../testing/api-error.ts";
import { recordRouteErrors } from "../../../route-error-coverage.ts";
import { bearerFor } from "../../../test-support/bearer.ts";
import { registerPersonalMcpConnectionRoutes } from "./personal-mcp-connections.ts";

const createApiApp = recordRouteErrors(
  "routes/extensions/mcp/personal-mcp-connections.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const SERVER_ID = "019a0000-0000-7000-8000-00000000c0a1";
const headers = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};
const base = "/v1/linked-accounts/mcp-servers";
const one = `${base}/${SERVER_ID}`;

const CONNECTION: PersonalMcpConnection = {
  server_id: SERVER_ID,
  name: "tracker",
  accepted_auth_kinds: ["oauth", "bearer"],
  connection: {
    state: "active",
    auth_kind: "oauth",
    reauth_reason: null,
    connected_at: "2026-11-15T00:00:00.000Z",
    granted_scope: "read:issues",
    access_expires_at: "2026-11-15T01:00:00.000Z",
  },
  bearer_last4: null,
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );
const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};

const send = async (
  service: Partial<WorkspaceMcpService>,
  method: string,
  path: string,
  body?: string,
): Promise<Response> =>
  createApiApp({
    registerRoutes: (router) =>
      registerPersonalMcpConnectionRoutes(
        router,
        service as WorkspaceMcpService,
      ),
  }).request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });

const huge = (field: string) =>
  JSON.stringify({ [field]: "x".repeat(REQUEST_BODY_MAX_BYTES) });

async function expectCodes(
  call: (failing: () => Promise<never>) => Promise<Response>,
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

describe("GET /v1/linked-accounts/mcp-servers", () => {
  test("lists the caller's own connections", async () => {
    const response = await send(
      { listPersonal: async () => ({ items: [CONNECTION] }) },
      "GET",
      base,
    );
    expect(response.status).toBe(200);
    expect(
      personalMcpConnectionListSchema.parse(await response.json()).items,
    ).toEqual([CONNECTION]);
  });

  test("a key is refused", async () => {
    const response = await send(
      { listPersonal: async () => fail("FORBIDDEN") },
      "GET",
      base,
    );
    expect(response.status).toBe(403);
  });
});

describe("PUT /v1/linked-accounts/mcp-servers/{id}/token", () => {
  test("hands the caller's token to the service and never answers it", async () => {
    const value = randomBytes(18).toString("base64url");
    let asked: unknown;
    const response = await send(
      {
        putPersonalBearerToken: async (_caller, id, body) => {
          asked = [id, body];
          return {
            ...CONNECTION,
            connection: { ...CONNECTION.connection, auth_kind: "bearer" },
            bearer_last4: "abcd",
          };
        },
      },
      "PUT",
      `${one}/token`,
      JSON.stringify({ token: value }),
    );
    expect(response.status).toBe(200);
    expect(asked).toEqual([SERVER_ID, { token: value }]);
    const text = await response.text();
    expect(text).not.toContain(value);
    expect(
      personalMcpConnectionSchema.parse(JSON.parse(text)).connection.auth_kind,
    ).toBe("bearer");
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of ["{}", JSON.stringify({ token: "short" })]) {
      expect((await send({}, "PUT", `${one}/token`, body)).status).toBe(400);
    }
    expect((await send({}, "PUT", `${one}/token`, huge("token"))).status).toBe(
      413,
    );
    await expectCodes(
      (failing) =>
        send(
          { putPersonalBearerToken: failing },
          "PUT",
          `${one}/token`,
          JSON.stringify({ token: randomBytes(18).toString("base64url") }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("POST /v1/linked-accounts/mcp-servers/{id}/oauth/start", () => {
  test("answers where to send the browser", async () => {
    const response = await send(
      {
        startPersonalOAuth: async () => ({
          authorization_url: "https://auth.example.com/authorize?x=1",
          expires_at: "2026-11-15T00:10:00.000Z",
        }),
      },
      "POST",
      `${one}/oauth/start`,
    );
    expect(response.status).toBe(200);
    expect(
      startWorkspaceMcpOAuthResponseSchema.parse(await response.json())
        .authorization_url,
    ).toBe("https://auth.example.com/authorize?x=1");
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send({ startPersonalOAuth: failing }, "POST", `${one}/oauth/start`),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("POST /v1/linked-accounts/mcp-servers/{id}/oauth/complete", () => {
  const BODY = JSON.stringify({
    code: "example-code",
    state: "example-state",
    iss: "https://auth.example.com",
  });

  test("hands what the callback read to the service", async () => {
    let asked: unknown;
    const response = await send(
      {
        completePersonalOAuth: async (_caller, id, body) => {
          asked = [id, body];
          return CONNECTION;
        },
      },
      "POST",
      `${one}/oauth/complete`,
      BODY,
    );
    expect(response.status).toBe(200);
    expect(asked).toEqual([SERVER_ID, JSON.parse(BODY)]);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of ["{}", JSON.stringify({ code: "c" })]) {
      expect(
        (await send({}, "POST", `${one}/oauth/complete`, body)).status,
      ).toBe(400);
    }
    expect(
      (await send({}, "POST", `${one}/oauth/complete`, huge("code"))).status,
    ).toBe(413);
    await expectCodes(
      (failing) =>
        send(
          { completePersonalOAuth: failing },
          "POST",
          `${one}/oauth/complete`,
          BODY,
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

describe("POST /v1/linked-accounts/mcp-servers/{id}/tools/refresh", () => {
  test("answers the caller's connection with how many tools it now has", async () => {
    let asked: unknown;
    const response = await send(
      {
        refreshPersonalTools: async (_caller, id) => {
          asked = id;
          return { ...CONNECTION, tool_count: 3 };
        },
      },
      "POST",
      `${one}/tools/refresh`,
    );
    expect(response.status).toBe(200);
    expect(asked).toBe(SERVER_ID);
    expect(
      personalMcpConnectionSchema.parse(await response.json()).tool_count,
    ).toBe(3);
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send({ refreshPersonalTools: failing }, "POST", `${one}/tools/refresh`),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("POST /v1/linked-accounts/mcp-servers/{id}/tools/turn-on", () => {
  const turnOn = `${one}/tools/turn-on`;
  const tools = ["create_issue"];

  test("hands the named tools to the service and answers what is still off", async () => {
    let asked: unknown;
    const tools_off = [
      { name: "tidy", reason: "now_writes" as const, can_turn_on: false },
    ];
    const response = await send(
      {
        turnOnPersonalTools: async (_caller, id, body) => {
          asked = [id, body];
          return { ...CONNECTION, tools_off };
        },
      },
      "POST",
      turnOn,
      JSON.stringify({ tools }),
    );
    expect(response.status).toBe(200);
    expect(asked).toEqual([SERVER_ID, { tools }]);
    expect(
      personalMcpConnectionSchema.parse(await response.json()).tools_off,
    ).toEqual(tools_off);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    const service = {
      turnOnPersonalTools: async () => {
        throw new Error("reached");
      },
    };
    for (const body of [
      "{}",
      JSON.stringify({ tools: [] }),
      JSON.stringify({ tools: [""] }),
      JSON.stringify({ tools, tool_default: "allow_all" }),
    ]) {
      expect((await send(service, "POST", turnOn, body)).status).toBe(400);
    }
    expect((await send(service, "POST", turnOn, huge("tools"))).status).toBe(
      413,
    );
    await expectCodes(
      (failing) =>
        send(
          { turnOnPersonalTools: failing },
          "POST",
          turnOn,
          JSON.stringify({ tools }),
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

describe("POST /v1/linked-accounts/mcp-servers/{id}/disconnect", () => {
  test("answers the caller's connection and the revocation", async () => {
    const response = await send(
      {
        disconnectPersonal: async () => ({
          connection: CONNECTION,
          revoked: null,
        }),
      },
      "POST",
      `${one}/disconnect`,
    );
    expect(response.status).toBe(200);
    expect(
      disconnectPersonalMcpConnectionResponseSchema.parse(await response.json())
        .revoked,
    ).toBeNull();
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send({ disconnectPersonal: failing }, "POST", `${one}/disconnect`),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});
