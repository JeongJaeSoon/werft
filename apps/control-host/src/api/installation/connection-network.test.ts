import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresCatalogRepositoryStore,
  createPostgresInstallationSettingsStore,
  createPostgresSettingsDocumentStore,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  callerFor,
  createAuthorizationPolicy,
  createSettingsDocumentService,
  OutboundRefusedError,
  publicUpstreamJudge,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import { assembledSource } from "../../testing/assembled-source.ts";
import { createProviderRequest } from "../oidc/provider-http.ts";
import { recordedExchange } from "../oidc/test-support/recorded-exchange.ts";
import {
  carryOperatorPrivateConnections,
  carryOperatorPrivateMcpServers,
  carryOperatorPrivateOnStart,
  carryOperatorPrivateRepositories,
  connectionNetworkCheck,
  judgedOnBeat,
  objectStoreOnBeat,
  privateConnectionAllowsUrl,
  privateConnectionOutbound,
  UNJUDGED_BEAT_MS,
} from "./connection-network.ts";

describe("judgedOnBeat", () => {
  test("holds the last judgment: refused for addresses never reached, and none after one that could not tell or failed", async () => {
    const answers: Array<() => Promise<unknown>> = [
      async () => ({ network: "public" }),
      async () => ({ problem: "unreachable" }),
      async () => ({ network: "private" }),
      async () => ({ problem: "address_not_allowed" }),
      async () => ({ problem: "installation_hosts_unavailable" }),
      async () => ({ problem: "installation_hosts_pending" }),
      async () => {
        throw new Error("lookup failed");
      },
    ];
    const asked: string[] = [];
    const at = judgedOnBeat("http://seaweedfs:8333", async (endpoint) => {
      asked.push(endpoint);
      return (await (answers.shift() as () => Promise<never>)()) as never;
    });
    const seen = [at.network()];
    for (let beat = 0; beat < 7; beat += 1) {
      await at.judge();
      seen.push(at.network());
    }
    expect(seen).toEqual([
      null,
      "public",
      null,
      "private",
      "refused",
      null,
      null,
      null,
    ]);
    expect(new Set(asked)).toEqual(new Set(["http://seaweedfs:8333"]));
  });

  test("a judgment that throws leaves nothing held, whatever the one before it said", async () => {
    const judged = [
      { network: "public" },
      { network: "private" },
      { problem: "address_not_allowed" },
    ];
    for (const before of judged) {
      let throws = false;
      const at = judgedOnBeat("http://seaweedfs:8333", async () => {
        if (throws) throw new Error("lookup failed");
        return before as never;
      });
      await at.judge();
      expect(at.network()).not.toBeNull();
      throws = true;
      await at.judge();
      expect(at.network()).toBeNull();
    }
  });
});

const resolving =
  (answers: Record<string, string[]>, asked: string[] = []) =>
  async (host: string) => {
    asked.push(host);
    const answer = answers[host];
    if (answer === undefined) throw new Error("ENOTFOUND");
    return answer.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
  };
const own = (hosts: readonly string[] | null) => async () => hosts;

describe("connectionNetworkCheck", () => {
  const lookup = resolving({
    "api.example.com": ["93.184.216.34"],
    "llm.corp": ["10.0.0.5", "fd12::5"],
    "mixed.corp": ["10.0.0.5", "93.184.216.34"],
    "rebound.corp": ["169.254.169.254"],
    "local.corp": ["127.0.0.1"],
    "db.corp": ["10.0.0.7"],
    postgres: ["10.0.0.9"],
    "10.0.0.5": ["10.0.0.5"],
    "93.184.216.34": ["93.184.216.34"],
    "nothing.corp": [],
  });
  const check = connectionNetworkCheck(own(["postgres", "10.0.0.7"]), lookup);

  test("the network is what every address of the name is", async () => {
    expect(await check("https://api.example.com")).toEqual({
      network: "public",
    });
    expect(await check("http://llm.corp:4000/v1")).toEqual({
      network: "private",
    });
    expect(await check("http://10.0.0.5:4000")).toEqual({ network: "private" });
  });

  test("mixed answers, what is never reached, and the installation's own hosts may not be registered", async () => {
    for (const endpoint of [
      "http://mixed.corp:4000",
      "http://rebound.corp:4000",
      "http://local.corp:4000",
      // By what it resolves to, and by its own name.
      "http://db.corp:4000",
      "http://postgres:5432",
      "http://metadata.google.internal",
    ]) {
      expect([endpoint, await check(endpoint)]).toEqual([
        endpoint,
        { problem: "address_not_allowed" },
      ]);
    }
  });

  test("a metadata name or one of the installation's own is refused before it is looked up", async () => {
    const asked: string[] = [];
    const early = connectionNetworkCheck(
      own(["postgres"]),
      resolving({ postgres: ["10.0.0.9"] }, asked),
    );
    for (const endpoint of [
      "http://metadata.google.internal",
      "http://Metadata.:80",
      "http://POSTGRES.:5432",
    ]) {
      expect(await early(endpoint)).toEqual({ problem: "address_not_allowed" });
    }
    expect(asked).toEqual([]);
  });

  test("the installation's hosts are asked again after the endpoint resolves", async () => {
    // The proxy restarts at a new address while the endpoint is looked up.
    const lists = [
      ["egress-proxy", "172.20.0.6"],
      ["egress-proxy", "172.20.0.6", "172.20.0.9"],
    ];
    let calls = 0;
    const moving = connectionNetworkCheck(
      async () => lists[Math.min(calls++, 1)] ?? null,
      resolving({ "rebound.corp": ["172.20.0.9"] }),
    );
    expect(await moving("http://rebound.corp:4000/mcp")).toEqual({
      problem: "address_not_allowed",
    });
  });

  test("a name that does not resolve is unreachable", async () => {
    expect(await check("http://unknown.corp:4000")).toEqual({
      problem: "unreachable",
    });
    expect(await check("http://nothing.corp:4000")).toEqual({
      problem: "unreachable",
    });
  });

  test("a private endpoint refused for hosts that cannot be told carries why, where something says; nothing is asked for one that is judged", async () => {
    let asked = 0;
    const refused = new Error("refused");
    const why =
      (cause: "database_function_refused" | null) => (error: unknown) => {
        asked += 1;
        expect(error).toBe(refused);
        return cause;
      };
    // Hosts that cannot be told because something asked for this call threw.
    const failing = async (watch?: { failed?: (error: unknown) => void }) => {
      watch?.failed?.(refused);
      return null;
    };
    const blind = (cause: "database_function_refused" | null) =>
      connectionNetworkCheck(failing, lookup, why(cause));
    expect(
      await blind("database_function_refused")("http://llm.corp:4000"),
    ).toEqual({
      problem: "installation_hosts_unavailable",
      cause: "database_function_refused",
    });
    expect(await blind(null)("http://llm.corp:4000")).toEqual({
      problem: "installation_hosts_unavailable",
    });
    expect(asked).toBeGreaterThan(0);
    // Thrown at the first ask alone, the second having no list for a reason
    // of its own: still this endpoint's cause.
    let asks = 0;
    expect(
      await connectionNetworkCheck(
        async (watch) => {
          asks += 1;
          if (asks === 1) watch?.failed?.(refused);
          return null;
        },
        lookup,
        why("database_function_refused"),
      )("http://llm.corp:4000"),
    ).toEqual({
      problem: "installation_hosts_unavailable",
      cause: "database_function_refused",
    });
    expect(asks).toBe(2);
    asked = 0;
    // Hosts that cannot be told with nothing thrown for this call: what
    // another call was told is none of this one's, and nothing is asked.
    expect(
      await connectionNetworkCheck(
        own(null),
        lookup,
        why("database_function_refused"),
      )("http://llm.corp:4000"),
    ).toEqual({ problem: "installation_hosts_unavailable" });
    expect(asked).toBe(0);
    // A public endpoint waits for the hosts too, and carries why.
    expect(
      await blind("database_function_refused")("https://api.example.com"),
    ).toEqual({
      problem: "installation_hosts_pending",
      cause: "database_function_refused",
    });
    // And with them known, a private one is judged, and nothing is asked.
    asked = 0;
    expect(
      await connectionNetworkCheck(
        own(["postgres", "10.0.0.7"]),
        lookup,
        why("database_function_refused"),
      )("http://llm.corp:4000"),
    ).toEqual({ network: "private" });
    expect(asked).toBe(0);
  });

  test("without the installation's hosts nothing is registered: a private endpoint is unavailable, a public one pending", async () => {
    const blind = connectionNetworkCheck(own(null), lookup);
    expect(await blind("http://llm.corp:4000")).toEqual({
      problem: "installation_hosts_unavailable",
    });
    // A public answer may be one of the hosts no one has said yet (a
    // component's interface on a public network): it waits, told apart.
    expect(await blind("https://api.example.com")).toEqual({
      problem: "installation_hosts_pending",
    });
    expect(await blind("http://93.184.216.34:4000")).toEqual({
      problem: "installation_hosts_pending",
    });
    // What is never reached stays refused, whatever else is unknown.
    expect(await blind("http://local.corp:4000")).toEqual({
      problem: "address_not_allowed",
    });
  });
});

describe("publicUpstreamJudge", () => {
  const lookup = resolving({
    "mcp.example.com": ["93.184.216.34"],
    "nic.example.com": ["93.184.215.22"],
    "lan.corp": ["10.0.0.5"],
  });
  test("a stored public server is judged as at registration, against the hosts as they are now", async () => {
    // The component's public interface the list now holds.
    const known = publicUpstreamJudge(
      connectionNetworkCheck(own(["egress-proxy", "93.184.215.22"]), lookup),
    );
    // With the list it was weighed against, for its grant.
    expect(await known("https://mcp.example.com/mcp")).toEqual({
      deny: ["egress-proxy", "93.184.215.22"],
    });
    expect(await known("https://nic.example.com/mcp")).toBe(
      "address_not_allowed",
    );
    expect(await known("https://lan.corp/mcp")).toBe("address_not_allowed");
    expect(await known("https://gone.example.com/mcp")).toBe("unreachable");
    const blind = publicUpstreamJudge(
      connectionNetworkCheck(own(null), lookup),
    );
    for (const url of [
      "https://mcp.example.com/mcp",
      "https://nic.example.com/mcp",
    ]) {
      expect(await blind(url)).toBe("installation_hosts_pending");
    }
    // An internal-network answer is no public server's, list or no list.
    expect(await blind("https://lan.corp/mcp")).toBe("address_not_allowed");
  });
});

describe("privateConnectionOutbound", () => {
  function sending(answers: Record<string, string[]>) {
    const sent: string[] = [];
    const request = createProviderRequest({
      lookup: resolving(answers),
      fetch: (async (target: URL | string) => {
        sent.push(String(target));
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
      exchange: recordedExchange(sent),
    });
    return { sent, request };
  }
  const get = (url: string) => ({ url, method: "GET" as const });

  test("plain http to private addresses, pinned to the address that was judged", async () => {
    const { sent, request } = sending({ "llm.corp": ["10.0.0.5"] });
    const outbound = privateConnectionOutbound(own(["postgres"]), request);
    expect((await outbound(get("http://llm.corp:4000/v1/models"))).status).toBe(
      200,
    );
    expect(sent).toEqual(["http://10.0.0.5:4000/v1/models"]);
  });

  test("a name that now answers anything else is not asked", async () => {
    for (const addresses of [
      ["93.184.216.34"],
      ["10.0.0.5", "93.184.216.34"],
      ["127.0.0.1"],
      ["169.254.169.254"],
      ["::ffff:10.0.0.5"],
      // One of the installation's own.
      ["10.0.0.7"],
    ]) {
      const { sent, request } = sending({ "llm.corp": addresses });
      const outbound = privateConnectionOutbound(own(["10.0.0.7"]), request);
      const error = await outbound(get("http://llm.corp:4000/v1/models")).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(OutboundRefusedError);
      expect([addresses, (error as OutboundRefusedError).reason]).toEqual([
        addresses,
        "address_not_allowed",
      ]);
      expect(sent).toEqual([]);
    }
  });

  test("the installation's hosts are asked again after the name resolves, before anything is sent", async () => {
    // The proxy restarts at the address the name answers with while it is
    // being looked up.
    let restarted = false;
    const sent: string[] = [];
    const request = createProviderRequest({
      lookup: async () => {
        restarted = true;
        return [{ address: "10.0.0.5", family: 4 }];
      },
      fetch: (async (target: URL | string) => {
        sent.push(String(target));
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
      exchange: recordedExchange(sent),
    });
    const outbound = privateConnectionOutbound(
      async () =>
        restarted
          ? ["egress-proxy", "172.20.0.6", "10.0.0.5"]
          : ["egress-proxy", "172.20.0.6"],
      request,
    );
    const error = await outbound(get("http://llm.corp:4000/v1/models")).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(OutboundRefusedError);
    expect((error as OutboundRefusedError).reason).toBe("address_not_allowed");
    expect(sent).toEqual([]);
  });

  test("nothing is sent when the hosts cannot be told after the name resolves", async () => {
    let asked = 0;
    const { sent, request } = sending({ "llm.corp": ["10.0.0.5"] });
    const outbound = privateConnectionOutbound(
      async () => (asked++ === 0 ? ["egress-proxy"] : null),
      request,
    );
    await expect(
      outbound(get("http://llm.corp:4000/v1/models")),
    ).rejects.toBeInstanceOf(OutboundRefusedError);
    expect(sent).toEqual([]);
  });

  test("nothing is sent while the installation's hosts cannot be told", async () => {
    const { sent, request } = sending({ "llm.corp": ["10.0.0.5"] });
    const outbound = privateConnectionOutbound(own(null), request);
    await expect(
      outbound(get("http://llm.corp:4000/v1/models")),
    ).rejects.toBeInstanceOf(OutboundRefusedError);
    expect(sent).toEqual([]);
  });
});

describe("privateConnectionAllowsUrl", () => {
  test("allows http and https, whatever the host", () => {
    for (const url of [
      "http://llm.corp:4000/v1/models",
      "https://llm.corp/mcp",
      "http://10.0.0.5:4000",
    ]) {
      expect([url, privateConnectionAllowsUrl(url)]).toEqual([url, true]);
    }
  });

  test("refuses every other scheme", () => {
    for (const url of [
      "ftp://llm.corp/mcp",
      "file:///srv/mcp",
      "ws://llm.corp/mcp",
      "javascript:void(0)",
    ]) {
      expect([url, privateConnectionAllowsUrl(url)]).toEqual([url, false]);
    }
  });

  // The route tests run on a service of their own, so only this reads what
  // server.ts gives a private MCP server's requests.
  test("server.ts holds a private MCP server's requests to it", () => {
    const source = ts.createSourceFile(
      "server.ts",
      assembledSource(join(import.meta.dir, "../server.ts")),
      ts.ScriptTarget.Latest,
      true,
    );
    const property = (node: ts.Node | undefined, name: string) =>
      node !== undefined && ts.isObjectLiteralExpression(node)
        ? node.properties.find(
            (one): one is ts.PropertyAssignment =>
              ts.isPropertyAssignment(one) &&
              ts.isIdentifier(one.name) &&
              one.name.text === name,
          )?.initializer
        : undefined;
    const given: Array<string | null> = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "createWorkspaceMcpService"
      ) {
        const allowsUrl = property(
          property(node.arguments[0], "privateRemote"),
          "allowsUrl",
        );
        given.push(allowsUrl?.getText(source) ?? null);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(given).toEqual(["privateConnectionAllowsUrl"]);
  });
});

describe("carryOperatorPrivateConnections", () => {
  const entry = (endpoint: string) => ({ kind: "litellm", endpoint });
  function pass(
    rows: Array<{ id: string; entry: unknown; network?: string | null }>,
    judged: Record<string, "public" | "private" | "refused">,
    privateHosts = ["llm.corp:4000", "sidecar.corp:4000", "moved.corp:4000"],
  ) {
    const carried: string[] = [];
    const asked: string[] = [];
    return {
      asked,
      carriedBy: carried,
      run: carryOperatorPrivateConnections({
        rows: async () => rows,
        carry: async (id) => {
          carried.push(id);
          return { outcome: "carried" };
        },
        privateHosts,
        network: async (endpoint) => {
          asked.push(endpoint);
          const verdict = judged[new URL(endpoint).hostname];
          return verdict === "refused" || verdict === undefined
            ? { problem: "address_not_allowed" }
            : { network: verdict };
        },
      }),
    };
  }

  test("a row on the operator's private allowlist that resolves privately is kept as private, with no one asked", async () => {
    const { run, carriedBy } = pass(
      [
        {
          id: "inside",
          entry: entry("http://LLM.corp.:4000/v1"),
          network: null,
        },
        { id: "outside", entry: entry("https://api.example.com") },
      ],
      { "llm.corp.": "private" },
    );
    expect(await run).toEqual({ carried: ["inside"], left: [] });
    expect(carriedBy).toEqual(["inside"]);
  });

  test("a listed row the private rules refuse stays without a network and is named", async () => {
    const { run, carriedBy } = pass(
      [
        // Loopback, or one of the installation's own hosts.
        { id: "sidecar", entry: entry("http://sidecar.corp:4000") },
        // Listed as private, resolving publicly now.
        { id: "moved", entry: entry("http://moved.corp:4000") },
      ],
      { "sidecar.corp": "refused", "moved.corp": "public" },
    );
    expect(await run).toEqual({ carried: [], left: ["sidecar", "moved"] });
    expect(carriedBy).toEqual([]);
  });

  test("a row that already says its network, one off the list, and one with no endpoint to read are not looked at", async () => {
    const { run, asked } = pass(
      [
        {
          id: "kept",
          entry: entry("http://llm.corp:4000"),
          network: "private",
        },
        {
          id: "public",
          entry: entry("http://llm.corp:4000"),
          network: "public",
        },
        { id: "other-port", entry: entry("http://llm.corp:4001") },
        { id: "broken", entry: { kind: "litellm" } },
        { id: "null", entry: null },
      ],
      { "llm.corp": "private" },
    );
    expect(await run).toEqual({ carried: [], left: [] });
    expect(asked).toEqual([]);
  });

  test("with no private allowlist nothing is read", async () => {
    let read = 0;
    expect(
      await carryOperatorPrivateConnections({
        rows: async () => {
          read += 1;
          return [];
        },
        carry: async () => ({ outcome: "unchanged" }),
        privateHosts: [],
        network: async () => ({ network: "private" }),
      }),
    ).toEqual({ carried: [], left: [] });
    expect(read).toBe(0);
  });

  test("a row another replica carried a moment ago is not counted twice", async () => {
    expect(
      await carryOperatorPrivateConnections({
        rows: async () => [
          { id: "inside", entry: entry("http://llm.corp:4000") },
        ],
        carry: async () => ({ outcome: "unchanged" }),
        privateHosts: ["llm.corp:4000"],
        network: async () => ({ network: "private" }),
      }),
    ).toEqual({ carried: [], left: [] });
  });

  test("a row judged while the installation's hosts are not known yet is asked again, and kept once they are", async () => {
    let asked = 0;
    const waited: number[] = [];
    expect(
      await carryOperatorPrivateConnections({
        rows: async () => [
          { id: "inside", entry: entry("http://llm.corp:4000") },
        ],
        carry: async () => ({ outcome: "carried" }),
        privateHosts: ["llm.corp:4000"],
        // The scheduler comes up after the API: its name answers late.
        network: async () => {
          asked += 1;
          return asked < 3
            ? { problem: "installation_hosts_unavailable" }
            : { network: "private" };
        },
        wait: async (ms) => {
          waited.push(ms);
        },
      }),
    ).toEqual({ carried: ["inside"], left: [] });
    expect(asked).toBe(3);
    expect(waited).toEqual([5_000, 10_000]);
  });

  test("hosts unknown for long are asked for until known, at most every 30 seconds, and until shutdown", async () => {
    const stop = new AbortController();
    let asked = 0;
    const waited: number[] = [];
    let carried = 0;
    expect(
      await carryOperatorPrivateConnections({
        rows: async () => [
          { id: "inside", entry: entry("http://llm.corp:4000") },
        ],
        carry: async () => {
          carried += 1;
          return { outcome: "carried" };
        },
        privateHosts: ["llm.corp:4000"],
        network: async () => {
          asked += 1;
          return { problem: "installation_hosts_unavailable" };
        },
        wait: async (ms) => {
          waited.push(ms);
          // Shut down while the eighth wait sleeps.
          if (waited.length === 8) stop.abort();
          if (waited.length > 20) throw new Error("asked past shutdown");
        },
        stop: stop.signal,
      }),
    ).toEqual({ carried: [], left: [] });
    expect(asked).toBe(8);
    expect(waited).toEqual([
      5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 30_000, 30_000,
    ]);
    expect(carried).toBe(0);
  });

  test("a row judged private as shutdown starts is not carried", async () => {
    const stop = new AbortController();
    let carried = 0;
    expect(
      await carryOperatorPrivateConnections({
        rows: async () => [
          { id: "inside", entry: entry("http://llm.corp:4000") },
        ],
        carry: async () => {
          carried += 1;
          return { outcome: "carried" };
        },
        privateHosts: ["llm.corp:4000"],
        network: async () => {
          stop.abort();
          return { network: "private" };
        },
        stop: stop.signal,
      }),
    ).toEqual({ carried: [], left: [] });
    expect(carried).toBe(0);
  });
});

describe("carryOperatorPrivateMcpServers", () => {
  // As the store keeps them: a server carried, or registered with a
  // network, is no longer unjudged, and one carry writes one receipt.
  function servers(
    rows: Array<{ id: string; url: string; network: string | null }>,
  ) {
    const receipts: string[] = [];
    const store = {
      unjudged: async () =>
        rows
          .filter((row) => row.network === null)
          .map((row) => ({
            workspaceId: "ws-1",
            serverId: row.id,
            url: row.url,
          })),
      carryOperatorPrivate: async (_workspaceId: string, serverId: string) => {
        const row = rows.find((one) => one.id === serverId);
        if (row === undefined || row.network !== null) {
          return { outcome: "unchanged" as const };
        }
        row.network = "private";
        receipts.push(serverId);
        return { outcome: "carried" as const };
      },
    };
    const run = () =>
      carryOperatorPrivateMcpServers({
        rows: store.unjudged,
        carry: store.carryOperatorPrivate,
        privateHosts: ["mcp.lan:8080", "sidecar.lan:8080"],
        network: async (url) =>
          new URL(url).hostname === "sidecar.lan"
            ? { problem: "address_not_allowed" }
            : { network: "private" },
      });
    return { rows, receipts, run };
  }

  test("a listed server is kept as private once, however often the pass runs; one with a network is left as it is", async () => {
    const { rows, receipts, run } = servers([
      { id: "lan", url: "http://mcp.lan:8080/mcp", network: null },
      { id: "said", url: "http://mcp.lan:8080/other", network: "public" },
      { id: "off-list", url: "https://mcp.example.com/mcp", network: null },
      { id: "sidecar", url: "http://sidecar.lan:8080/mcp", network: null },
    ]);
    expect(await run()).toEqual({ carried: ["lan"], left: ["sidecar"] });
    // Started again, or on another replica: nothing more is carried.
    expect(await run()).toEqual({ carried: [], left: ["sidecar"] });
    expect(receipts).toEqual(["lan"]);
    expect(rows.map((row) => [row.id, row.network])).toEqual([
      ["lan", "private"],
      ["said", "public"],
      ["off-list", null],
      ["sidecar", null],
    ]);
  });

  test("with no private allowlist nothing is read", async () => {
    let read = 0;
    expect(
      await carryOperatorPrivateMcpServers({
        rows: async () => {
          read += 1;
          return [];
        },
        carry: async () => ({ outcome: "unchanged" }),
        privateHosts: [],
        network: async () => ({ network: "private" }),
      }),
    ).toEqual({ carried: [], left: [] });
    expect(read).toBe(0);
  });
});

describe("carryOperatorPrivateRepositories", () => {
  test("a repository whose git host is listed and resolves privately is kept as private once; one off the list or refused is not", async () => {
    const rows: Array<{ id: string; url: string; network: string | null }> = [
      { id: "ghe", url: "https://ghe.lan:8443/org/app.git", network: null },
      { id: "dotcom", url: "https://github.com/org/app.git", network: null },
      { id: "loop", url: "https://loop.lan/org/app.git", network: null },
    ];
    const asked: string[] = [];
    const run = () =>
      carryOperatorPrivateRepositories({
        rows: async () => rows.filter((row) => row.network === null),
        carry: async (id) => {
          const row = rows.find((one) => one.id === id);
          if (row === undefined || row.network !== null) {
            return { outcome: "unchanged" as const };
          }
          row.network = "private";
          return { outcome: "carried" as const };
        },
        privateHosts: ["ghe.lan:8443", "loop.lan:443"],
        network: async (url) => {
          asked.push(new URL(url).host);
          return new URL(url).hostname === "loop.lan"
            ? { problem: "address_not_allowed" }
            : { network: "private" };
        },
      });
    expect(await run()).toEqual({ carried: ["ghe"], left: ["loop"] });
    expect(await run()).toEqual({ carried: [], left: ["loop"] });
    // github.com is not on the list: never looked up, left to each grant.
    expect(asked).toEqual(["ghe.lan:8443", "loop.lan", "loop.lan"]);
    expect(rows.map((row) => [row.id, row.network])).toEqual([
      ["ghe", "private"],
      ["dotcom", null],
      ["loop", null],
    ]);
  });

  test("with no private allowlist nothing is read", async () => {
    let read = 0;
    expect(
      await carryOperatorPrivateRepositories({
        rows: async () => {
          read += 1;
          return [];
        },
        carry: async () => ({ outcome: "unchanged" }),
        privateHosts: [],
        network: async () => ({ network: "private" }),
      }),
    ).toEqual({ carried: [], left: [] });
    expect(read).toBe(0);
  });
});

describe("carryOperatorPrivateOnStart", () => {
  type Event = [string, string?, Record<string, unknown>?];
  function start(
    over: Partial<Parameters<typeof carryOperatorPrivateOnStart>[0]> = {},
  ) {
    const events: Event[] = [];
    const stop = new AbortController();
    carryOperatorPrivateOnStart({
      logger: {
        info: (message, fields) => events.push(["info", message, fields]),
        warn: (message, fields) => events.push(["warn", message, fields]),
      },
      privateHosts: ["in.corp:4000", "loop.corp:4000"],
      network: async (url) =>
        new URL(url).hostname === "in.corp"
          ? { network: "private" }
          : { problem: "address_not_allowed" },
      stop: stop.signal,
      reread: async () => {
        events.push(["reread"]);
      },
      connections: {
        rows: async () => [
          { id: "c-in", entry: { endpoint: "http://in.corp:4000/v1" } },
          { id: "c-loop", entry: { endpoint: "http://loop.corp:4000/v1" } },
        ],
        carry: async () => ({ outcome: "carried" }),
      },
      mcpServers: {
        rows: async () => [
          {
            workspaceId: "w",
            serverId: "m-in",
            url: "http://in.corp:4000/mcp",
          },
          {
            workspaceId: "w",
            serverId: "m-loop",
            url: "http://loop.corp:4000/mcp",
          },
        ],
        carry: async () => ({ outcome: "carried" }),
      },
      repositories: {
        unjudged: async () => [
          { id: "r-in", url: "https://in.corp:4000/o/a.git" },
          { id: "r-loop", url: "https://loop.corp:4000/o/a.git" },
        ],
        carryOperatorPrivate: async () => ({ outcome: "carried" }),
      },
      ...over,
    });
    const settled = async (count: number) => {
      for (let tick = 0; tick < 100 && events.length < count; tick += 1) {
        await Bun.sleep(1);
      }
      await Bun.sleep(5);
      return events;
    };
    return { settled, stop };
  }

  test("logs what each pass carried and left as the API's start did, and reads the settings again after connections and repositories, not MCP servers", async () => {
    const events = await start().settled(8);
    expect(events).toHaveLength(8);
    expect(events).toContainEqual([
      "info",
      "Connections on the private allowlist kept as private",
      { connection_ids: ["c-in"] },
    ]);
    expect(events).toContainEqual([
      "warn",
      "Connections on the private allowlist may not be registered as private and are judged as public ones; give each an address that is not loopback or the installation's own",
      { connection_ids: ["c-loop"] },
    ]);
    expect(events).toContainEqual([
      "info",
      "MCP servers on the private allowlist kept as private",
      { server_ids: ["m-in"] },
    ]);
    expect(events).toContainEqual([
      "warn",
      "MCP servers on the private allowlist may not be registered as private and are judged as public ones; register each again at an address that is not loopback or the installation's own",
      { server_ids: ["m-loop"] },
    ]);
    expect(events).toContainEqual([
      "info",
      "Repositories on the private allowlist kept as private",
      { repository_ids: ["r-in"] },
    ]);
    expect(events).toContainEqual([
      "warn",
      "Repositories on the private allowlist may not be registered as private and are judged as public ones; give each git host an address that is not loopback or the installation's own",
      { repository_ids: ["r-loop"] },
    ]);
    // Each right after the line of what was carried.
    const after = events.flatMap((event, index) =>
      event[0] === "reread" ? [events[index - 1]?.[1]] : [],
    );
    expect(after.sort()).toEqual([
      "Connections on the private allowlist kept as private",
      "Repositories on the private allowlist kept as private",
    ]);
  });

  test("a pass that fails is logged by its error's name, and nothing carried reads nothing again", async () => {
    const events = await start({
      connections: {
        rows: async () => {
          throw new TypeError("no rows");
        },
        carry: async () => ({ outcome: "carried" }),
      },
      mcpServers: {
        rows: async () => [],
        carry: async () => ({ outcome: "carried" }),
      },
      repositories: {
        unjudged: async () => [],
        carryOperatorPrivate: async () => ({ outcome: "carried" }),
      },
    }).settled(1);
    expect(events).toEqual([
      [
        "warn",
        "Connections on the private allowlist were not carried",
        { error_name: "TypeError" },
      ],
    ]);
  });

  test("shut down once a connection is carried, the settings are not read again", async () => {
    const stop = new AbortController();
    const events = await start({
      stop: stop.signal,
      connections: {
        rows: async () => [
          { id: "c-in", entry: { endpoint: "http://in.corp:4000/v1" } },
        ],
        carry: async () => {
          stop.abort();
          return { outcome: "carried" };
        },
      },
      mcpServers: {
        rows: async () => [],
        carry: async () => ({ outcome: "carried" }),
      },
      repositories: {
        unjudged: async () => [],
        carryOperatorPrivate: async () => ({ outcome: "carried" }),
      },
    }).settled(1);
    expect(events).toEqual([
      [
        "info",
        "Connections on the private allowlist kept as private",
        { connection_ids: ["c-in"] },
      ],
    ]);
  });
});

describe("objectStoreOnBeat", () => {
  test("judges the store's host, at https when no endpoint is set, with that host left out of every ask", async () => {
    const asked: unknown[] = [];
    const at = objectStoreOnBeat(
      "10.0.0.9:8333",
      undefined,
      async (_watch, options) => {
        asked.push(options);
        return [];
      },
      undefined,
      resolving({ "10.0.0.9": ["10.0.0.9"] }),
    );
    expect(at.network()).toBeNull();
    for (let tick = 0; tick < 100 && at.network() === null; tick += 1) {
      await Bun.sleep(1);
    }
    expect(at.network()).toBe("private");
    expect(await at.deny()).toEqual([]);
    expect(asked.length).toBeGreaterThan(1);
    for (const options of asked)
      expect(options).toEqual({ except: "10.0.0.9:8333" });
    // The one host:port the judgment is of, a default port written out.
    expect(at.hostPort).toBe("10.0.0.9:8333");
    expect(
      objectStoreOnBeat("10.0.0.9", "http://10.0.0.9", async () => []).hostPort,
    ).toBe("10.0.0.9:80");
    expect(
      objectStoreOnBeat("10.0.0.9", undefined, async () => []).hostPort,
    ).toBe("10.0.0.9:443");
  });

  test("a store is judged on request, off the beat", async () => {
    let hosts: readonly string[] | null = null;
    const at = objectStoreOnBeat(
      "10.0.0.9:8333",
      undefined,
      async () => hosts,
      { now: () => 0, every: () => {} },
      resolving({ "10.0.0.9": ["10.0.0.9"] }),
    );
    await at.judge();
    expect(at.network()).toBeNull();
    hosts = [];
    await at.judge();
    expect(at.network()).toBe("private");
  });

  test("a store not judged is judged again every 5 s, a judged one every 30 s, and never two judgments at once", async () => {
    let now = 0;
    let period = 0;
    let beat: () => void = () => {};
    // The installation's hosts: untold (no judgment of a private store),
    // told, or an ask that hangs until it is let go.
    let hosts: readonly string[] | null | Promise<readonly string[]> = null;
    const judgedAt = new Set<number>();
    const at = objectStoreOnBeat(
      "10.0.0.9:8333",
      undefined,
      async () => {
        judgedAt.add(now);
        return hosts;
      },
      {
        now: () => now,
        every: (ms, run) => {
          period = ms;
          beat = run;
        },
      },
      // Answers without leaving the process, so a judgment ends within a tick.
      resolving({ "10.0.0.9": ["10.0.0.9"] }),
    );
    const tick = async (ms: number) => {
      now += ms;
      beat();
      await Bun.sleep(1);
    };
    await Bun.sleep(1);
    expect(period).toBe(UNJUDGED_BEAT_MS);
    expect(period).toBe(5_000);
    expect([at.network(), [...judgedAt]]).toEqual([null, [0]]);
    // Not judged: again on the next 5 s beat, and the one after.
    await tick(5_000);
    expect([at.network(), [...judgedAt]]).toEqual([null, [0, 5_000]]);
    hosts = [];
    await tick(5_000);
    expect([at.network(), [...judgedAt]]).toEqual([
      "private",
      [0, 5_000, 10_000],
    ]);
    // Judged: the beats in between ask nothing until 30 s have passed.
    for (let beats = 0; beats < 5; beats += 1) await tick(5_000);
    expect([...judgedAt]).toEqual([0, 5_000, 10_000]);
    hosts = null;
    await tick(5_000);
    expect([at.network(), [...judgedAt]]).toEqual([
      null,
      [0, 5_000, 10_000, 40_000],
    ]);
    // A judgment still in flight is not joined by another.
    let release: (hosts: readonly string[]) => void = () => {};
    hosts = new Promise((resolve) => {
      release = resolve;
    });
    await tick(5_000);
    await tick(5_000);
    await tick(5_000);
    expect([...judgedAt]).toEqual([0, 5_000, 10_000, 40_000, 45_000]);
    release([]);
    await Bun.sleep(1);
    expect(at.network()).toBe("private");
  });
});

describe("a repository the API's import adds, judged as it is added", () => {
  let pool: PGlite;
  let db: schema.Database;
  let admin: ReturnType<typeof callerFor>;
  const judge = connectionNetworkCheck(
    own(["postgres", "10.0.0.9"]),
    resolving({
      "ghe.corp": ["10.0.0.5"],
      "github.com": ["140.82.112.3"],
      "git.self": ["10.0.0.9"],
      postgres: ["10.0.0.9"],
    }),
  );
  const repository = (url: string, host: string) => ({
    url,
    branch: "main",
    auth: {
      kind: "github_app",
      app_id: 7,
      installation_id: 9,
      stored: true,
      api_base: `https://${host}/api/v3`,
    },
  });
  const document = (repositories: Record<string, unknown>) => ({
    version: 1,
    connections: {},
    repositories,
  });
  const imports = () =>
    createSettingsDocumentService({
      authorization: createAuthorizationPolicy({}),
      store: createPostgresSettingsDocumentStore(db),
      reread: async () => {},
      repositoryNetwork: judge,
    });

  beforeEach(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
    const workspaceId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await db
      .insert(schema.workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    await db
      .insert(schema.users)
      .values({ id: userId, email: "admin@example.com", displayName: "A" });
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId, role: "owner" });
    admin = callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  });

  afterEach(async () => {
    await pool.close();
  });

  test("a GHES repository added while the API runs is kept, and granted, as private; a public name stays public", async () => {
    const result = await imports().import(
      admin,
      document({
        ghe: repository("https://ghe.corp/org/app.git", "ghe.corp"),
        dotcom: {
          url: "https://github.com/org/app.git",
          branch: "main",
          auth: { kind: "github_app" },
        },
      }),
      { dryRun: false },
    );
    expect(result.added).toEqual(["repository:dotcom", "repository:ghe"]);
    // What the settings reread hands grants: no restart, no carry.
    const read = await createPostgresInstallationSettingsStore(db, null).read();
    expect(read.repositories.map(({ id, network }) => [id, network])).toEqual([
      ["ghe", "private"],
    ]);
    const listed = await createPostgresCatalogRepositoryStore(db).readCatalog();
    expect(listed?.map(({ id, network }) => [id, network])).toEqual([
      ["dotcom", "public"],
    ]);
    const { rows } = await pool.query<{ network: string | null }>(
      "SELECT result->>'network' AS network FROM receipts WHERE operation = 'import_repository' ORDER BY result->>'repository_id'",
    );
    expect(rows).toEqual([{ network: "public" }, { network: "private" }]);
  });

  test("a git host at the installation's own address, by name or by what it resolves to, is refused and nothing is added", async () => {
    for (const host of ["git.self", "postgres"]) {
      let refused: unknown;
      try {
        await imports().import(
          admin,
          document({
            ghe: repository("https://ghe.corp/org/app.git", "ghe.corp"),
            own: repository(`https://${host}/org/app.git`, host),
          }),
          { dryRun: false },
        );
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(SessionServiceError);
      expect([
        host,
        (refused as SessionServiceError).code,
        (refused as SessionServiceError).details,
      ]).toEqual([host, "BAD_REQUEST", { reason_code: "address_not_allowed" }]);
    }
    const { rows } = await pool.query("SELECT id FROM catalog_repositories");
    expect(rows).toEqual([]);
  });
});
