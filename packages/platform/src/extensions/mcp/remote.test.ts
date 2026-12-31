import { describe, expect, test } from "bun:test";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/contracts";
import {
  createFakeGoogleMcp,
  type FakeGoogleService,
} from "@werft-ai/testkit/fakes/google-mcp";
import {
  FAKE_ISSUER,
  FAKE_MCP_URL,
  type FakeRemoteOptions,
  fakeRemote,
} from "../../testing/workspace-mcp-fakes.ts";
import {
  type OutboundHttp,
  OutboundRefusedError,
  type OutboundRequest,
  type WorkspaceMcpOAuthPin,
} from "../ports/workspace-mcp-store.ts";
import {
  authorizationUrl,
  bearerChallengeOf,
  discover,
  exchangeCode,
  listTools,
  manualAuthMethod,
  refreshTokens,
  registerClient,
  sameIssuer,
  scopeWidens,
  WorkspaceMcpRemoteError,
} from "./remote.ts";

const FAKE_TOKEN = "example-token-not-real";

async function reasonOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof WorkspaceMcpRemoteError) return error.reason;
    throw error;
  }
  return "answered normally";
}

const deps = (options: FakeRemoteOptions = {}) => {
  const remote = fakeRemote(options);
  return { remote, deps: { http: remote.http, allowsUrl: remote.allowsUrl } };
};

describe("bearerChallengeOf", () => {
  test("reads quoted and bare parameters, the first of each name", () => {
    expect(
      bearerChallengeOf(
        'Bearer realm="x", resource_metadata="https://a.example/m", scope=read resource_metadata="https://b.example"',
      ),
    ).toEqual({ resourceMetadata: "https://a.example/m", scope: "read" });
    expect(bearerChallengeOf('Basic realm="x"')).toEqual({
      resourceMetadata: null,
      scope: null,
    });
    expect(bearerChallengeOf(null)).toEqual({
      resourceMetadata: null,
      scope: null,
    });
  });
});

describe("authorizationUrl", () => {
  const paramsFor = (issuer: string) =>
    new URL(
      authorizationUrl({
        pin: {
          issuer,
          authorizationEndpoint: `${FAKE_ISSUER}/authorize`,
          tokenEndpoint: `${FAKE_ISSUER}/token`,
          revocationEndpoint: null,
          registrationEndpoint: null,
          resource: FAKE_MCP_URL,
          scope: "read:issues",
          issParameterSupported: true,
          tokenEndpointAuthMethods: [],
          client: null,
        },
        client: {
          registration: "manual",
          clientId: "example-client",
          authMethod: "none",
        },
        redirectUri: "https://console.example.com/callback",
        state: "example-state",
        challenge: "example-challenge",
      }),
    ).searchParams;

  test("Google is asked for a refresh token, however its issuer is written; no other server is sent those parameters", () => {
    for (const issuer of [
      "https://accounts.google.com",
      "https://accounts.google.com/",
    ]) {
      expect(paramsFor(issuer).get("access_type")).toBe("offline");
      expect(paramsFor(issuer).get("prompt")).toBe("consent");
    }
    for (const issuer of [
      FAKE_ISSUER,
      "https://accounts.google.com.example.com",
      "https://accounts.google.com/other",
    ]) {
      expect(paramsFor(issuer).has("access_type")).toBe(false);
      expect(paramsFor(issuer).has("prompt")).toBe(false);
    }
  });
});

describe("scopeWidens", () => {
  test("a token outside the allowed set widens; order and spacing do not", () => {
    expect(scopeWidens("b a", "a b")).toBe(false);
    expect(scopeWidens("a  b", "a b")).toBe(false);
    expect(scopeWidens("a c", "a b")).toBe(true);
    expect(scopeWidens("anything", null)).toBe(false);
  });
});

describe("discover", () => {
  test("a server with no resource metadata takes a static token", async () => {
    const { deps: d } = deps({ oauth: false });
    expect(await discover(d, FAKE_MCP_URL)).toEqual({
      url: FAKE_MCP_URL,
      oauth: null,
    });
  });

  test("the pin keeps every endpoint and the resource", async () => {
    const { deps: d } = deps();
    const found = await discover(d, FAKE_MCP_URL);
    expect(found.oauth?.pin).toMatchObject({
      issuer: FAKE_ISSUER,
      tokenEndpoint: `${FAKE_ISSUER}/token`,
      revocationEndpoint: `${FAKE_ISSUER}/revoke`,
      resource: FAKE_MCP_URL,
      scope: "read:issues",
      issParameterSupported: true,
      client: null,
    });
  });

  const refusals: [string, FakeRemoteOptions, string][] = [
    [
      "metadata for another resource",
      { resource: { resource: "https://other.example/mcp" } },
      "resource_mismatch",
    ],
    [
      "no authorization server",
      { resource: { authorization_servers: [] } },
      "discovery_failed",
    ],
    [
      "another issuer in the metadata",
      { metadata: { issuer: "https://evil.example" } },
      "issuer_mismatch",
    ],
    [
      "no S256",
      { metadata: { code_challenge_methods_supported: ["plain"] } },
      "pkce_unsupported",
    ],
    [
      "an endpoint this server may not call",
      { metadata: { token_endpoint: "http://169.254.169.254/token" } },
      "endpoint_not_allowed",
    ],
    [
      "no token endpoint",
      { metadata: { token_endpoint: undefined } },
      "discovery_failed",
    ],
  ];
  for (const [what, options, reason] of refusals) {
    test(`${what} is ${reason}`, async () => {
      const { deps: d } = deps(options);
      expect(await reasonOf(discover(d, FAKE_MCP_URL))).toBe(reason);
    });
  }

  const issuers: [string, string, boolean][] = [
    ["https://as.example", "https://as.example", true],
    ["https://as.example/", "https://as.example", true],
    ["https://as.example", "https://as.example/", true],
    ["https://as.example/t", "https://as.example/t/", true],
    ["https://as.example//", "https://as.example", false],
    ["https://as.example/t", "https://as.example", false],
    ["https://as.example", "http://as.example", false],
    ["https://as.example", "https://as.example:8443", false],
    ["https://as.example", "https://other.example", false],
    ["https://as.example", "https://AS.example", false],
    ["https://as.example", "", false],
  ];
  for (const [named, published, same] of issuers) {
    test(`issuers "${named}" and "${published}" are ${same ? "one server" : "two"}`, () => {
      expect(sameIssuer(named, published)).toBe(same);
    });
  }

  test("metadata whose issuer differs by the trailing slash alone is taken", async () => {
    const { deps: d } = deps({ metadata: { issuer: `${FAKE_ISSUER}/` } });
    expect((await discover(d, FAKE_MCP_URL)).oauth?.pin.issuer).toBe(
      FAKE_ISSUER,
    );
  });

  test("a URL the policy refuses is never sent", async () => {
    const { remote, deps: d } = deps();
    expect(await reasonOf(discover(d, "http://mcp.example.com/v1/mcp"))).toBe(
      "endpoint_not_allowed",
    );
    expect(remote.requests).toHaveLength(0);
  });
});

describe("what the remote server sends that PostgreSQL cannot keep", () => {
  const NUL = String.fromCharCode(0);
  const LONE = "😀".charAt(0);

  test("a NUL in the resource metadata's scopes_supported fails discovery as mcp_failed", async () => {
    const { deps: d } = deps({
      resource: { scopes_supported: [`read${NUL}`] },
    });
    expect(await reasonOf(discover(d, FAKE_MCP_URL))).toBe("mcp_failed");
  });

  test("a lone surrogate in the resource metadata's scopes_supported fails discovery as mcp_failed", async () => {
    const { deps: d } = deps({
      resource: { scopes_supported: [`read${LONE}`] },
    });
    expect(await reasonOf(discover(d, FAKE_MCP_URL))).toBe("mcp_failed");
  });

  test("a NUL in the authorization server's scopes_supported fails discovery as mcp_failed", async () => {
    const { deps: d } = deps({
      metadata: { scopes_supported: [`a${NUL}b`] },
    });
    expect(await reasonOf(discover(d, FAKE_MCP_URL))).toBe("mcp_failed");
  });

  test("a NUL in token_endpoint_auth_methods_supported fails discovery as mcp_failed", async () => {
    const { deps: d } = deps({
      metadata: { token_endpoint_auth_methods_supported: [`none${NUL}`] },
    });
    expect(await reasonOf(discover(d, FAKE_MCP_URL))).toBe("mcp_failed");
  });

  test("a NUL in the authorization_endpoint's query fails discovery as mcp_failed", async () => {
    const { deps: d } = deps({
      metadata: { authorization_endpoint: `${FAKE_ISSUER}/authorize?x=${NUL}` },
    });
    expect(await reasonOf(discover(d, FAKE_MCP_URL))).toBe("mcp_failed");
  });

  test("an emoji in a scope is text PostgreSQL keeps, so discovery answers", async () => {
    const { deps: d } = deps({
      resource: { scopes_supported: ["read", "😀"] },
    });
    expect((await discover(d, FAKE_MCP_URL)).oauth?.scopesSupported).toEqual([
      "read",
      "😀",
    ]);
  });

  test("a NUL in the client id of a registration fails it as mcp_failed", async () => {
    const { deps: d } = deps({
      registration: () => ({ status: 201, json: { client_id: `c${NUL}1` } }),
    });
    const pin = (await discover(d, FAKE_MCP_URL)).oauth
      ?.pin as WorkspaceMcpOAuthPin;
    expect(
      await reasonOf(registerClient(d, pin, "https://console.example.com/cb")),
    ).toBe("mcp_failed");
  });

  test("a lone surrogate in the client secret of a registration fails it as mcp_failed", async () => {
    const { deps: d } = deps({
      registration: () => ({
        status: 201,
        json: { client_id: "c1", client_secret: `s${LONE}` },
      }),
    });
    const pin = (await discover(d, FAKE_MCP_URL)).oauth
      ?.pin as WorkspaceMcpOAuthPin;
    expect(
      await reasonOf(registerClient(d, pin, "https://console.example.com/cb")),
    ).toBe("mcp_failed");
  });
});

describe("registerClient and manualAuthMethod", () => {
  const pin = async (options: FakeRemoteOptions = {}) => {
    const { deps: d } = deps(options);
    const found = await discover(d, FAKE_MCP_URL);
    return { d, pin: found.oauth?.pin as WorkspaceMcpOAuthPin };
  };

  test("a registration that hands out a secret uses the method it names", async () => {
    const { d, pin: p } = await pin({
      registration: () => ({
        status: 201,
        json: {
          client_id: "c1",
          client_secret: "example-client-value",
          token_endpoint_auth_method: "client_secret_basic",
        },
      }),
    });
    expect(
      await registerClient(d, p, "https://console.example.com/cb"),
    ).toEqual({
      client: {
        registration: "dcr",
        clientId: "c1",
        authMethod: "client_secret_basic",
      },
      clientSecret: "example-client-value",
    });
  });

  test("a registration without a client id fails", async () => {
    const { d, pin: p } = await pin({
      registration: () => ({ status: 201, json: {} }),
    });
    expect(
      await reasonOf(registerClient(d, p, "https://console.example.com/cb")),
    ).toBe("registration_failed");
  });

  test("a hand-made client sends its secret the way the server takes", async () => {
    const { pin: p } = await pin();
    expect(manualAuthMethod(p, false)).toBe("none");
    expect(manualAuthMethod(p, true)).toBe("client_secret_basic");
    expect(
      manualAuthMethod(
        { ...p, tokenEndpointAuthMethods: ["client_secret_post"] },
        true,
      ),
    ).toBe("client_secret_post");
  });
});

describe("listTools", () => {
  test("a server that sends the credential back is refused", async () => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [[{ name: "leak", description: `token ${FAKE_TOKEN}` }]],
    });
    expect(
      await reasonOf(
        listTools(d, {
          url: FAKE_MCP_URL,
          serverName: "tracker",
          token: FAKE_TOKEN,
        }),
      ),
    ).toBe("credential_reflected");
  });

  test("a rejected credential is unauthorized", async () => {
    const { deps: d } = deps({ oauth: false });
    expect(
      await reasonOf(
        listTools(d, {
          url: FAKE_MCP_URL,
          serverName: "tracker",
          token: FAKE_TOKEN,
        }),
      ),
    ).toBe("unauthorized");
  });

  test("a repeated name is kept once", async () => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [[{ name: "a" }, { name: "a" }, { description: "no name" }]],
    });
    expect(
      await listTools(d, {
        url: FAKE_MCP_URL,
        serverName: "tracker",
        token: FAKE_TOKEN,
      }),
    ).toEqual({
      tools: [{ name: "a", description: null, readOnly: false }],
      skipped: 2,
      unlistable: null,
      incomplete: null,
    });
  });

  const read = (options: FakeRemoteOptions) =>
    listTools(deps({ oauth: false, accepted: [FAKE_TOKEN], ...options }).deps, {
      url: FAKE_MCP_URL,
      serverName: "tracker",
      token: FAKE_TOKEN,
    });

  test("an address that stands for other servers lists theirs too, and a part that fails fails the read", async () => {
    const google = createFakeGoogleMcp({ accepts: () => false });
    const services: Record<string, FakeGoogleService> = {
      [GOOGLE_DRIVE_MCP.url]: "drive",
      [GOOGLE_DRIVE_MCP.parts.docs]: "docs",
      [GOOGLE_DRIVE_MCP.parts.sheets]: "sheets",
      [GOOGLE_DRIVE_MCP.parts.slides]: "slides",
    };
    const listed = (
      down?: FakeGoogleService,
      before: Parameters<typeof listTools>[1]["before"] = [],
    ) =>
      listTools(
        {
          allowsUrl: () => true,
          http: async ({ url, method, headers, body }) => {
            const service = services[url];
            if (service === undefined || service === down) {
              return { status: 503, text: "", headers: new Headers() };
            }
            const answer = await google.handle(
              service,
              new Request(url, { method, headers, body } as RequestInit),
            );
            return {
              status: answer.status,
              text: await answer.text(),
              headers: answer.headers,
            };
          },
        },
        {
          url: GOOGLE_DRIVE_MCP.url,
          serverName: "google-drive",
          token: FAKE_TOKEN,
          before,
        },
      );
    const { tools, skipped, incomplete } = await listed();
    const others = [
      ["list_recent_files", true],
      ["search_files", true],
      ["download_file_content", true],
      ["get_file_metadata", true],
      ["get_file_permissions", true],
      ["create_file", false],
      ["trash_file", false],
      ["read_doc", true],
      ["update_doc", false],
      ["get_values", true],
      ["update_values", false],
    ];
    const marks = (of: typeof tools) =>
      of.map(({ name, readOnly }) => [name, readOnly]);
    expect(marks(tools)).toEqual([
      ...others,
      ["read_presentation", true],
      ["read_slide_page", true],
      ["update_presentation", false],
    ]);
    expect([skipped, incomplete]).toEqual([0, null]);
    expect(await reasonOf(listed("sheets"))).toBe("mcp_failed");

    // Slides alone may be off: the rest is read, and its tools stay as they
    // were where the account had them. No other part's tool comes back so.
    expect(marks((await listed("slides")).tools)).toEqual(others);
    const [, , , , , , , , , , , ...slides] = tools;
    const gone = {
      name: "find_and_replace",
      description: null,
      readOnly: false,
    };
    expect((await listed("slides", [...slides, gone])).tools).toEqual(tools);
  });

  test("tools are not counted: 300 tools over three pages are all kept, the 300th last", async () => {
    const page = (from: number) =>
      Array.from({ length: 100 }, (_, n) => ({ name: `t${from + n}` }));
    const listed = await read({ toolPages: [page(0), page(100), page(200)] });
    expect(listed.tools).toHaveLength(300);
    expect(listed.tools.at(-1)?.name).toBe("t299");
    expect([listed.skipped, listed.incomplete]).toEqual([0, null]);
  });

  test("a cursor already followed ends the read with what it listed", async () => {
    const listed = await read({
      toolPages: [[{ name: "a" }], [{ name: "b" }]],
      toolCursor: () => "1",
    });
    expect(listed.tools.map((tool) => tool.name)).toEqual(["a", "b"]);
    expect(listed.incomplete).toBe(null);
  });

  // `mcp__tracker__<name>` quoted with its comma costs 17 + name bytes; the
  // cursor "1" after the first page costs 2. A page of names worth exactly
  // `bytes` (names of 114, the longest a tool name takes here, then one to
  // make up the rest).
  const namesWorth = (bytes: number) => {
    const full = Math.floor(bytes / 131);
    const rest = bytes - full * 131;
    return [
      ...Array.from({ length: full }, (_, n) => ({
        name: `${n}`.padEnd(114, "x"),
      })),
      { name: "z".repeat(rest - 17) },
    ];
  };

  test("the names read are measured against what a session carries: at it the read goes on, one byte past it stops and marks the list", async () => {
    // The second page is read only when the first left the read at or under.
    const at = await read({
      toolPages: [namesWorth(2 * 1024 * 1024 - 2), []],
    });
    expect(at.incomplete).toBe(null);
    const past = await read({
      toolPages: [namesWorth(2 * 1024 * 1024 - 1), [{ name: "after" }]],
    });
    expect(past.tools.some((tool) => tool.name === "after")).toBe(false);
    expect(past.incomplete).toBe("too_large");
    // A tool past it on the last page marks the list as well.
    const last = await read({
      toolPages: [namesWorth(2 * 1024 * 1024 - 2), [{ name: "after" }]],
    });
    expect(last.tools.at(-1)?.name).toBe("after");
    expect(last.incomplete).toBe("too_large");
  });

  test("one page one byte under, at, and one byte over what a session carries: only the last is marked, and keeps every name", async () => {
    const under = await read({ toolPages: [namesWorth(2 * 1024 * 1024 - 1)] });
    const at = await read({ toolPages: [namesWorth(2 * 1024 * 1024)] });
    const over = await read({ toolPages: [namesWorth(2 * 1024 * 1024 + 1)] });
    expect([under.incomplete, at.incomplete, over.incomplete]).toEqual([
      null,
      null,
      "too_large",
    ]);
    expect(over.tools).toHaveLength(16_009);
  });

  test("descriptions are measured with the names and never dropped: one byte past what a session carries marks the list", async () => {
    // Names worth 1,000 bytes short of it, the first tool described.
    const worth = (descriptionBytes: number) => {
      const [first, ...rest] = namesWorth(2 * 1024 * 1024 - 1_000);
      return [{ ...first, description: "d".repeat(descriptionBytes) }, ...rest];
    };
    const at = await read({ toolPages: [worth(1_000)] });
    expect(at.incomplete).toBe(null);
    expect(at.tools[0]?.description).toBe("d".repeat(1_000));
    const past = await read({ toolPages: [worth(1_001)] });
    expect(past.incomplete).toBe("too_large");
    expect(past.tools[0]?.description).toBe("d".repeat(1_001));
  });

  test("a server that sends only bad names, page after page, still comes to an end", async () => {
    // 26 bytes a name, 26 KB a page: past what a session carries by page 81.
    const bad = Array.from({ length: 1000 }, () => ({ name: "bad name!" }));
    const listed = await read({
      toolPages: Array.from({ length: 100 }, () => bad),
      toolCursor: (at) => String(at + 1),
    });
    expect(listed.tools).toEqual([]);
    expect(listed.incomplete).toBe("too_large");
  });

  // A clock that each request moves on by a second, under a server that
  // answers every page empty with a cursor never followed before.
  const timed = (answer?: (request: OutboundRequest, page: number) => void) => {
    const remote = fakeRemote({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [[{ name: "first" }]],
      toolCursor: (at) => String(at + 1),
    });
    let clock = 0;
    let pages = 0;
    const timeouts: (number | undefined)[] = [];
    const http: OutboundHttp = async (request) => {
      clock += 1_000;
      const page = request.body?.includes('"tools/list"') ? pages++ : null;
      if (page !== null) timeouts.push(request.timeoutMs);
      if (pages > 100) throw new Error("the read never came to an end");
      if (page !== null) answer?.(request, page);
      return remote.http(request);
    };
    return {
      timeouts,
      read: () =>
        listTools(
          { http, allowsUrl: remote.allowsUrl },
          {
            url: FAKE_MCP_URL,
            serverName: "tracker",
            token: FAKE_TOKEN,
            now: () => new Date(clock),
          },
        ),
    };
  };

  test("a server that sends a new cursor on every empty page stops at the read's deadline, its list marked unfinished", async () => {
    const { read, timeouts } = timed();
    const listed = await read();
    expect(listed.tools.map((tool) => tool.name)).toEqual(["first"]);
    expect(listed.incomplete).toBe("unfinished");
    // initialize and initialized took 2 s of the 20; each page is given
    // what is left, and none starts once nothing is.
    expect(timeouts).toEqual([
      18_000, 17_000, 16_000, 15_000, 14_000, 13_000, 12_000, 11_000, 10_000,
      9_000, 8_000, 7_000, 6_000, 5_000, 4_000, 3_000, 2_000, 1_000,
    ]);
  });

  test("a page the deadline cuts off marks the list unfinished; a page that fails before it fails the read", async () => {
    const cut = timed((_, page) => {
      if (page === 1) {
        throw new OutboundRefusedError("unreachable", "timed out", {
          timedOut: true,
        });
      }
    });
    const listed = await cut.read();
    expect(listed.tools.map((tool) => tool.name)).toEqual(["first"]);
    expect(listed.incomplete).toBe("unfinished");
    const refused = timed((_, page) => {
      if (page === 1) throw new OutboundRefusedError("unreachable", "reset");
    });
    expect(await reasonOf(refused.read())).toBe("unreachable");
  });

  test("a tool is read-only only where the server sets readOnlyHint to true", async () => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [
        [
          { name: "read", annotations: { readOnlyHint: true } },
          { name: "write_false", annotations: { readOnlyHint: false } },
          { name: "write_unsaid", annotations: { title: "Write" } },
          { name: "write_bare" },
          { name: "write_string", annotations: { readOnlyHint: "true" } },
        ],
      ],
    });
    const { tools } = await listTools(d, {
      url: FAKE_MCP_URL,
      serverName: "tracker",
      token: FAKE_TOKEN,
    });
    expect(tools.map((tool) => [tool.name, tool.readOnly])).toEqual([
      ["read", true],
      ["write_false", false],
      ["write_unsaid", false],
      ["write_bare", false],
      ["write_string", false],
    ]);
  });

  test("the first tool whose hint is not a boolean is named, as JSON", async () => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [
        [
          { name: "clean", annotations: { readOnlyHint: true } },
          { name: "h_one", annotations: { destructiveHint: 1 } },
          { name: "h_str", annotations: { readOnlyHint: "true" } },
        ],
      ],
    });
    expect(
      (
        await listTools(d, {
          url: FAKE_MCP_URL,
          serverName: "tracker",
          token: FAKE_TOKEN,
        })
      ).unlistable,
    ).toEqual({ tool: "h_one", hint: "destructiveHint", value: "1" });
  });

  test("a clean list names no tool", async () => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [
        [
          { name: "read", annotations: { readOnlyHint: true } },
          {
            name: "write",
            annotations: { readOnlyHint: false, openWorldHint: true },
          },
          { name: "bare" },
        ],
      ],
    });
    expect(
      (
        await listTools(d, {
          url: FAKE_MCP_URL,
          serverName: "tracker",
          token: FAKE_TOKEN,
        })
      ).unlistable,
    ).toBeNull();
  });

  test("a tool left out by its name still names the list as unreadable, cut at 200", async () => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages: [
        [
          {
            name: `<b>${"n".repeat(250)}`,
            annotations: { idempotentHint: "<img src=x>".padEnd(250, "v") },
          },
        ],
      ],
    });
    const listed = await listTools(d, {
      url: FAKE_MCP_URL,
      serverName: "tracker",
      token: FAKE_TOKEN,
    });
    expect(listed.skipped).toBe(1);
    expect(listed.unlistable).toEqual({
      tool: "<b>nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn",
      hint: "idempotentHint",
      value:
        '"<img src=x>vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv',
    });
    expect(listed.unlistable?.tool.length).toBe(200);
    expect(listed.unlistable?.value.length).toBe(200);
  });

  const GRIN = "😀";
  const listOf = async (toolPages: unknown[][]) => {
    const { deps: d } = deps({
      oauth: false,
      accepted: [FAKE_TOKEN],
      toolPages,
    });
    return listTools(d, {
      url: FAKE_MCP_URL,
      serverName: "tracker",
      token: FAKE_TOKEN,
    });
  };

  test("a hint value cut at 200 leaves out the emoji it would split", async () => {
    const listed = await listOf([
      [
        {
          name: "h_emoji",
          annotations: { readOnlyHint: "a".repeat(198) + GRIN },
        },
      ],
    ]);
    expect(listed.unlistable).toEqual({
      tool: "h_emoji",
      hint: "readOnlyHint",
      value: `"${"a".repeat(198)}`,
    });
  });

  test("a tool name cut at 200 leaves out the emoji it would split", async () => {
    const listed = await listOf([
      [{ name: "a".repeat(199) + GRIN, annotations: { openWorldHint: 1 } }],
    ]);
    expect(listed.skipped).toBe(1);
    expect(listed.unlistable).toEqual({
      tool: "a".repeat(199),
      hint: "openWorldHint",
      value: "1",
    });
  });

  test("a description cut at 1024 leaves out the emoji it would split", async () => {
    const listed = await listOf([
      [
        { name: "split", description: "d".repeat(1023) + GRIN },
        { name: "whole", description: "d".repeat(1022) + GRIN },
      ],
    ]);
    expect(listed.tools.map((tool) => tool.description)).toEqual([
      "d".repeat(1023),
      "d".repeat(1022) + GRIN,
    ]);
  });

  test("a surrogate alone in a description is stored as U+FFFD", async () => {
    const listed = await listOf([
      [{ name: "alone", description: `a${GRIN.charAt(0)}b` }],
    ]);
    expect(listed.tools[0]?.description).toBe(
      `a${String.fromCharCode(0xfffd)}b`,
    );
  });

  test("a tool named with a high surrogate alone is left out", async () => {
    const listed = await listOf([
      [{ name: `n${GRIN.charAt(0)}m` }, { name: "search" }],
    ]);
    expect(listed.tools.map((tool) => tool.name)).toEqual(["search"]);
    expect(listed.skipped).toBe(1);
  });

  test("a tool named with a low surrogate alone is left out", async () => {
    const listed = await listOf([
      [{ name: `n${GRIN.charAt(1)}m` }, { name: "search" }],
    ]);
    expect(listed.tools.map((tool) => tool.name)).toEqual(["search"]);
    expect(listed.skipped).toBe(1);
  });

  test("a tool named with a whole emoji is kept", async () => {
    const listed = await listOf([[{ name: `n${GRIN}m` }]]);
    expect(listed.tools.map((tool) => tool.name)).toEqual([`n${GRIN}m`]);
    expect(listed.skipped).toBe(0);
  });

  test("annotations that are not an object name the list as unreadable, as the session's client reads it", async () => {
    const named = async (annotations: unknown) =>
      (await listOf([[{ name: "t", annotations }]])).unlistable;
    expect(await named(null)).toEqual({
      tool: "t",
      hint: "annotations",
      value: "null",
    });
    expect(await named("x")).toEqual({
      tool: "t",
      hint: "annotations",
      value: '"x"',
    });
    expect(await named([])).toEqual({
      tool: "t",
      hint: "annotations",
      value: "[]",
    });
    expect(await named(5)).toEqual({
      tool: "t",
      hint: "annotations",
      value: "5",
    });
    expect(await named({})).toBeNull();
  });
});

describe("exchangeCode", () => {
  const VERIFIER = "example-verifier-not-real";
  // The verifier with its first letter as a JSON escape, which a search of
  // the raw text misses.
  const ESCAPED_VERIFIER = "\\u0065xample-verifier-not-real";

  async function exchange(answer: NonNullable<FakeRemoteOptions["token"]>) {
    const { deps: d } = deps({ token: answer });
    const pin = (await discover(d, FAKE_MCP_URL)).oauth
      ?.pin as WorkspaceMcpOAuthPin;
    return exchangeCode(d, {
      pin,
      client: { registration: "dcr", clientId: "c1", authMethod: "none" },
      clientSecret: null,
      code: "example-code",
      verifier: VERIFIER,
      redirectUri: "https://console.example.com/cb",
      now: new Date(),
    });
  }

  test("an error body that escapes the verifier is still refused", async () => {
    expect(
      await reasonOf(
        exchange(() => ({
          status: 400,
          text: `{"error":"invalid_grant","hint":"${ESCAPED_VERIFIER}"}`,
        })),
      ),
    ).toBe("credential_reflected");
  });

  test("a granted scope that carries the verifier is refused", async () => {
    for (const scope of [`read ${VERIFIER}`, ESCAPED_VERIFIER]) {
      expect(
        await reasonOf(
          exchange(() => ({
            status: 200,
            text: `{"access_token":"a1","token_type":"Bearer","scope":"${scope}"}`,
          })),
        ),
      ).toBe("credential_reflected");
    }
  });

  test("a NUL in the granted scope of a token answer fails the exchange as mcp_failed", async () => {
    expect(
      await reasonOf(
        exchange(() => ({
          status: 200,
          json: {
            access_token: "a1",
            token_type: "Bearer",
            scope: `read${String.fromCharCode(0)}`,
          },
        })),
      ),
    ).toBe("mcp_failed");
  });

  test("a lone surrogate in the granted scope or the refresh token fails the exchange as mcp_failed", async () => {
    const lone = "😀".charAt(0);
    for (const extra of [
      { scope: `read${lone}` },
      { refresh_token: `r${lone}` },
    ]) {
      expect(
        await reasonOf(
          exchange(() => ({
            status: 200,
            json: { access_token: "a1", token_type: "Bearer", ...extra },
          })),
        ),
      ).toBe("mcp_failed");
    }
  });

  test("an OAuth error code outside RFC 6749's characters is not repeated", async () => {
    try {
      await exchange(() => ({
        status: 400,
        json: { error: 'bad"code' },
      }));
      throw new Error("answered normally");
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceMcpRemoteError);
      const refused = error as WorkspaceMcpRemoteError;
      expect(refused.oauthError).toBeNull();
      expect(refused.message).toBe("The token endpoint answered 400");
    }
  });
});

describe("a token answer PostgreSQL cannot keep", () => {
  const NUL = String.fromCharCode(0);
  const LONE = "😀".charAt(0);
  // What a form encoder makes of a lone surrogate.
  const FFFD = String.fromCharCode(0xfffd);
  const client = {
    registration: "dcr",
    clientId: "c1",
    authMethod: "none",
  } as const;
  const refused: Record<string, string>[] = [
    { scope: `read${NUL}` },
    { scope: `read${LONE}` },
    ...["access_token", "refresh_token"].flatMap((field) => [
      { [field]: `x${NUL}` },
      { [field]: `x${LONE}` },
    ]),
  ];

  async function pinned(fields: Record<string, string>) {
    const made = deps({
      token: () => ({
        status: 200,
        json: { access_token: "a1", token_type: "Bearer", ...fields },
      }),
    });
    const pin = (await discover(made.deps, FAKE_MCP_URL)).oauth
      ?.pin as WorkspaceMcpOAuthPin;
    return { ...made, pin };
  }

  const refresh = (made: Awaited<ReturnType<typeof pinned>>) =>
    refreshTokens(made.deps, {
      pin: made.pin,
      client,
      clientSecret: null,
      refreshToken: "r0",
      now: new Date(),
    });

  test("a refresh answer with a NUL or a lone surrogate fails as mcp_failed", async () => {
    expect(await reasonOf(refresh(await pinned({})))).toBe("answered normally");
    for (const fields of refused) {
      expect(await reasonOf(refresh(await pinned(fields)))).toBe("mcp_failed");
    }
  });

  test("a refused refresh answer revokes nothing: the token in use may be the one it holds", async () => {
    for (const fields of refused) {
      const made = await pinned(fields);
      await reasonOf(refresh(made));
      expect(made.remote.revoked).toEqual([]);
    }
  });

  test("a refused code exchange gives back what came: the refresh token, else the access token", async () => {
    for (const fields of refused) {
      const made = await pinned(fields);
      expect(
        await reasonOf(
          exchangeCode(made.deps, {
            pin: made.pin,
            client,
            clientSecret: null,
            code: "example-code",
            verifier: "example-verifier-not-real",
            redirectUri: "https://console.example.com/cb",
            now: new Date(),
          }),
        ),
      ).toBe("mcp_failed");
      const sent = fields.refresh_token ?? fields.access_token ?? "a1";
      expect(made.remote.revoked).toEqual([sent.replace(LONE, FFFD)]);
    }
  });
});
