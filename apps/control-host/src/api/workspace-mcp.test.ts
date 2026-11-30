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
import {
  startFakeResponsesServer,
  textResponse,
} from "@werft-ai/testkit/fake-responses";
import { OidcUnavailableError } from "./oidc/errors.ts";
import {
  createProviderRequest,
  type NetworkPolicy,
  type PinnedRequest,
} from "./oidc/provider-http.ts";
import {
  connectionEndpointProblem,
  connectionModelsOutbound,
  publicConnectionOutbound,
  workspaceMcpHostsFromEnv,
  workspaceMcpListed,
  workspaceMcpOutbound,
  workspaceMcpRedirectUri,
  workspaceMcpServerUrlProblem,
} from "./workspace-mcp.ts";

describe("workspaceMcpHostsFromEnv", () => {
  test("neither list set means no workspace server can be registered", () => {
    expect(workspaceMcpHostsFromEnv({})).toBeNull();
    expect(
      workspaceMcpHostsFromEnv({
        EGRESS_CREDENTIAL_ALLOWLIST: " , ",
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "",
      }),
    ).toBeNull();
  });

  test("entries are read the way the egress proxy reads them", () => {
    expect(
      workspaceMcpHostsFromEnv({
        EGRESS_CREDENTIAL_ALLOWLIST:
          " MCP.Example.com:443 , tracker.example.com.:0443",
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "[FD00::1]:8080,mcp.lan:8080",
      }),
    ).toEqual({
      credential: [
        "mcp.example.com:443",
        "tracker.example.com:443",
        "fd00::1:8080",
        "mcp.lan:8080",
      ],
      private: ["fd00::1:8080", "mcp.lan:8080"],
    });
  });

  test("a host on both lists is held to the public one", () => {
    const hosts = workspaceMcpHostsFromEnv({
      EGRESS_CREDENTIAL_ALLOWLIST: "mcp.lan:8080",
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "mcp.lan:8080",
    });
    expect(hosts?.private).toEqual([]);
    expect(
      hosts && connectionEndpointProblem(hosts, "http://mcp.lan:8080/mcp"),
    ).toBe("url_insecure");
  });

  test("an entry the egress proxy refuses allows nothing", () => {
    const hosts = workspaceMcpHostsFromEnv({
      EGRESS_CREDENTIAL_ALLOWLIST:
        "[fd00::1:443],mcp.example.com,zero.example.com:0,word.example.com:https,:443",
    });
    expect(hosts).toBeNull();
    const kept = workspaceMcpHostsFromEnv({
      EGRESS_CREDENTIAL_ALLOWLIST: "[fd00::1:443],mcp.example.com:443",
    });
    expect(kept?.credential).toEqual(["mcp.example.com:443"]);
    // Read as a host:port string, [fd00::1:443] would name [fd00::1]:443.
    expect(
      kept && connectionEndpointProblem(kept, "https://[fd00::1]:443/mcp"),
    ).toBe("host_not_allowed");
  });

  test("the console's credential hosts are the list registration checks", () => {
    const hosts = workspaceMcpHostsFromEnv({
      EGRESS_CREDENTIAL_ALLOWLIST: " API.Anthropic.com:443, ,github.com.:443",
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "fake-messages:4010,github.com:443",
    });
    expect(hosts?.credential).toEqual([
      "api.anthropic.com:443",
      "github.com:443",
      "fake-messages:4010",
    ]);
    expect(
      hosts &&
        connectionEndpointProblem(hosts, "https://api.anthropic.com/mcp"),
    ).toBeNull();
  });
});

describe("connectionEndpointProblem", () => {
  const hosts = workspaceMcpHostsFromEnv({
    EGRESS_CREDENTIAL_ALLOWLIST: "mcp.example.com:443",
    EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "mcp.lan:8080",
  });
  const cases: [string, string | null][] = [
    ["https://mcp.example.com/v1/mcp", null],
    ["https://MCP.example.com.:443/v1/mcp", null],
    ["http://mcp.lan:8080/mcp", null],
    ["https://mcp.lan:8080/mcp", null],
    ["http://mcp.example.com/v1/mcp", "url_insecure"],
    ["http://mcp.lan/mcp", "url_insecure"],
    ["ftp://mcp.lan:8080/mcp", "url_insecure"],
    ["https://other.example.com/mcp", "host_not_allowed"],
    ["https://mcp.example.com:8443/mcp", "host_not_allowed"],
  ];
  for (const [url, problem] of cases) {
    test(`${url} is ${problem ?? "allowed"}`, () => {
      expect(connectionEndpointProblem(hosts, url)).toBe(problem);
    });
  }

  test("no list set refuses every URL", () => {
    expect(
      connectionEndpointProblem(null, "https://mcp.example.com/v1/mcp"),
    ).toBe("credential_allowlist_unset");
  });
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

describe("workspaceMcpListed", () => {
  const hosts = workspaceMcpHostsFromEnv({
    EGRESS_CREDENTIAL_ALLOWLIST: "mcp.example.com:443,both.lan:8080",
    EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "mcp.lan:8080,both.lan:8080",
  });
  const cases: [string, "public" | "private" | null][] = [
    ["https://MCP.example.com.:443/v1/mcp", "public"],
    ["http://mcp.lan:8080/mcp", "private"],
    // A host on both lists is held to the public one, as the proxy holds it.
    ["https://both.lan:8080/mcp", "public"],
    ["https://mcp.example.com:8443/mcp", null],
    ["https://mcp.atlassian.com/v2/mcp", null],
  ];
  for (const [url, listed] of cases) {
    test(`${url} is ${listed ?? "on neither"}`, () => {
      expect(workspaceMcpListed(hosts, url)).toBe(listed);
    });
  }

  test("with no list set every host is on neither", () => {
    expect(workspaceMcpListed(null, "https://mcp.example.com/")).toBeNull();
  });
});

describe("workspaceMcpOutbound", () => {
  const hosts = workspaceMcpHostsFromEnv({
    EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "mcp.lan:8080",
  });

  test("sends under the narrow policy and hands the answer back", async () => {
    const seen: { url: string; init: unknown; policy: NetworkPolicy }[] = [];
    const request: PinnedRequest = async (url, init, policy) => {
      seen.push({ url, init, policy });
      return { status: 200, text: "{}", headers: new Headers({ "x-a": "1" }) };
    };
    const response = await workspaceMcpOutbound(
      hosts,
      request,
    )({
      url: "http://mcp.lan:8080/mcp",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-a")).toBe("1");
    expect(seen).toEqual([
      {
        url: "http://mcp.lan:8080/mcp",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
        policy: {
          plainHttp: "refuse",
          privateHosts: ["mcp.lan:8080"],
          privateHostsStayPrivate: true,
        },
      },
    ]);
  });

  test("with no list the policy has no private host", async () => {
    let policy = null as NetworkPolicy | null;
    const request: PinnedRequest = async (_url, _init, given) => {
      policy = given;
      return { status: 204, text: "", headers: new Headers() };
    };
    await workspaceMcpOutbound(
      null,
      request,
    )({ url: "https://a.example/", method: "GET" });
    expect(policy).toEqual({
      plainHttp: "refuse",
      privateHosts: [],
      privateHostsStayPrivate: true,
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
      const caught = await workspaceMcpOutbound(
        hosts,
        request,
      )({
        url: "https://a.example/",
        method: "GET",
      }).catch((error: unknown) => error);
      expect(caught).toBeInstanceOf(OutboundRefusedError);
      expect((caught as OutboundRefusedError).reason).toBe(reason);
    });
  }
});

describe("a host on the operator's private list and the installation's own", () => {
  // Where a private server's authorization server on another origin, and a
  // server from before the network column, are sent to.
  const hosts = workspaceMcpHostsFromEnv({
    EGRESS_CREDENTIAL_ALLOWLIST: "auth.example:443",
    EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "auth.lan:8080,egress-proxy:3129",
  });
  function sending(
    answers: Record<string, string[]>,
    own: ReadonlySet<string> | null,
    under: typeof workspaceMcpOutbound = workspaceMcpOutbound,
  ) {
    const sent: string[] = [];
    let asked = 0;
    const outbound = under(
      hosts,
      createProviderRequest({
        lookup: async (host) =>
          (answers[host] ?? []).map((address) => ({ address, family: 4 })),
        fetch: (async (target: URL | string) => {
          sent.push(String(target));
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch,
      }),
      async () => {
        asked += 1;
        return own;
      },
    );
    const reasonOf = (url: string) =>
      outbound({ url, method: "POST", body: "{}" }).then(
        () => "sent",
        (error: unknown) =>
          error instanceof OutboundRefusedError ? error.reason : "thrown",
      );
    return { sent, asked: () => asked, reasonOf };
  }
  const OWN = new Set(["egress-proxy", "172.30.0.6", "10.244.46.3"]);

  test("one that answers with an address of the installation's own is not sent to, by one answer of several or by its name", async () => {
    for (const answers of [
      { "auth.lan": ["10.244.46.3"] },
      { "auth.lan": ["10.0.0.5", "10.244.46.3"] },
      { "auth.lan": ["172.30.0.6"] },
    ]) {
      const { sent, reasonOf } = sending(answers, OWN);
      expect(await reasonOf("http://auth.lan:8080/token")).toBe(
        "address_not_allowed",
      );
      expect(sent).toEqual([]);
    }
    // Listed by the operator under the component's own name, at an address
    // no report holds yet.
    const byName = sending({ "egress-proxy": ["10.9.9.9"] }, OWN);
    expect(await byName.reasonOf("http://egress-proxy:3129/token")).toBe(
      "address_not_allowed",
    );
    expect(byName.sent).toEqual([]);
  });

  test("one that answers with a loopback address is not sent to, whichever of them: every one arrives at this process", async () => {
    for (const answers of [
      { "auth.lan": ["127.0.0.2"] },
      { "auth.lan": ["10.0.0.5", "127.8.9.10"] },
      { "auth.lan": ["::ffff:127.0.0.53"] },
    ]) {
      // No loopback address among the installation's own, as when the
      // interface is given as another of them.
      const { sent, reasonOf } = sending(answers, OWN);
      expect(await reasonOf("http://auth.lan:8080/token")).toBe(
        "address_not_allowed",
      );
      expect(sent).toEqual([]);
    }
  });

  test("one that answers outside is sent to, and nothing is sent while the installation's hosts cannot be told", async () => {
    const outside = sending({ "auth.lan": ["10.0.0.5"] }, OWN);
    expect(await outside.reasonOf("http://auth.lan:8080/token")).toBe("sent");
    expect(outside.sent).toEqual(["http://10.0.0.5:8080/token"]);
    const unknown = sending({ "auth.lan": ["10.0.0.5"] }, null);
    expect(await unknown.reasonOf("http://auth.lan:8080/token")).toBe(
      "unreachable",
    );
    expect(unknown.sent).toEqual([]);
  });

  test("a model connection from before its network was written down is asked for its models under the same rule", async () => {
    const cases: [
      Record<string, string[]>,
      ReadonlySet<string> | null,
      string,
    ][] = [
      [{ "auth.lan": ["10.244.46.3"] }, OWN, "address_not_allowed"],
      [{ "egress-proxy": ["10.9.9.9"] }, OWN, "address_not_allowed"],
      [{ "auth.lan": ["127.0.0.2"] }, OWN, "address_not_allowed"],
      [{ "auth.lan": ["10.0.0.5"] }, null, "unreachable"],
      [{ "auth.lan": ["10.0.0.5"] }, OWN, "sent"],
    ];
    for (const [answers, own, reason] of cases) {
      const { sent, reasonOf } = sending(
        answers,
        own,
        connectionModelsOutbound,
      );
      const host = Object.keys(answers)[0] as string;
      const port = host === "auth.lan" ? 8080 : 3129;
      expect([
        answers,
        await reasonOf(`http://${host}:${port}/v1/models`),
      ]).toEqual([answers, reason]);
      expect(sent).toHaveLength(reason === "sent" ? 1 : 0);
    }
  });

  test("a model connection's public host is judged against the installation's own on every request, and waits while they cannot be told", async () => {
    const PUBLIC_OWN = new Set(["93.184.216.34"]);
    for (const under of [
      connectionModelsOutbound,
      (
        _: unknown,
        request: PinnedRequest,
        own: () => Promise<ReadonlySet<string> | null>,
      ) => publicConnectionOutbound(own, request),
    ] as (typeof workspaceMcpOutbound)[]) {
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
        const { sent, reasonOf } = sending(answers, own, under);
        expect([
          answers,
          own,
          await reasonOf("https://auth.example/v1/models"),
        ]).toEqual([answers, own, reason]);
        expect(sent).toHaveLength(reason === "sent" ? 1 : 0);
      }
    }
  });

  test("a public host is not asked about: it goes out with the installation's hosts unknown", async () => {
    const { sent, asked, reasonOf } = sending(
      { "auth.example": ["93.184.216.34"] },
      null,
    );
    expect(await reasonOf("https://auth.example/token")).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(asked()).toBe(0);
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
  const privateTo = (url: string) =>
    workspaceMcpHostsFromEnv({
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: new URL(url).host,
    });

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
        connectionModelsOutbound(privateTo(server.url)),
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

  test("reads the fake OpenAI list with a bearer key, leaving out what no agent talks to", async () => {
    const server = startFakeResponsesServer(textResponse("ok"));
    try {
      const listed = await listProviderModels(
        {
          kind: "openai_responses",
          endpoint: `${server.url}/`,
          auth: { kind: "api_key", value: KEY, ref },
        },
        connectionModelsOutbound(privateTo(server.url)),
      );
      expect(listed).toEqual({
        models: [
          { id: "gpt-5.5", display_name: null },
          { id: "o4-mini", display_name: null },
        ],
        skipped: 4,
        truncated: false,
      });
      expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    } finally {
      server.stop();
    }
  });

  test("a loopback provider off the private list is never called", async () => {
    const server = startFakeResponsesServer(textResponse("ok"));
    try {
      let refused: unknown;
      try {
        await listProviderModels(
          {
            kind: "openai_responses",
            endpoint: server.url,
            auth: { kind: "api_key", value: KEY, ref },
          },
          connectionModelsOutbound(
            workspaceMcpHostsFromEnv({
              EGRESS_CREDENTIAL_ALLOWLIST: new URL(server.url).host,
            }),
          ),
        );
      } catch (error) {
        refused = error;
      }
      expect(refused instanceof ModelDiscoveryError).toBe(true);
      expect((refused as ModelDiscoveryError).reason).toBe(
        "address_not_allowed",
      );
      expect(server.requests).toHaveLength(0);
    } finally {
      server.stop();
    }
  });
});
