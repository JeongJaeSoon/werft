import { describe, expect, test } from "bun:test";
import {
  listProviderModels,
  ModelDiscoveryError,
  OutboundRefusedError,
} from "@werft-ai/platform";
import {
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import { OidcUnavailableError } from "../../../oidc/errors.ts";
import {
  createProviderRequest,
  type NetworkPolicy,
  type PinnedRequest,
} from "../../../oidc/provider-http.ts";
import { outboundUnder } from "../../../outbound-http.ts";
import {
  carriedPrivateHostsFromEnv,
  connectionEndpointProblem,
  credentialListNotes,
  publicConnectionOutbound,
  workspaceMcpOutbound,
  workspaceMcpPolicy,
  workspaceMcpRedirectUri,
  workspaceMcpServerUrlProblem,
} from "./workspace-mcp.ts";

describe("carriedPrivateHostsFromEnv", () => {
  test("the private list's entries, read the way the egress proxy read them", () => {
    expect(carriedPrivateHostsFromEnv({})).toEqual([]);
    expect(
      carriedPrivateHostsFromEnv({
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST:
          " [FD00::1]:8080 , mcp.lan:8080,Fake-Git.:03000",
      }),
    ).toEqual(["fd00::1:8080", "mcp.lan:8080", "fake-git:3000"]);
  });

  test("a host on the public list too is not carried: the proxy held it to the public rules", () => {
    expect(
      carriedPrivateHostsFromEnv({
        EGRESS_CREDENTIAL_ALLOWLIST: "mcp.lan:8080",
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "mcp.lan:8080,fake-git:3000",
      }),
    ).toEqual(["fake-git:3000"]);
  });

  test("an entry the egress proxy refused is not carried", () => {
    expect(
      carriedPrivateHostsFromEnv({
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST:
          "[fd00::1:443],mcp.lan,zero.lan:0,word.lan:https,:443,fake-git:3000",
      }),
    ).toEqual(["fake-git:3000"]);
  });
});

describe("credentialListNotes", () => {
  test("names each list still set, the private one as read for the carry alone", () => {
    expect(credentialListNotes({})).toEqual([]);
    expect(
      credentialListNotes({
        EGRESS_CREDENTIAL_ALLOWLIST: " ",
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "",
      }),
    ).toEqual([]);
    expect(
      credentialListNotes({
        EGRESS_CREDENTIAL_ALLOWLIST: "api.anthropic.com:443",
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "fake-git:3000",
      }),
    ).toEqual([
      "EGRESS_CREDENTIAL_ALLOWLIST opens nothing and is read only to leave its hosts out of what EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST keeps as private; remove it with that list",
      "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST opens nothing and is read only to keep the connections, repositories and MCP servers it names as private; remove it once they are kept",
    ]);
  });
});

describe("connectionEndpointProblem", () => {
  // No list is asked: a private host is a connection registered as private,
  // which is not judged here.
  const cases: [string, string | null][] = [
    ["https://mcp.example.com/v1/mcp", null],
    ["https://MCP.example.com.:443/v1/mcp", null],
    ["https://mcp.lan:8080/mcp", null],
    ["http://mcp.lan:8080/mcp", "url_insecure"],
    ["http://mcp.example.com/v1/mcp", "url_insecure"],
    ["ftp://mcp.lan:8080/mcp", "url_insecure"],
  ];
  for (const [url, problem] of cases) {
    test(`${url} is ${problem ?? "allowed"}`, () => {
      expect(connectionEndpointProblem(url)).toBe(problem);
    });
  }
});

describe("workspaceMcpServerUrlProblem", () => {
  const cases: [string, "url_insecure" | "url_invalid" | null][] = [
    ["https://mcp.atlassian.com/v2/mcp", null],
    ["https://MCP.Other.example.:8443/mcp", null],
    // Plain http is told once the name resolves: a private server only.
    ["http://mcp.lan:8080/mcp", null],
    ["http://10.0.0.9:8080/mcp", null],
    ["http://example.com/mcp", null],
    ["ftp://mcp.lan:8080/mcp", "url_insecure"],
    // The proxy dials an https upstream by name only.
    ["https://10.0.0.5/mcp", "url_invalid"],
    ["https://127.0.0.1/mcp", "url_invalid"],
    ["https://169.254.169.254/", "url_invalid"],
    ["https://[::1]/mcp", "url_invalid"],
    ["https://0x7f.1/mcp", "url_invalid"],
  ];
  for (const [url, problem] of cases) {
    test(`${url} is ${problem ?? "allowed"}`, () => {
      expect(workspaceMcpServerUrlProblem(url)).toBe(problem);
    });
  }
});

describe("workspaceMcpOutbound", () => {
  test("sends under the public policy, with no private host, and hands the answer back", async () => {
    const seen: { url: string; init: unknown; policy: NetworkPolicy }[] = [];
    const request: PinnedRequest = async (url, init, policy) => {
      seen.push({ url, init, policy });
      return {
        status: 200,
        text: "{}",
        bytes: Buffer.from("{}"),
        headers: new Headers({ "x-a": "1" }),
      };
    };
    const response = await workspaceMcpOutbound(request)({
      url: "https://mcp.example.com/mcp",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-a")).toBe("1");
    expect(seen).toEqual([
      {
        url: "https://mcp.example.com/mcp",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
        policy: { plainHttp: "refuse", privateHosts: [] },
      },
    ]);
    expect(workspaceMcpPolicy()).toEqual({
      plainHttp: "refuse",
      privateHosts: [],
    });
  });

  const failures: [string, unknown, OutboundRefusedError["reason"]][] = [
    [
      "a refused address",
      new OidcUnavailableError("address_not_allowed", "no"),
      "address_not_allowed",
    ],
    ["a 5xx", new OidcUnavailableError("answered", "500"), "answered"],
    [
      "a timeout",
      new OidcUnavailableError("unreachable", "timeout"),
      "unreachable",
    ],
    ["anything else", new TypeError("boom"), "unreachable"],
  ];
  for (const [what, thrown, reason] of failures) {
    test(`${what} is ${reason}`, async () => {
      const request: PinnedRequest = async () => {
        throw thrown;
      };
      const caught = await workspaceMcpOutbound(request)({
        url: "https://a.example/",
        method: "GET",
      }).catch((error: unknown) => error);
      expect(caught).toBeInstanceOf(OutboundRefusedError);
      expect((caught as OutboundRefusedError).reason).toBe(reason);
    });
  }
});

describe("a model connection's public host and the installation's own", () => {
  function sending(
    answers: Record<string, string[]>,
    own: ReadonlySet<string> | null,
  ) {
    const sent: string[] = [];
    const outbound = publicConnectionOutbound(
      async () => own,
      createProviderRequest({
        lookup: async (host) =>
          (answers[host] ?? []).map((address) => ({ address, family: 4 })),
        fetch: (async (target: URL | string) => {
          sent.push(String(target));
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch,
      }),
    );
    const reasonOf = (url: string) =>
      outbound({ url, method: "POST", body: "{}" }).then(
        () => "sent",
        (error: unknown) =>
          error instanceof OutboundRefusedError ? error.reason : "thrown",
      );
    return { sent, reasonOf };
  }

  test("is judged against the installation's own on every request, and waits while they cannot be told", async () => {
    const PUBLIC_OWN = new Set(["93.184.216.34"]);
    const cases: [
      Record<string, string[]>,
      ReadonlySet<string> | null,
      string,
    ][] = [
      [
        { "auth.example": ["93.184.216.34"] },
        PUBLIC_OWN,
        "address_not_allowed",
      ],
      [
        { "auth.example": ["93.184.216.35", "93.184.216.34"] },
        PUBLIC_OWN,
        "address_not_allowed",
      ],
      [
        { "auth.example": ["93.184.216.35"] },
        null,
        "installation_hosts_pending",
      ],
      [{ "auth.example": ["10.0.0.5"] }, null, "address_not_allowed"],
      [{ "auth.example": ["93.184.216.35"] }, PUBLIC_OWN, "sent"],
    ];
    for (const [answers, own, reason] of cases) {
      const { sent, reasonOf } = sending(answers, own);
      expect([
        answers,
        own,
        await reasonOf("https://auth.example/v1/models"),
      ]).toEqual([answers, own, reason]);
      expect(sent).toHaveLength(reason === "sent" ? 1 : 0);
    }
  });

  // A connection from before its network was written down goes this way
  // too: a private address is refused whatever list once named it.
  test("a private address is refused, and plain http is not sent", async () => {
    const OWN = new Set(["172.30.0.6"]);
    for (const url of [
      "https://auth.lan:8080/v1/models",
      "http://auth.lan:8080/v1/models",
    ]) {
      const { sent, reasonOf } = sending({ "auth.lan": ["10.0.0.5"] }, OWN);
      expect(await reasonOf(url)).not.toBe("sent");
      expect(sent).toEqual([]);
    }
  });
});

describe("workspaceMcpRedirectUri", () => {
  test("is the server's own callback page, or null with no console origin", () => {
    expect(workspaceMcpRedirectUri("https://console.example.com", "abc")).toBe(
      "https://console.example.com/settings/workspace/mcp-servers/abc/callback",
    );
    expect(workspaceMcpRedirectUri(null, "abc")).toBeNull();
  });
});

describe("a connection's model list over the outbound policy", () => {
  const KEY = "example-model-key";
  const ref = { stored: "connection:fake" } as const;

  test("reads every page of the fake Anthropic list with the key it was given", async () => {
    const server = startFakeAnthropicServer(textReply("x"), {
      models: Array.from({ length: 3 }, (_, index) => ({
        id: `claude-${index}`,
        display_name: `Claude ${index}`,
      })),
      modelsPageMax: 2,
    });
    try {
      const listed = await listProviderModels(
        {
          kind: "anthropic",
          endpoint: server.url,
          auth: { kind: "api_key", value: KEY, ref },
        },
        // The fake listens on loopback: a policy that names it as private.
        outboundUnder({
          plainHttp: "refuse",
          privateHosts: [new URL(server.url).host],
        }),
      );
      expect(listed).toEqual({
        models: [0, 1, 2].map((index) => ({
          id: `claude-${index}`,
          display_name: `Claude ${index}`,
        })),
        skipped: 0,
        truncated: false,
      });
      expect(server.modelRequests.map((request) => request.path)).toEqual([
        "/v1/models?limit=1000",
        "/v1/models?limit=1000&after_id=claude-1",
      ]);
      for (const request of server.modelRequests) {
        expect(request.headers["x-api-key"]).toBe(KEY);
        expect(request.headers["anthropic-version"]).toBe("2023-06-01");
        expect(request.headers.authorization).toBeUndefined();
      }
    } finally {
      server.stop();
    }
  });

  test("a loopback provider from before its network was written down is never called", async () => {
    const server = startFakeAnthropicServer(textReply("x"));
    try {
      let refused: unknown;
      try {
        await listProviderModels(
          {
            kind: "anthropic",
            endpoint: server.url,
            auth: { kind: "api_key", value: KEY, ref },
          },
          publicConnectionOutbound(async () => new Set()),
        );
      } catch (error) {
        refused = error;
      }
      expect(refused instanceof ModelDiscoveryError).toBe(true);
      expect(server.modelRequests).toHaveLength(0);
    } finally {
      server.stop();
    }
  });
});
