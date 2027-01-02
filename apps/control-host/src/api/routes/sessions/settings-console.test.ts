import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  discoverConnectionModelsResponseSchema,
  listSettingsConnectionsResponseSchema,
  listSettingsModelPricesResponseSchema,
  settingsChangeResponseSchema,
  settingsConnectionImpactResponseSchema,
} from "@werft-ai/contracts";
import {
  SessionServiceError,
  type SettingsConsoleService,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerSettingsConsoleRoutes } from "./installation-settings.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/settings-console.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const BASE = "/v1/installation/settings";
const CHANGED = {
  id: "console",
  receipt_id: "019a0000-0000-7000-8000-0000000000f3",
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );
const refusing = (code: string) => async () => {
  throw new SessionServiceError(code as never, "no", undefined, {
    reason_code: "role",
  });
};

function request(
  settings: Partial<SettingsConsoleService>,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSettingsConsoleRoutes(router, settings as SettingsConsoleService),
  }).request(path, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

type Method = keyof SettingsConsoleService;

// `GET /repositories` and `/repositories/{id}/credential` are back for a
// repository naming its own GitHub App only. The installation
// catalog MCP is retired, its routes with it.
describe("removed URL repository and catalog MCP routes", () => {
  for (const [method, suffix] of [
    ["POST", "/repositories"],
    ["PATCH", "/repositories/legacy"],
    ["POST", "/repositories/legacy/disable"],
    ["GET", "/mcp-servers"],
    ["POST", "/mcp-servers"],
    ["PATCH", "/mcp-servers/docs"],
    ["POST", "/mcp-servers/docs/credential"],
    ["POST", "/mcp-servers/docs/disable"],
  ] as const) {
    test(`${method} ${suffix} is not registered`, async () => {
      const response = await request({}, method, `${BASE}${suffix}`, {});
      expect(response.status).toBe(404);
    });
  }
});

/** Every write route: its service method, a valid body, and a refused one. */
const WRITES: ReadonlyArray<{
  method: "POST" | "PATCH";
  path: string;
  service: Method;
  body?: unknown;
  invalid?: unknown;
  status: 200 | 201;
  /** The service gets the kind or id the path names. */
  args: unknown[];
}> = [
  {
    method: "POST",
    path: `${BASE}/connections`,
    service: "createConnection",
    body: {
      id: "console",
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth_kind: "api_key",
      value: "example-key",
    },
    invalid: { id: "Console!", kind: "anthropic" },
    status: 201,
    args: [],
  },
  {
    method: "POST",
    path: `${BASE}/connections/console/credential`,
    service: "setCredential",
    body: { value: "example-key" },
    invalid: { value: "" },
    status: 200,
    args: ["connection", "console", "example-key"],
  },
  {
    method: "POST",
    path: `${BASE}/connections/console/disable`,
    service: "disable",
    status: 200,
    args: ["connection", "console"],
  },
  {
    method: "POST",
    path: `${BASE}/repositories/console/credential`,
    service: "setCredential",
    body: { value: "example-key" },
    invalid: { value: "" },
    status: 200,
    args: ["repository", "console", "example-key"],
  },
  {
    method: "POST",
    path: `${BASE}/connections/console/enable`,
    service: "enableConnection",
    status: 200,
    args: ["console"],
  },
  {
    method: "POST",
    path: `${BASE}/connections/console/retry`,
    service: "retryConnection",
    status: 200,
    args: ["console"],
  },
  {
    method: "POST",
    path: `${BASE}/connections/console/models`,
    service: "setConnectionModels",
    body: { models: ["claude-sonnet-5"] },
    invalid: { models: [""] },
    status: 200,
    args: ["console", { models: ["claude-sonnet-5"] }],
  },
  {
    method: "POST",
    path: `${BASE}/connections/console/model-billing`,
    service: "setConnectionModelBilling",
    body: { model: "claude-sonnet-5", billing: "none" },
    invalid: { model: "claude-sonnet-5", billing: "free" },
    status: 200,
    args: ["console", { model: "claude-sonnet-5", billing: "none" }],
  },
];

describe("GET /v1/installation/settings/{kind}", () => {
  test("answers the list, and every refusal maps to its status", async () => {
    const listed = await request(
      {
        listConnections: async () => ({
          items: [
            {
              id: "fake",
              origin: "import",
              state: "active",
              kind: "anthropic",
              endpoint: "http://fake-model:8080",
              billing: "none",
              auth_kind: "api_key",
              models: ["claude-sonnet-5"],
              credential: { source: "stored", last4: null },
              created_at: "2026-11-04T03:00:00.000Z",
              disabled_at: null,
            },
          ],
          credential_hosts: null,
          endpoint_defaults: { anthropic: "https://api.anthropic.com" },
        }),
      },
      "GET",
      `${BASE}/connections`,
    );
    expect(listed.status).toBe(200);
    expect(
      listSettingsConnectionsResponseSchema.parse(await listed.json()).items,
    ).toHaveLength(1);
    const repositories = await request(
      { listRepositories: async () => ({ items: [] }) },
      "GET",
      `${BASE}/repositories`,
    );
    expect([repositories.status, await repositories.json()]).toEqual([
      200,
      { items: [] },
    ]);
    for (const [service, segment] of [
      ["listConnections", "connections"],
      ["listRepositories", "repositories"],
    ] as const) {
      const path = `${BASE}/${segment}`;
      expect(
        (await request({ [service]: refusing("FORBIDDEN") }, "GET", path))
          .status,
      ).toBe(403);
      expect((await request({ [service]: outage }, "GET", path)).status).toBe(
        503,
      );
    }
  });
});

describe("GET /v1/installation/settings/model-prices", () => {
  const path = `${BASE}/model-prices`;
  const PRICES = {
    items: [
      {
        model: "claude-x",
        input: 2,
        output: 10,
        cache_read: null,
        cache_write: null,
        cache_write_long: null,
        operator_connection: null,
        long_context: [],
        speeds: {},
        us_multiplier: null,
        max_prompt_tokens: null,
      },
    ],
    web_search_usd: 0.01,
  };

  test("answers the service's price list", async () => {
    const response = await request(
      { listModelPrices: async () => PRICES },
      "GET",
      path,
    );
    expect(response.status).toBe(200);
    expect(
      listSettingsModelPricesResponseSchema.parse(await response.json()),
    ).toEqual(PRICES);
  });

  test("a refusal is a 403 and a store outage a 503", async () => {
    const refused = await request(
      { listModelPrices: refusing("FORBIDDEN") },
      "GET",
      path,
    );
    expect(refused.status).toBe(403);
    const down = await request({ listModelPrices: outage }, "GET", path);
    expect(down.status).toBe(503);
  });
});

describe("GET /v1/installation/settings/connections/{id}/impact", () => {
  const path = `${BASE}/connections/console/impact`;
  const IMPACT = {
    id: "console",
    agent_count: 3,
    session_count: 1,
    judge_used: false,
  };

  test("asks the service for the id in the path and answers its counts", async () => {
    const asked: unknown[][] = [];
    const response = await request(
      {
        connectionImpact: async (_caller, id) => {
          asked.push([id]);
          return IMPACT;
        },
      },
      "GET",
      path,
    );
    expect(response.status).toBe(200);
    expect(
      settingsConnectionImpactResponseSchema.parse(await response.json()),
    ).toEqual(IMPACT);
    expect(asked).toEqual([["console"]]);
  });

  test("every refusal maps to its status", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
    ] as const) {
      const response = await request(
        { connectionImpact: refusing(code) },
        "GET",
        path,
      );
      expect(response.status).toBe(status);
      apiErrorResponseSchema.parse(await response.json());
    }
    expect(
      (await request({ connectionImpact: outage }, "GET", path)).status,
    ).toBe(503);
  });
});

describe("POST /v1/installation/settings/connections/{id}/models/discover", () => {
  const path = `${BASE}/connections/console/models/discover`;
  const LISTED = {
    models: [
      {
        id: "claude-sonnet-5",
        display_name: "Claude Sonnet 5",
        selected: true,
      },
    ],
    missing: ["claude-retired-4"],
    skipped: 0,
    truncated: false,
  };

  test("asks the service for the id in the path and answers its list", async () => {
    const asked: unknown[][] = [];
    const response = await request(
      {
        discoverConnectionModels: async (_caller, id) => {
          asked.push([id]);
          return LISTED;
        },
      },
      "POST",
      path,
    );
    expect(response.status).toBe(200);
    expect(
      discoverConnectionModelsResponseSchema.parse(await response.json()),
    ).toEqual(LISTED);
    expect(asked).toEqual([["console"]]);
  });

  test("every refusal maps to its status with its reason", async () => {
    for (const [code, status, reason] of [
      ["BAD_REQUEST", 400, "url_insecure"],
      ["FORBIDDEN", 403, "role"],
      ["NOT_FOUND", 404, undefined],
      ["REVISION_CONFLICT", 409, "disabled"],
      ["BACKEND_UNAVAILABLE", 503, "provider_unreachable"],
    ] as const) {
      const response = await request(
        {
          discoverConnectionModels: async () => {
            throw new SessionServiceError(
              code,
              "no",
              undefined,
              reason === undefined ? undefined : { reason_code: reason },
            );
          },
        },
        "POST",
        path,
      );
      expect(response.status).toBe(status);
      const body = apiErrorResponseSchema.parse(await response.json());
      expect(body.error.code).toBe(code);
      if (reason !== undefined) {
        expect(body.error.details).toEqual({ reason_code: reason });
      }
    }
    expect(
      (await request({ discoverConnectionModels: outage }, "POST", path))
        .status,
    ).toBe(503);
  });
});

describe("settings console writes", () => {
  // Saving the list without them would answer as if the series were stored.
  test("a models save that still names model_families is refused, a null one too, and reaches no service", async () => {
    const path = `${BASE}/connections/console/models`;
    for (const model_families of [
      { "claude-sonnet-5": { family: "sonnet", rank: 5 } },
      null,
    ]) {
      const refused = await request({}, "POST", path, {
        models: ["claude-sonnet-5"],
        model_families,
      });
      expect(refused.status).toBe(400);
    }
  });

  test("a model billing save answers the warning of the priced models it made cost nothing", async () => {
    const warned = {
      ...CHANGED,
      warning: "paid_model_zeroed",
      zeroed_models: ["claude-sonnet-5"],
    };
    const answered = await request(
      { setConnectionModelBilling: async () => warned as never },
      "POST",
      `${BASE}/connections/console/model-billing`,
      { model: "claude-sonnet-5", billing: "none" },
    );
    expect(answered.status).toBe(200);
    expect(settingsChangeResponseSchema.parse(await answered.json())).toEqual(
      warned as never,
    );
  });

  test("a model billing save passes the operator's rates on, and a rate out of range is 400 naming the range, the service never asked", async () => {
    const asked: unknown[][] = [];
    const service = {
      setConnectionModelBilling: async (
        _caller: unknown,
        ...args: unknown[]
      ) => {
        asked.push(args);
        return CHANGED;
      },
    };
    const path = `${BASE}/connections/console/model-billing`;
    const rates = { input: "1.5", output: "6" };
    const saved = await request(service, "POST", path, {
      model: "deepseek-chat",
      billing: "per_token",
      rates,
    });
    expect(saved.status).toBe(200);
    expect(asked).toEqual([
      ["console", { model: "deepseek-chat", billing: "per_token", rates }],
    ]);
    const refused = await request(service, "POST", path, {
      model: "deepseek-chat",
      billing: "per_token",
      rates: { input: "10000.000001", output: "6" },
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toContain(
      "must be a decimal string from 0 to 10000 with at most 6 decimal places",
    );
    expect(asked).toHaveLength(1);
  });

  for (const write of WRITES) {
    test(`${write.method} ${write.path} passes the request on and maps every refusal`, async () => {
      const asked: unknown[][] = [];
      const answered = await request(
        {
          [write.service]: async (_caller: unknown, ...args: unknown[]) => {
            asked.push(args);
            return CHANGED;
          },
        },
        write.method,
        write.path,
        write.body,
      );
      expect(answered.status).toBe(write.status);
      expect(settingsChangeResponseSchema.parse(await answered.json())).toEqual(
        CHANGED,
      );
      expect(asked).toEqual([
        write.args.length > 0 ? write.args : [write.body],
      ]);

      if (write.invalid !== undefined) {
        expect(
          (await request({}, write.method, write.path, write.invalid)).status,
        ).toBe(400);
      }
      for (const [code, status] of [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["REVISION_CONFLICT", 409],
      ] as const) {
        if (status === 404 && write.status === 201) continue;
        // A disable takes no body: nothing in it to refuse.
        if (status === 400 && write.body === undefined) continue;
        const refused = await request(
          { [write.service]: refusing(code) },
          write.method,
          write.path,
          write.body,
        );
        expect(refused.status).toBe(status);
        expect(
          apiErrorResponseSchema.parse(await refused.json()).error.code,
        ).toBe(code);
      }
      expect(
        (
          await request(
            { [write.service]: outage },
            write.method,
            write.path,
            write.body,
          )
        ).status,
      ).toBe(503);
    });
  }
});

describe("POST /v1/installation/settings/connections takes only an API key", () => {
  const body = {
    id: "console",
    kind: "anthropic",
    auth_kind: "api_key",
    value: "[REDACTED]-key",
  };

  test("a login, subscription or unknown kind of credential is 400 and never reaches the service", async () => {
    const asked: unknown[] = [];
    const settings = {
      createConnection: async (...args: unknown[]) => {
        asked.push(args);
        return CHANGED;
      },
    } as Partial<SettingsConsoleService>;
    for (const refused of [
      { ...body, auth_kind: "oauth" },
      { ...body, auth_kind: "subscription" },
      { ...body, kind: "claude_ai" },
      { ...body, kind: "bedrock" },
      { ...body, oauth_token: "[REDACTED]" },
      { ...body, session_key: "[REDACTED]" },
    ]) {
      const response = await request(
        settings,
        "POST",
        `${BASE}/connections`,
        refused,
      );
      expect(response.status).toBe(400);
      expect(
        apiErrorResponseSchema.safeParse(await response.json()).success,
      ).toBe(true);
    }
    expect(asked).toEqual([]);
    expect(
      (await request(settings, "POST", `${BASE}/connections`, body)).status,
    ).toBe(201);
    expect(asked).toHaveLength(1);
  });
});

describe("POST /v1/installation/settings/connections and the internal network", () => {
  const body = {
    id: "console",
    kind: "litellm",
    endpoint: "http://llm.corp:4000",
    auth_kind: "bearer",
    value: "example-key",
  };
  const CONNECTIONS = BASE + "/connections";

  test("the acknowledgement reaches the service as a boolean, and nothing else passes for one", async () => {
    const asked: unknown[] = [];
    const settings = {
      createConnection: async (_caller: unknown, request: unknown) => {
        asked.push(request);
        return CHANGED;
      },
    } as Partial<SettingsConsoleService>;
    for (const acknowledge_private of [true, false]) {
      expect(
        (
          await request(settings, "POST", CONNECTIONS, {
            ...body,
            acknowledge_private,
          })
        ).status,
      ).toBe(201);
    }
    expect(asked).toEqual([
      { ...body, acknowledge_private: true },
      { ...body, acknowledge_private: false },
    ]);
    for (const acknowledge_private of ["true", 1, null]) {
      const response = await request(settings, "POST", CONNECTIONS, {
        ...body,
        acknowledge_private,
      });
      expect(response.status).toBe(400);
    }
    expect(asked).toHaveLength(2);
  });

  test("an unacknowledged private endpoint is a 400 that names its reason, and a name that did not resolve a 503", async () => {
    for (const [code, reason, status] of [
      ["BAD_REQUEST", "private_address_unacknowledged", 400],
      ["BAD_REQUEST", "address_not_allowed", 400],
      ["BACKEND_UNAVAILABLE", "endpoint_unreachable", 503],
    ] as const) {
      const response = await request(
        {
          createConnection: async () => {
            throw new SessionServiceError(code, "no", undefined, {
              reason_code: reason,
            });
          },
        },
        "POST",
        CONNECTIONS,
        body,
      );
      expect(response.status).toBe(status);
      const problem = apiErrorResponseSchema.parse(await response.json());
      expect(problem.error.details).toMatchObject({ reason_code: reason });
    }
  });
});
