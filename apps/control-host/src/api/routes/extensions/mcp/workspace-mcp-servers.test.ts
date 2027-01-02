import { describe, expect, test } from "bun:test";
import {
  deleteWorkspaceMcpServerResponseSchema,
  disconnectWorkspaceMcpServerResponseSchema,
  discoverWorkspaceMcpServerResponseSchema,
  putWorkspaceMcpAcceptedAuthKindsResponseSchema,
  putWorkspaceMcpDefaultInstallResponseSchema,
  putWorkspaceMcpToolsResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  startWorkspaceMcpOAuthResponseSchema,
  type WorkspaceMcpServer,
  workspaceMcpServerListSchema,
  workspaceMcpServerSchema,
} from "@werft-ai/contracts";
import {
  SessionServiceError,
  type WorkspaceMcpService,
} from "@werft-ai/platform";
import { errorOf } from "../../../../testing/api-error.ts";
import { recordRouteErrors } from "../../../route-error-coverage.ts";
import { bearerFor } from "../../../test-support/bearer.ts";
import { registerWorkspaceMcpServerRoutes } from "./workspace-mcp-servers.ts";

const createApiApp = recordRouteErrors(
  "routes/extensions/mcp/workspace-mcp-servers.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const SERVER_ID = "019a0000-0000-7000-8000-00000000c0a1";
const ADMIN = "019a0000-0000-7000-8000-00000000a0a1";
const owner = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};
const base = "/v1/workspace/mcp-servers";
const one = `${base}/${SERVER_ID}`;
const FAKE_TOKEN = "example-token-not-real";

const SERVER: WorkspaceMcpServer = {
  id: SERVER_ID,
  name: "tracker",
  url: "https://mcp.example.com/v1/mcp",
  auth_kind: "oauth",
  accepted_auth_kinds: ["oauth"],
  connection_layers: ["workspace"],
  redirect_uri: `https://console.example.com/settings/workspace/mcp-servers/${SERVER_ID}/callback`,
  oauth: {
    issuer: "https://auth.example.com",
    scope: "read:issues",
    client_registration: "dcr",
    client_id: "werft-example-client",
    has_client_secret: false,
    dcr_supported: true,
  },
  bearer: null,
  connection: {
    state: "active",
    reauth_reason: null,
    connected_by: { user_id: ADMIN, display_name: "Owner" },
    connected_at: "2026-11-15T00:00:00.000Z",
    granted_scope: "read:issues",
    access_expires_at: "2026-11-15T01:00:00.000Z",
  },
  tool_default: "read_only",
  tools: [
    {
      name: "search_issues",
      description: null,
      read_only: true,
      choice: null,
      allowed: true,
    },
  ],
  tools_skipped: 0,
  tools_read_at: "2026-11-15T00:00:00.000Z",
  default_install: true,
  created_by: { user_id: ADMIN, display_name: "Owner" },
  created_at: "2026-11-15T00:00:00.000Z",
};

const unstorableUrls = [
  `https://mcp.example.com/v1/mcp?a=${String.fromCharCode(0)}`,
  `https://mcp.example.com/v1/mcp?a=${"😀".charAt(0)}`,
];

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );
const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};

function app(service: Partial<WorkspaceMcpService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerWorkspaceMcpServerRoutes(router, service as WorkspaceMcpService),
  });
}

const send = async (
  service: Partial<WorkspaceMcpService>,
  method: string,
  path: string,
  body?: string,
): Promise<Response> =>
  app(service).request(path, {
    method,
    headers: owner,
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

describe("GET /v1/workspace/mcp-servers", () => {
  test("lists with no credential value in the answer", async () => {
    const response = await send(
      { list: async () => ({ items: [SERVER] }) },
      "GET",
      base,
    );
    expect(response.status).toBe(200);
    const listed = workspaceMcpServerListSchema.parse(await response.json());
    expect(listed.items[0]?.connection.connected_by?.user_id).toBe(ADMIN);
  });

  test("a refusal and an outage", async () => {
    await expectCodes(
      (failing) => send({ list: failing }, "GET", base),
      [["FORBIDDEN", 403]],
    );
  });
});

describe("POST /v1/workspace/mcp-servers/discover", () => {
  test("hands the URL to the service", async () => {
    let asked: unknown;
    const response = await send(
      {
        discover: async (_caller, url) => {
          asked = url;
          return { url, oauth: null };
        },
      },
      "POST",
      `${base}/discover`,
      JSON.stringify({ url: "https://mcp.example.com/v1/mcp" }),
    );
    expect(response.status).toBe(200);
    expect(asked).toBe("https://mcp.example.com/v1/mcp");
    expect(
      discoverWorkspaceMcpServerResponseSchema.parse(await response.json())
        .oauth,
    ).toBeNull();
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of ["{}", JSON.stringify({ url: 1 }), "not json"]) {
      expect((await send({}, "POST", `${base}/discover`, body)).status).toBe(
        400,
      );
    }
    expect(
      (await send({}, "POST", `${base}/discover`, huge("url"))).status,
    ).toBe(413);
    await expectCodes(
      (failing) =>
        send(
          { discover: failing },
          "POST",
          `${base}/discover`,
          JSON.stringify({ url: "http://mcp.example.com/v1/mcp" }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });

  test("a url with a NUL or a lone surrogate never reaches the service", async () => {
    for (const url of unstorableUrls) {
      expect(
        (await send({}, "POST", `${base}/discover`, JSON.stringify({ url })))
          .status,
      ).toBe(400);
    }
  });
});

describe("POST /v1/workspace/mcp-servers", () => {
  test("creates with 201, the token handed only to the service", async () => {
    let asked: unknown;
    const response = await send(
      {
        create: async (_caller, body) => {
          asked = body;
          return { ...SERVER, auth_kind: "bearer", oauth: null };
        },
      },
      "POST",
      base,
      JSON.stringify({
        name: "tracker",
        url: "https://mcp.example.com/v1/mcp",
        auth_kind: "bearer",
        token: FAKE_TOKEN,
      }),
    );
    expect(response.status).toBe(201);
    expect(asked).toMatchObject({ auth_kind: "bearer", token: FAKE_TOKEN });
    const text = await response.text();
    expect(text).not.toContain(FAKE_TOKEN);
    expect(workspaceMcpServerSchema.parse(JSON.parse(text)).id).toBe(SERVER_ID);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of [
      "{}",
      JSON.stringify({ name: "tracker", url: "https://x", auth_kind: "x" }),
      JSON.stringify({
        name: "tracker",
        url: "https://x",
        auth_kind: "bearer",
      }),
      JSON.stringify({
        name: "tracker",
        url: "https://x",
        auth_kind: "oauth",
        extra: true,
      }),
    ]) {
      expect((await send({}, "POST", base, body)).status).toBe(400);
    }
    expect((await send({}, "POST", base, huge("name"))).status).toBe(413);
    await expectCodes(
      (failing) =>
        send(
          { create: failing },
          "POST",
          base,
          JSON.stringify({
            name: "tracker",
            url: "https://mcp.example.com/v1/mcp",
            auth_kind: "oauth",
          }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["ALREADY_EXISTS", 409],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });

  test("a url with a NUL or a lone surrogate never reaches the service", async () => {
    for (const url of unstorableUrls) {
      expect(
        (
          await send(
            {},
            "POST",
            base,
            JSON.stringify({ name: "tracker", url, auth_kind: "oauth" }),
          )
        ).status,
      ).toBe(400);
    }
  });
});

describe("DELETE /v1/workspace/mcp-servers/{id}", () => {
  test("deletes by id", async () => {
    let asked: unknown;
    const response = await send(
      {
        delete: async (_caller, id) => {
          asked = id;
          return { id };
        },
      },
      "DELETE",
      one,
    );
    expect(response.status).toBe(200);
    expect(asked).toBe(SERVER_ID);
    expect(
      deleteWorkspaceMcpServerResponseSchema.parse(await response.json()).id,
    ).toBe(SERVER_ID);
  });

  test("an id that is not one, a refusal and an outage", async () => {
    expect((await send({}, "DELETE", `${base}/not-an-id`)).status).toBe(404);
    await expectCodes(
      (failing) => send({ delete: failing }, "DELETE", one),
      [
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("PUT /v1/workspace/mcp-servers/{id}/token", () => {
  test("hands the token to the service and never answers it", async () => {
    let asked: unknown;
    const response = await send(
      {
        putBearerToken: async (_caller, id, body) => {
          asked = [id, body];
          return { ...SERVER, auth_kind: "bearer", bearer: { last4: "real" } };
        },
      },
      "PUT",
      `${one}/token`,
      JSON.stringify({ token: FAKE_TOKEN }),
    );
    expect(response.status).toBe(200);
    expect(asked).toEqual([SERVER_ID, { token: FAKE_TOKEN }]);
    expect(await response.text()).not.toContain(FAKE_TOKEN);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of [
      "{}",
      JSON.stringify({ token: "short" }),
      JSON.stringify({ token: "has a space in it" }),
    ]) {
      expect((await send({}, "PUT", `${one}/token`, body)).status).toBe(400);
    }
    expect((await send({}, "PUT", `${one}/token`, huge("token"))).status).toBe(
      413,
    );
    await expectCodes(
      (failing) =>
        send(
          { putBearerToken: failing },
          "PUT",
          `${one}/token`,
          JSON.stringify({ token: FAKE_TOKEN }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("PUT /v1/workspace/mcp-servers/{id}/oauth-client", () => {
  test("hands the client to the service", async () => {
    let asked: unknown;
    const response = await send(
      {
        putOAuthClient: async (_caller, id, body) => {
          asked = [id, body];
          return SERVER;
        },
      },
      "PUT",
      `${one}/oauth-client`,
      JSON.stringify({ client_id: "werft-example-client" }),
    );
    expect(response.status).toBe(200);
    expect(asked).toEqual([SERVER_ID, { client_id: "werft-example-client" }]);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    for (const body of ["{}", JSON.stringify({ client_id: "" })]) {
      expect((await send({}, "PUT", `${one}/oauth-client`, body)).status).toBe(
        400,
      );
    }
    expect(
      (await send({}, "PUT", `${one}/oauth-client`, huge("client_id"))).status,
    ).toBe(413);
    await expectCodes(
      (failing) =>
        send(
          { putOAuthClient: failing },
          "PUT",
          `${one}/oauth-client`,
          JSON.stringify({ client_id: "werft-example-client" }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("a service account, its folders and what uses it", () => {
  const KEY_FILE = JSON.stringify({ key: "{}" });

  test("each hands the server to the service and answers what it says", async () => {
    const asked: unknown[] = [];
    const service: Partial<WorkspaceMcpService> = {
      putServiceAccount: async (_caller, id, body) => {
        asked.push([id, body]);
        return SERVER;
      },
      listFolders: async (_caller, id) => {
        asked.push(id);
        return { folders: ["Desk"], more: true };
      },
      getImpact: async (_caller, id) => {
        asked.push(id);
        return { agents: 1, channels: 2, routines: 3 };
      },
    };
    const saved = await send(
      service,
      "PUT",
      `${one}/service-account`,
      KEY_FILE,
    );
    expect(saved.status).toBe(200);
    expect(await (await send(service, "GET", `${one}/folders`)).json()).toEqual(
      { folders: ["Desk"], more: true },
    );
    expect(await (await send(service, "GET", `${one}/impact`)).json()).toEqual({
      agents: 1,
      channels: 2,
      routines: 3,
    });
    expect(asked).toEqual([[SERVER_ID, { key: "{}" }], SERVER_ID, SERVER_ID]);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    const path = `${one}/service-account`;
    for (const body of ["{}", JSON.stringify({ key: "" })]) {
      expect((await send({}, "PUT", path, body)).status).toBe(400);
    }
    expect((await send({}, "PUT", path, huge("key"))).status).toBe(413);
    const cases = [
      ["BAD_REQUEST", 400],
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
    ] as const;
    await expectCodes(
      (failing) => send({ putServiceAccount: failing }, "PUT", path, KEY_FILE),
      cases,
    );
    await expectCodes(
      (failing) => send({ listFolders: failing }, "GET", `${one}/folders`),
      cases,
    );
    await expectCodes(
      (failing) => send({ getImpact: failing }, "GET", `${one}/impact`),
      cases,
    );
  });

  test("the default folder is read, chosen from what is found by name, and set over the one last read", async () => {
    const asked: unknown[] = [];
    const folder = {
      id: "sales",
      name: "Sales",
      shared_drive: null,
      writable: true,
      readers: null,
    };
    const receipt_id = "019a0000-0000-7000-8000-00000000d0c1";
    const service: Partial<WorkspaceMcpService> = {
      folderChoices: async (_caller, id, named) => {
        asked.push([id, named]);
        return { folders: [folder], more: false };
      },
      getDefaultFolder: async (_caller, id) => {
        asked.push(id);
        return { folder };
      },
      putDefaultFolder: async (_caller, id, body) => {
        asked.push([id, body]);
        return { folder, receipt_id };
      },
    };
    const [path, choices] = [`${one}/default-folder`, `${one}/folder-choices`];
    const body = { folder_id: "sales", expected_folder_id: null };
    const saved = await send(service, "PUT", path, JSON.stringify(body));
    expect(await saved.json()).toEqual({ folder, receipt_id });
    expect(await (await send(service, "GET", path)).json()).toEqual({ folder });
    expect(
      await (await send(service, "GET", `${choices}?name=sal`)).json(),
    ).toEqual({ folders: [folder], more: false });
    expect(asked).toEqual([[SERVER_ID, body], SERVER_ID, [SERVER_ID, "sal"]]);

    for (const bad of [{}, { ...body, folder_id: "" }]) {
      const { status } = await send({}, "PUT", path, JSON.stringify(bad));
      expect(status).toBe(400);
    }
    expect((await send({}, "PUT", path, huge("folder_id"))).status).toBe(413);
    const cases = [
      ["BAD_REQUEST", 400],
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
    ] as const;
    await expectCodes(
      (failing) => send({ folderChoices: failing }, "GET", choices),
      cases,
    );
    await expectCodes(
      (failing) => send({ getDefaultFolder: failing }, "GET", path),
      cases,
    );
    await expectCodes(
      (failing) =>
        send({ putDefaultFolder: failing }, "PUT", path, JSON.stringify(body)),
      [...cases, ["VERSION_MISMATCH", 412]],
    );
  });
});

describe("GET /v1/workspace/mcp-servers/{id}/icon", () => {
  const service: Partial<WorkspaceMcpService> = {
    readIcon: async () => ({
      contentType: "image/png",
      bytes: new Uint8Array([1, 2]),
      version: "v1",
    }),
  };

  test("answers bytes a browser may only draw, and 304 while they are the same", async () => {
    const response = await send(service, "GET", `${one}/icon?v=v1`);
    expect(response.status).toBe(200);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2]);
    for (const [name, value] of Object.entries({
      "content-type": "image/png",
      "cache-control": "private, no-cache",
      etag: '"v1"',
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
    })) {
      expect([name, response.headers.get(name)]).toEqual([name, value]);
    }
    const again = await app(service).request(`${one}/icon`, {
      headers: { ...owner, "If-None-Match": '"v1"' },
    });
    expect(again.status).toBe(304);
  });

  test("a query it does not know is 400; refusals keep their codes", async () => {
    expect((await send(service, "GET", `${one}/icon?w=1`)).status).toBe(400);
    await expectCodes(
      (failing) => send({ readIcon: failing }, "GET", `${one}/icon`),
      [
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("POST /v1/workspace/mcp-servers/{id}/oauth/start", () => {
  test("answers where to send the browser", async () => {
    const response = await send(
      {
        startOAuth: async () => ({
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
      (failing) => send({ startOAuth: failing }, "POST", `${one}/oauth/start`),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("POST /v1/workspace/mcp-servers/{id}/oauth/complete", () => {
  const BODY = JSON.stringify({
    code: "example-code",
    state: "example-state",
    iss: "https://auth.example.com",
  });

  test("hands what the callback read to the service", async () => {
    let asked: unknown;
    const response = await send(
      {
        completeOAuth: async (_caller, id, body) => {
          asked = [id, body];
          return SERVER;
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
        send({ completeOAuth: failing }, "POST", `${one}/oauth/complete`, BODY),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("POST /v1/workspace/mcp-servers/{id}/disconnect", () => {
  test("answers the server and the revocation", async () => {
    const response = await send(
      { disconnect: async () => ({ server: SERVER, revoked: null }) },
      "POST",
      `${one}/disconnect`,
    );
    expect(response.status).toBe(200);
    expect(
      disconnectWorkspaceMcpServerResponseSchema.parse(await response.json())
        .revoked,
    ).toBeNull();
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) => send({ disconnect: failing }, "POST", `${one}/disconnect`),
      [
        // A server that takes no credential: no_credential.
        // A server of a kind this release does not know: auth_kind_unsupported.
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});

describe("a server of an auth kind this release does not know", () => {
  // What a later release may store: the row still answers, as stored.
  const LATER: typeof SERVER = {
    ...SERVER,
    auth_kind: "mtls",
    redirect_uri: null,
    oauth: null,
    bearer: null,
    connection: { ...SERVER.connection, granted_scope: null },
  };

  test("lists, and every answer that carries a server is 2xx with it as stored", async () => {
    const listed = await send(
      { list: async () => ({ items: [SERVER, LATER] }) },
      "GET",
      base,
    );
    expect(listed.status).toBe(200);
    expect(
      workspaceMcpServerListSchema
        .parse(await listed.json())
        .items.map((item) => item.auth_kind),
    ).toEqual(["oauth", "mtls"]);

    const reply = async () => LATER;
    const calls: [
      Partial<WorkspaceMcpService>,
      string,
      string,
      string?,
      number?,
    ][] = [
      [
        { create: reply },
        "POST",
        base,
        JSON.stringify({
          name: "tracker",
          url: "https://mcp.example.com/v1/mcp",
          auth_kind: "oauth",
        }),
        201,
      ],
      [
        { putBearerToken: reply },
        "PUT",
        `${one}/token`,
        JSON.stringify({ token: "x".repeat(12) }),
      ],
      [
        { putOAuthClient: reply },
        "PUT",
        `${one}/oauth-client`,
        JSON.stringify({ client_id: "client-1" }),
      ],
      [
        { completeOAuth: reply },
        "POST",
        `${one}/oauth/complete`,
        JSON.stringify({ code: "c", state: "s" }),
      ],
      [{ refreshTools: reply }, "POST", `${one}/tools/refresh`],
    ];
    for (const [service, method, path, body, status = 200] of calls) {
      const response = await send(service, method, path, body);
      expect({ path, method, status: response.status }).toEqual({
        path,
        method,
        status,
      });
      expect(workspaceMcpServerSchema.parse(await response.json())).toEqual(
        LATER,
      );
    }
    const disconnected = await send(
      { disconnect: async () => ({ server: LATER, revoked: null }) },
      "POST",
      `${one}/disconnect`,
    );
    expect(disconnected.status).toBe(200);
    expect(
      ((await disconnected.json()) as { server: { auth_kind: string } }).server
        .auth_kind,
    ).toBe("mtls");
  });

  test("oauth and bearer servers answer as before; a request names only the kinds this release knows", async () => {
    const bearer: typeof SERVER = {
      ...SERVER,
      auth_kind: "bearer",
      redirect_uri: null,
      oauth: null,
      bearer: { last4: "alue" },
    };
    const response = await send(
      { list: async () => ({ items: [SERVER, bearer] }) },
      "GET",
      base,
    );
    expect(await response.json()).toEqual({
      items: [SERVER, bearer],
    });
    const refused = await send(
      {},
      "POST",
      base,
      JSON.stringify({ name: "tracker", url: "https://x", auth_kind: "mtls" }),
    );
    expect(refused.status).toBe(400);
  });
});

describe("POST /v1/workspace/mcp-servers with auth_kind none", () => {
  const NONE: typeof SERVER = {
    ...SERVER,
    auth_kind: "none",
    redirect_uri: null,
    oauth: null,
    bearer: null,
    connection: {
      ...SERVER.connection,
      connected_by: null,
      granted_scope: null,
    },
  };

  test("passes the name and URL alone and answers 201 with the server", async () => {
    const seen: unknown[] = [];
    const response = await send(
      {
        create: async (_caller, body) => {
          seen.push(body);
          return NONE;
        },
      },
      "POST",
      base,
      JSON.stringify({
        name: "deepwiki",
        url: "https://mcp.example.com/mcp",
        auth_kind: "none",
      }),
    );
    expect(response.status).toBe(201);
    expect(workspaceMcpServerSchema.parse(await response.json())).toEqual(NONE);
    expect(seen).toEqual([
      {
        name: "deepwiki",
        url: "https://mcp.example.com/mcp",
        auth_kind: "none",
      },
    ]);
  });

  test("refuses a token or a scope beside it", async () => {
    for (const extra of [{ token: "x".repeat(12) }, { scope: "read" }]) {
      const response = await send(
        {},
        "POST",
        base,
        JSON.stringify({
          name: "deepwiki",
          url: "https://mcp.example.com/mcp",
          auth_kind: "none",
          ...extra,
        }),
      );
      expect(response.status).toBe(400);
    }
  });
});

describe("POST /v1/workspace/mcp-servers/{id}/tools/refresh", () => {
  test("answers the server with its tools", async () => {
    const response = await send(
      { refreshTools: async () => SERVER },
      "POST",
      `${one}/tools/refresh`,
    );
    expect(response.status).toBe(200);
    expect(
      workspaceMcpServerSchema.parse(await response.json()).tools[0]?.name,
    ).toBe("search_issues");
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send({ refreshTools: failing }, "POST", `${one}/tools/refresh`),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("PUT /v1/workspace/mcp-servers/{id}/tools", () => {
  const seen = {
    expected_tool_default: "read_only",
    expected_tool_choices: {},
  };

  test("hands the server id and the body to the service and answers the server with the receipt", async () => {
    let asked: unknown;
    const body = {
      ...seen,
      tool_default: "allow_all",
      tool_choices: { search_issues: "block" },
    };
    const response = await send(
      {
        putTools: async (_caller, id, body) => {
          asked = { id, body };
          return { server: SERVER, receipt_id: null };
        },
      },
      "PUT",
      `${one}/tools`,
      JSON.stringify(body),
    );
    expect(response.status).toBe(200);
    expect(
      putWorkspaceMcpToolsResponseSchema.parse(await response.json()),
    ).toEqual({ server: SERVER, receipt_id: null });
    expect(asked).toEqual({ id: SERVER_ID, body });
  });

  test("a value outside the two defaults or two words, or a huge body, is refused before the service", async () => {
    let called = false;
    const service = {
      putTools: async () => {
        called = true;
        return { server: SERVER, receipt_id: null };
      },
    };
    for (const bad of [
      { tool_default: "ask_first", tool_choices: {} },
      { tool_default: "read_only", tool_choices: { search_issues: "ask" } },
      { tool_default: "read_only" },
      { tool_default: "read_only", tool_choices: {}, extra: 1 },
    ]) {
      const response = await send(
        service,
        "PUT",
        `${one}/tools`,
        JSON.stringify({ ...seen, ...bad }),
      );
      expect(response.status).toBe(400);
    }
    expect(
      (await send(service, "PUT", `${one}/tools`, huge("tool_default"))).status,
    ).toBe(413);
    expect(called).toBe(false);
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send(
          { putTools: failing },
          "PUT",
          `${one}/tools`,
          JSON.stringify({
            ...seen,
            tool_default: "read_only",
            tool_choices: {},
          }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["VERSION_MISMATCH", 412],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("PUT /v1/workspace/mcp-servers/{id}/default-install", () => {
  test("hands the server id and the switch to the service and answers the server with the receipt", async () => {
    let asked: unknown;
    const off = { ...SERVER, default_install: false };
    const response = await send(
      {
        putDefaultInstall: async (_caller, id, body) => {
          asked = { id, body };
          return { server: off, receipt_id: null };
        },
      },
      "PUT",
      `${one}/default-install`,
      JSON.stringify({ default_install: false }),
    );
    expect(response.status).toBe(200);
    expect(
      putWorkspaceMcpDefaultInstallResponseSchema.parse(await response.json()),
    ).toEqual({ server: off, receipt_id: null });
    expect(asked).toEqual({ id: SERVER_ID, body: { default_install: false } });
  });

  test("a body that is not one boolean, or a huge body, is refused before the service", async () => {
    let called = false;
    const service = {
      putDefaultInstall: async () => {
        called = true;
        return { server: SERVER, receipt_id: null };
      },
    };
    for (const bad of [
      {},
      { default_install: "yes" },
      { default_install: true, extra: 1 },
    ]) {
      const response = await send(
        service,
        "PUT",
        `${one}/default-install`,
        JSON.stringify(bad),
      );
      expect(response.status).toBe(400);
    }
    expect(
      (
        await send(
          service,
          "PUT",
          `${one}/default-install`,
          huge("default_install"),
        )
      ).status,
    ).toBe(413);
    expect(called).toBe(false);
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send(
          { putDefaultInstall: failing },
          "PUT",
          `${one}/default-install`,
          JSON.stringify({ default_install: true }),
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

describe("PUT /v1/workspace/mcp-servers/{id}/connection-layers", () => {
  const path = `${one}/connection-layers`;
  const seen = { expected_connection_layers: ["workspace", "agent", "user"] };

  test("hands the server id, the layers and the acknowledgement to the service; layers that are none, unknown or named twice are refused before it", async () => {
    const asked: unknown[] = [];
    const service = {
      putConnectionLayers: async (
        _caller: unknown,
        id: string,
        body: unknown,
      ) => {
        asked.push({ id, body });
        return { server: SERVER, receipt_id: null, disconnected: 1 };
      },
    };
    const body = {
      ...seen,
      connection_layers: ["workspace", "agent"],
      acknowledge_disconnects: true,
    };
    const response = await send(service, "PUT", path, JSON.stringify(body));
    expect(response.status).toBe(200);
    expect(
      putWorkspaceMcpAcceptedAuthKindsResponseSchema.parse(
        await response.json(),
      ),
    ).toEqual({ server: SERVER, receipt_id: null, disconnected: 1 });
    for (const bad of [
      {},
      { connection_layers: [] },
      { connection_layers: ["team"] },
      { connection_layers: ["user", "user"] },
      { connection_layers: ["user"], extra: 1 },
    ]) {
      expect(
        (await send(service, "PUT", path, JSON.stringify({ ...seen, ...bad })))
          .status,
      ).toBe(400);
    }
    expect(
      (await send(service, "PUT", path, huge("connection_layers"))).status,
    ).toBe(413);
    expect(asked).toEqual([{ id: SERVER_ID, body }]);
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send(
          { putConnectionLayers: failing },
          "PUT",
          path,
          JSON.stringify({ ...seen, connection_layers: ["user"] }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["VERSION_MISMATCH", 412],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("PUT /v1/workspace/mcp-servers/{id}/accepted-auth-kinds", () => {
  const path = `${one}/accepted-auth-kinds`;
  const seen = { expected_accepted_auth_kinds: ["bearer"] };

  test("hands the server id, the kinds and the acknowledgement to the service and answers the server, the receipt and the number disconnected", async () => {
    let asked: unknown;
    const taking = { ...SERVER, accepted_auth_kinds: ["bearer", "oauth"] };
    const response = await send(
      {
        putAcceptedAuthKinds: async (_caller, id, body) => {
          asked = { id, body };
          return { server: taking, receipt_id: null, disconnected: 2 };
        },
      },
      "PUT",
      path,
      JSON.stringify({
        ...seen,
        accepted_auth_kinds: ["bearer", "oauth"],
        acknowledge_disconnects: true,
      }),
    );
    expect(response.status).toBe(200);
    expect(
      putWorkspaceMcpAcceptedAuthKindsResponseSchema.parse(
        await response.json(),
      ),
    ).toEqual({ server: taking, receipt_id: null, disconnected: 2 });
    expect(asked).toEqual({
      id: SERVER_ID,
      body: {
        ...seen,
        accepted_auth_kinds: ["bearer", "oauth"],
        acknowledge_disconnects: true,
      },
    });
  });

  test("kinds that are none, unknown or named twice, an extra key, or a huge body are refused before the service", async () => {
    let called = false;
    const service = {
      putAcceptedAuthKinds: async () => {
        called = true;
        return { server: SERVER, receipt_id: null, disconnected: 0 };
      },
    };
    for (const bad of [
      {},
      { accepted_auth_kinds: [] },
      { accepted_auth_kinds: ["none"] },
      { accepted_auth_kinds: ["bearer", "bearer"] },
      { accepted_auth_kinds: "bearer" },
      { accepted_auth_kinds: ["bearer"], acknowledge_disconnects: "yes" },
      { accepted_auth_kinds: ["bearer"], extra: 1 },
    ]) {
      const body = JSON.stringify({ ...seen, ...bad });
      const response = await send(service, "PUT", path, body);
      expect({ bad, status: response.status }).toEqual({ bad, status: 400 });
    }
    expect(
      (await send(service, "PUT", path, huge("accepted_auth_kinds"))).status,
    ).toBe(413);
    expect(called).toBe(false);
  });

  test("the refusal that asks first carries how many connections would go", async () => {
    const response = await send(
      {
        putAcceptedAuthKinds: async () => {
          throw new SessionServiceError("BAD_REQUEST", "no", undefined, {
            reason_code: "connections_would_disconnect",
            connections: 3,
          });
        },
      },
      "PUT",
      path,
      JSON.stringify({ ...seen, accepted_auth_kinds: ["bearer"] }),
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toEqual({
      reason_code: "connections_would_disconnect",
      connections: 3,
    });
  });

  test("refusals keep their codes", async () => {
    await expectCodes(
      (failing) =>
        send(
          { putAcceptedAuthKinds: failing },
          "PUT",
          path,
          JSON.stringify({ ...seen, accepted_auth_kinds: ["bearer"] }),
        ),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["VERSION_MISMATCH", 412],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});

describe("POST /v1/workspace/mcp-servers/{id}/connect", () => {
  test("hands the body to the service and answers the server", async () => {
    const seen: unknown[] = [];
    const response = await send(
      {
        connect: async (_caller, serverId, body) => {
          seen.push(serverId, body);
          return SERVER;
        },
      },
      "POST",
      `${one}/connect`,
      JSON.stringify({ acknowledge_private: true }),
    );
    expect(response.status).toBe(200);
    expect(seen).toEqual([SERVER_ID, { acknowledge_private: true }]);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    expect((await send({}, "POST", `${one}/connect`, "[]")).status).toBe(400);
    expect(
      (await send({}, "POST", `${one}/connect`, huge("token"))).status,
    ).toBe(413);
    expect(
      (await send({}, "POST", `${base}/not-an-id/connect`, "{}")).status,
    ).toBe(404);
    await expectCodes(
      (failing) => send({ connect: failing }, "POST", `${one}/connect`, "{}"),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
      ],
    );
  });
});
