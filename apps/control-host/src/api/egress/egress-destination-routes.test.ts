import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { isIP } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  parseEgressDestinationId,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  catalogRepositories,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresEgressDestinationStore,
  memberships,
  providerConnections,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createEgressDestinationService,
  type EgressDestinationService,
  type EgressDestinationServiceDeps,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { errorOf } from "../../testing/api-error.ts";
import { fakeWebSessions } from "../../testing/web-session.ts";
import {
  carryEgressAllowlist,
  carryEgressAllowlistOnMigrate,
} from "../../wiring/installation-config-carry.ts";
import { createApiApp } from "../app.ts";
import { connectionNetworkCheck } from "../installation/connection-network.ts";
import { installationConfigStoreOf } from "../installation-config.ts";
import {
  carryAllowlist,
  carryPrivateAllowlist,
  consoleCarryJudge,
  savedAddressRefusals,
  skillGateHosts,
} from "./egress-allowlist.ts";
import {
  egressCredentialHosts,
  egressCredentialRoute,
} from "./egress-credential-route.ts";
import { egressDestinationRoutes } from "./egress-destination-routes.ts";

// Allowed addresses over the real policy, store, address judgment and
// credential-route check; only name resolution is a table.

const NAMES: Record<string, string[]> = {
  "api.example.com": ["93.184.216.34"],
  "docs.example.com": ["93.184.216.35"],
  "db.corp": ["10.0.3.15"],
  "alias.corp": ["10.0.3.15"],
  "nat64-alias.corp": ["64:ff9b::a00:30f"],
  "cdn-alias.example": ["93.184.216.40"],
  "files.corp": ["10.0.3.30"],
  "collector.corp": ["10.0.3.20"],
  "rebound.corp": ["169.254.169.254"],
  "local.corp": ["127.0.0.1"],
  "mixed.corp": ["10.0.0.5", "93.184.216.34"],
  postgres: ["10.0.0.9"],
  "github.com": ["140.82.112.3"],
  "llm.example.com": ["93.184.216.40"],
  "mcp.example.com": ["93.184.216.41"],
  "registry.npmjs.org": ["104.16.0.35"],
  "objects.example.com": ["93.184.216.42"],
  "git.gone.example": ["93.184.216.43"],
};

/**
 * A name that answers by how often it was asked, the last answer from then
 * on; an Error is a lookup that fails. Reset before each test.
 */
let sequences: Record<string, (string[] | Error)[]> = {};
const asked: Record<string, number> = {};

/** A name from the table; an IP address answers itself, as the resolver does. */
const lookup = async (host: string) => {
  const sequence = sequences[host];
  let scripted: string[] | undefined;
  if (sequence !== undefined) {
    const nth = asked[host] ?? 0;
    asked[host] = nth + 1;
    const step = sequence[Math.min(nth, sequence.length - 1)];
    if (step instanceof Error) throw step;
    scripted = step;
  }
  const answer = scripted ?? (isIP(host) === 0 ? NAMES[host] : [host]);
  if (answer === undefined) throw new Error("ENOTFOUND");
  return answer.map((address) => ({
    address,
    family: address.includes(":") ? 6 : 4,
  }));
};

let pool: PGlite;
let db: schema.Database;
let service: EgressDestinationService;
let deps: EgressDestinationServiceDeps;
let store: ReturnType<typeof createPostgresEgressDestinationStore>;
let mcpServersOfA: string[];
let redirectHosts: string[];
const ws = { a: "", b: "" };
const people = { admin: "", member: "", adminB: "" };
const agentsOf = { a: "", b: "" };

function caller(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Caller {
  return callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
}
const admin = () => caller(ws.a, people.admin, "admin");
const member = () => caller(ws.a, people.member, "member");
const adminB = () => caller(ws.b, people.adminB, "admin");
const adminKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: ws.a,
      workspace_id: ws.a,
      scopes: [...scopesForRole("admin")],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: people.admin },
  );

// The policy grants an admin person workspace.manage on any surface (and
// refuses every API key, stored or not, before the service looks further);
// only the web-session check in the service stands between this caller and
// the list.
const adminOnApi = () =>
  callerFor(
    {
      kind: "user",
      id: people.admin,
      workspace_id: ws.a,
      role: "admin",
      scopes: [...scopesForRole("admin")],
    },
    { kind: "api" },
    crypto.randomUUID(),
  );

async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return {
      code: error.code,
      reason: (error.details as { reason_code?: string } | null)?.reason_code,
    };
  }
  throw new Error("not refused");
}

async function receipts(workspaceId: string) {
  const { rows } = await pool.query<{ operation: string; result: unknown }>(
    "SELECT operation, result FROM receipts WHERE owner_id = $1 ORDER BY created_at, id",
    [workspaceId],
  );
  return rows;
}

async function rowCount(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    // An entry of a bundle placed nowhere opens nothing and is no row.
    "SELECT count(*)::int AS n FROM egress_bundle_entries e JOIN egress_bundle_places p ON p.bundle_id = e.bundle_id",
  );
  return rows[0]?.n ?? -1;
}

beforeEach(async () => {
  sequences = {};
  for (const host of Object.keys(asked)) delete asked[host];
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as schema.Database;
  ws.a = crypto.randomUUID();
  ws.b = crypto.randomUUID();
  people.admin = crypto.randomUUID();
  people.member = crypto.randomUUID();
  people.adminB = crypto.randomUUID();
  for (const [id, slug] of [
    [ws.a, "egress-a"],
    [ws.b, "egress-b"],
  ] as const) {
    await db.insert(workspaces).values({ id, slug, name: slug });
  }
  for (const [who, workspaceId, role] of [
    ["admin", ws.a, "admin"],
    ["member", ws.a, "member"],
    ["adminB", ws.b, "admin"],
  ] as const) {
    await db.insert(users).values({
      id: people[who],
      email: `${who.toLowerCase()}@example.com`,
      displayName: who,
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: people[who], role });
  }
  for (const key of ["a", "b"] as const) {
    agentsOf[key] = crypto.randomUUID();
    await fixtureAgent(
      db,
      {
        id: agentsOf[key],
        workspaceId: ws[key],
        managingTeamId: await fixtureTeam(db, ws[key]),
        slug: `agent-${key}`,
        name: `agent-${key}`,
      },
      { userId: key === "a" ? people.admin : people.adminB },
    );
  }
  await db.insert(providerConnections).values({
    id: `conn_${crypto.randomUUID().slice(0, 8)}`,
    definition: {
      kind: "anthropic",
      endpoint: "https://llm.example.com",
      auth: { kind: "api_key", stored: "connection:llm" },
    },
    credentialSource: "stored",
    origin: "import",
  });
  // A repository's git host is a credential host; a removed one's is not.
  for (const [url, removedAt] of [
    ["https://github.com/acme/app.git", null],
    ["https://git.gone.example/acme/old.git", new Date()],
  ] as const) {
    await db.insert(catalogRepositories).values({
      id: `repo_${crypto.randomUUID().slice(0, 8)}`,
      owner: "acme",
      name: crypto.randomUUID().slice(0, 8),
      url,
      branch: "main",
      source: "seed",
      removedAt,
    });
  }
  store = createPostgresEgressDestinationStore(db);
  mcpServersOfA = ["https://mcp.example.com/v1/mcp"];
  redirectHosts = [];
  const sources = {
    objectStoreUrl: "https://objects.example.com",
    connectionEndpoints: () => store.connectionEndpoints(),
    repositoryUrls: () => store.repositoryUrls(),
    mcpServerUrls: async (workspaceId: string) =>
      workspaceId === ws.a ? mcpServersOfA : [],
  };
  deps = {
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    }),
    store,
    network: connectionNetworkCheck(
      async () => ["postgres", "10.0.0.9"],
      lookup,
    ),
    credentialRoute: egressCredentialRoute(sources),
    credentialHosts: egressCredentialHosts(sources),
    redirectHosts: async () => redirectHosts,
    resolve: async (host) =>
      (await lookup(host)).map((answer) => answer.address),
  };
  service = createEgressDestinationService(deps);
});

afterEach(async () => {
  await pool.close();
});

describe("adding an allowed address", () => {
  test("the whole workspace, port 443 when left out", async () => {
    const { destination, created } = await service.add(admin(), {
      host: "API.Example.com.",
    });
    expect(created).toBe(true);
    expect(destination).toMatchObject({
      agent_id: null,
      host: "api.example.com",
      port: 443,
      network: "public",
      source: "console",
      created_by: { user_id: people.admin, display_name: "admin" },
    });
  });

  test("one agent only, beside the workspace's row for the same address", async () => {
    await service.add(admin(), { host: "api.example.com" });
    const { destination } = await service.add(admin(), {
      host: "api.example.com",
      port: 443,
      agent_id: agentsOf.a,
    });
    expect(destination.agent_id).toBe(agentsOf.a);
    const listed = await service.list(admin());
    expect(listed.items.map((item) => [item.agent_id, item.host])).toEqual([
      [null, "api.example.com"],
      [agentsOf.a, "api.example.com"],
    ]);
  });

  test("the same scope and address again answers the row and writes no second receipt", async () => {
    const first = await service.add(admin(), { host: "api.example.com" });
    const again = await service.add(admin(), {
      host: "api.example.com",
      port: 443,
    });
    expect(again).toEqual({ destination: first.destination, created: false });
    expect((await receipts(ws.a)).length).toBe(1);
  });

  test("allowed for some methods and paths: its own row beside the whole address's, listed and removed like it, each with a receipt of what it names", async () => {
    const narrowed = await service.add(admin(), {
      host: "api.example.com",
      methods: ["POST", "GET", "POST"],
      path_patterns: ["^/v1/", "^/v1/"],
    });
    expect(narrowed.created).toBe(true);
    expect(narrowed.destination).toMatchObject({
      agent_id: null,
      host: "api.example.com",
      port: 443,
      network: "public",
      methods: ["GET", "POST"],
      path_patterns: ["^/v1/"],
    });
    // Written another way, the same methods and patterns are the same row.
    expect(
      await service.add(admin(), {
        host: "API.example.com",
        methods: ["GET", "POST"],
        path_patterns: ["^/v1/"],
      }),
    ).toEqual({ destination: narrowed.destination, created: false });
    const whole = await service.add(admin(), { host: "api.example.com" });
    expect(whole.created).toBe(true);
    expect(whole.destination).toMatchObject({
      methods: null,
      path_patterns: [],
    });
    const named = async () =>
      (await service.list(admin())).items.map((item) => [
        item.methods,
        item.path_patterns,
      ]);
    expect(await named()).toEqual([
      [["GET", "POST"], ["^/v1/"]],
      [null, []],
    ]);
    expect(await service.remove(admin(), narrowed.destination.id)).toEqual({
      id: narrowed.destination.id,
      deleted: true,
    });
    expect(await named()).toEqual([[null, []]]);
    expect(
      (await receipts(ws.a)).map(({ operation, result }) => [
        operation,
        (result as { methods: unknown }).methods,
        (result as { path_patterns: unknown }).path_patterns,
      ]),
    ).toEqual([
      ["allow_egress_destination", ["GET", "POST"], ["^/v1/"]],
      ["allow_egress_destination", null, []],
      ["remove_egress_destination", ["GET", "POST"], ["^/v1/"]],
    ]);
  });

  test("[보안] a path pattern the proxy could not hold to, or patterns too long together, are refused before the name is resolved, and nothing is saved", async () => {
    const before = { ...asked };
    expect(
      await refusal(
        service.add(admin(), {
          host: "api.example.com",
          path_patterns: ["^/v1/", "^/a(?=b)"],
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "path_pattern_invalid" });
    expect(
      await refusal(
        service.add(admin(), {
          host: "api.example.com",
          path_patterns: ["a", "b", "c", "d", "e"].map((letter) =>
            letter.repeat(400),
          ),
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "path_patterns_too_long" });
    expect(asked).toEqual(before);
    expect(await rowCount()).toBe(0);
    expect(await receipts(ws.a)).toEqual([]);
  });

  test("another workspace's agent is no agent of this one", async () => {
    expect(
      await refusal(
        service.add(admin(), { host: "api.example.com", agent_id: agentsOf.b }),
      ),
    ).toEqual({ code: "NOT_FOUND", reason: "agent_not_found" });
    expect(await rowCount()).toBe(0);
  });

  // The agent foreign key already keeps another workspace's agent out; only
  // the store's own check refuses this workspace's archived one.
  test("an archived agent of this workspace is no agent either", async () => {
    await pool.query("UPDATE agents SET status = 'archived' WHERE id = $1", [
      agentsOf.a,
    ]);
    expect(
      await refusal(
        service.add(admin(), { host: "api.example.com", agent_id: agentsOf.a }),
      ),
    ).toEqual({ code: "NOT_FOUND", reason: "agent_not_found" });
    expect(await rowCount()).toBe(0);
  });
});

describe("addresses on the internal network", () => {
  test("a private IP address needs acknowledge_private", async () => {
    for (const host of ["10.0.3.15", "fd00::15"]) {
      expect(await refusal(service.add(admin(), { host, port: 5432 }))).toEqual(
        { code: "BAD_REQUEST", reason: "private_address_unacknowledged" },
      );
    }
    expect(await rowCount()).toBe(0);
  });

  test("acknowledged, it is kept as private and the receipt says so", async () => {
    const { destination, created } = await service.add(admin(), {
      host: "10.0.3.15",
      port: 5432,
      acknowledge_private: true,
    });
    expect(created).toBe(true);
    expect(destination).toMatchObject({
      host: "10.0.3.15",
      port: 5432,
      network: "private",
    });
    expect(await receipts(ws.a)).toEqual([
      {
        operation: "allow_egress_destination",
        result: {
          destination_id: destination.id,
          host: "10.0.3.15",
          port: 5432,
          scope: "workspace",
          agent_id: null,
          network: "private",
          private_acknowledged: true,
          methods: null,
          path_patterns: [],
        },
      },
    ]);
  });

  test("[보안] a name that resolves to a private address is refused, acknowledged or not (resolves_to_private); the same address written as an IP is kept", async () => {
    for (const acknowledge_private of [false, true]) {
      expect(
        await refusal(
          service.add(admin(), {
            host: "db.corp",
            port: 5432,
            acknowledge_private,
          }),
        ),
      ).toEqual({ code: "BAD_REQUEST", reason: "resolves_to_private" });
    }
    expect(await rowCount()).toBe(0);
    const { destination } = await service.add(admin(), {
      host: "10.0.3.15",
      port: 5432,
      acknowledge_private: true,
    });
    expect(destination).toMatchObject({
      host: "10.0.3.15",
      network: "private",
    });
  });

  test("[보안] another name for a model connection's endpoint: refused when it resolves to that endpoint's private address, in any form (credential_route_host), left to the TLS name binding when to its public one", async () => {
    for (const endpoint of [
      "https://db.corp:5432",
      "https://llm.example.com",
    ]) {
      await db.insert(providerConnections).values({
        id: `conn_${crypto.randomUUID().slice(0, 8)}`,
        definition: {
          kind: "anthropic",
          endpoint,
          auth: { kind: "api_key", stored: "connection:db" },
        },
        credentialSource: "stored",
        origin: "import",
      });
    }
    for (const host of ["alias.corp", "nat64-alias.corp"]) {
      expect([
        host,
        await refusal(
          service.add(admin(), { host, port: 5432, acknowledge_private: true }),
        ),
      ]).toEqual([
        host,
        { code: "BAD_REQUEST", reason: "credential_route_host" },
      ]);
    }
    const { destination } = await service.add(admin(), {
      host: "cdn-alias.example",
    });
    expect(destination).toMatchObject({
      host: "cdn-alias.example",
      network: "public",
    });
  });

  // The refusal and the network judgment each resolve the name; an answer
  // that changes between them must not save a private row under a name.
  test("[보안] a name public at the refusal and private at the network judgment is refused (resolves_to_private), acknowledged or not; nothing is saved", async () => {
    sequences["flip.corp"] = [["93.184.216.34"], ["10.0.3.15"]];
    for (const acknowledge_private of [false, true]) {
      asked["flip.corp"] = 0;
      expect(
        await refusal(
          service.add(admin(), {
            host: "flip.corp",
            port: 5432,
            acknowledge_private,
          }),
        ),
      ).toEqual({ code: "BAD_REQUEST", reason: "resolves_to_private" });
      expect(asked["flip.corp"]).toBe(2);
    }
    expect(await rowCount()).toBe(0);
  });

  test("[보안] a name whose first lookup failed and whose second is private is refused (resolves_to_private); nothing is saved", async () => {
    sequences["late.corp"] = [new Error("ETIMEDOUT"), ["10.0.3.15"]];
    expect(
      await refusal(
        service.add(admin(), {
          host: "late.corp",
          port: 5432,
          acknowledge_private: true,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "resolves_to_private" });
    expect(asked["late.corp"]).toBe(2);
    expect(await rowCount()).toBe(0);
  });

  test("a name public at both lookups is kept as public", async () => {
    sequences["steady.example"] = [["93.184.216.34"], ["93.184.216.35"]];
    const { destination } = await service.add(admin(), {
      host: "steady.example",
    });
    expect(destination).toMatchObject({
      host: "steady.example",
      network: "public",
    });
  });

  test("a name that does not resolve is unreachable, as before, not refused as private", async () => {
    expect(
      await refusal(
        service.add(admin(), {
          host: "nowhere.corp",
          port: 5432,
          acknowledge_private: true,
        }),
      ),
    ).toEqual({ code: "BACKEND_UNAVAILABLE", reason: "unreachable" });
  });

  test("a public IP address is added like a name", async () => {
    const { destination } = await service.add(admin(), {
      host: "93.184.216.34",
    });
    expect(destination).toMatchObject({
      host: "93.184.216.34",
      port: 443,
      network: "public",
    });
  });
});

describe("what is never an allowed address", () => {
  test("metadata, loopback, link-local, unspecified and the installation's own, acknowledged or not", async () => {
    for (const host of [
      "169.254.169.254",
      "127.0.0.1",
      "0.0.0.0",
      "::1",
      "fe80::1",
      "::",
      "metadata.google.internal",
      "rebound.corp",
      "local.corp",
      "mixed.corp",
      "postgres",
      "10.0.0.9",
    ]) {
      expect([
        host,
        await refusal(
          service.add(admin(), { host, acknowledge_private: true }),
        ),
      ]).toEqual([
        host,
        { code: "BAD_REQUEST", reason: "address_not_allowed" },
      ]);
    }
    expect(await rowCount()).toBe(0);
  });

  test("a wildcard, a port in the host, a scheme, a path or a zone id", async () => {
    for (const host of [
      "*.example.com",
      "*",
      "api.example.com:443",
      "https://api.example.com",
      "api.example.com/v1",
      "fe80::1%eth0",
      "1.2.3",
      "[api.example.com]",
      "user@api.example.com",
    ]) {
      expect([host, await refusal(service.add(admin(), { host }))]).toEqual([
        host,
        { code: "BAD_REQUEST", reason: "host_invalid" },
      ]);
    }
  });

  test("an IPv6 spelling isIP takes and the URL parser refuses is a 400 host_invalid, not a 500", async () => {
    const web = fakeWebSessions(ws.a);
    const app = createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      registerRoutes: egressDestinationRoutes({
        db,
        authorization: deps.authorization,
        network: deps.network,
        objectStoreUrl: null,
        redirectHosts: deps.redirectHosts,
      }),
    });
    for (const host of ["0:0::0:0:0.0.0.1", "[0:0::0:0:0.0.0.1]"]) {
      const response = await app.request("/v1/workspace/egress-destinations", {
        method: "POST",
        headers: {
          Cookie: web.cookieFor("admin", { userId: people.admin }),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ host, port: 443 }),
      });
      expect([
        host,
        response.status,
        (await errorOf(response)).details,
      ]).toEqual([host, 400, { reason_code: "host_invalid" }]);
    }
    expect(await rowCount()).toBe(0);
  });

  // No operator's list names them: the repository's git host and the object
  // store come from their settings, as the connection and the MCP server do.
  test("[보안] an address a credential is carried to: a repository's git host, the object store, a model connection, an MCP server, a registry", async () => {
    for (const host of [
      "github.com",
      "objects.example.com",
      "llm.example.com",
      "mcp.example.com",
      "registry.npmjs.org",
    ]) {
      expect([host, await refusal(service.add(admin(), { host }))]).toEqual([
        host,
        { code: "BAD_REQUEST", reason: "credential_route_host" },
      ]);
    }
    expect(await rowCount()).toBe(0);
    // Another port of the same name carries none, nor a removed repository.
    expect(
      (await service.add(admin(), { host: "github.com", port: 8443 }))
        .destination.port,
    ).toBe(8443);
    expect(
      (await service.add(admin(), { host: "git.gone.example" })).destination
        .host,
    ).toBe("git.gone.example");
  });

  // Lists left from an older release change nothing here: the check reads
  // the settings alone.
  test("[보안] the credential lists left set in this process open no credential host and close no other", async () => {
    const saved = [
      "EGRESS_CREDENTIAL_ALLOWLIST",
      "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST",
    ].map((name) => [name, process.env[name]] as const);
    process.env.EGRESS_CREDENTIAL_ALLOWLIST = "api.example.com:443";
    process.env.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST = "10.0.3.15:5432";
    try {
      expect(
        await refusal(service.add(admin(), { host: "github.com" })),
      ).toEqual({ code: "BAD_REQUEST", reason: "credential_route_host" });
      expect(
        (await service.add(admin(), { host: "api.example.com" })).created,
      ).toBe(true);
      expect(
        (
          await service.add(admin(), {
            host: "10.0.3.15",
            port: 5432,
            acknowledge_private: true,
          })
        ).created,
      ).toBe(true);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("the trace collector's host, on any port", async () => {
    const traced = createEgressDestinationService({
      ...deps,
      collectorHost: "docs.example.com",
    });
    for (const port of [443, 4318]) {
      expect(
        await refusal(traced.add(admin(), { host: "Docs.Example.com.", port })),
      ).toEqual({ code: "BAD_REQUEST", reason: "trace_collector_host" });
    }
    expect(await rowCount()).toBe(0);
    expect(await receipts(ws.a)).toEqual([]);
    // Another host is added as before.
    await traced.add(admin(), { host: "api.example.com" });
    expect(await rowCount()).toBe(1);
  });

  test("the trace collector's host, read from this process's settings when the server passes none", async () => {
    // The server builds these routes with no tracing: they read OTEL_* here.
    const TRACING = {
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.example.com:4318",
      TRACE_INGEST_URL: "http://api:4319",
    };
    const saved = Object.keys(TRACING).map(
      (name) => [name, process.env[name]] as const,
    );
    Object.assign(process.env, TRACING);
    let routes: ReturnType<typeof egressDestinationRoutes>;
    try {
      routes = egressDestinationRoutes({
        db,
        authorization: deps.authorization,
        network: deps.network,
        objectStoreUrl: null,
        redirectHosts: deps.redirectHosts,
      });
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const web = fakeWebSessions(ws.a);
    const response = await createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      registerRoutes: routes,
    }).request("/v1/workspace/egress-destinations", {
      method: "POST",
      headers: {
        Cookie: web.cookieFor("admin", { userId: people.admin }),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ host: "collector.example.com", port: 443 }),
    });
    expect(response.status).toBe(400);
    expect((await errorOf(response)).details).toMatchObject({
      reason_code: "trace_collector_host",
    });
    expect(await rowCount()).toBe(0);
  });

  test("an IP address a credential host answers at the same port", async () => {
    expect(
      await refusal(service.add(admin(), { host: "140.82.112.3" })),
    ).toEqual({ code: "BAD_REQUEST", reason: "credential_route_host" });
    expect(await rowCount()).toBe(0);
  });

  test("the same IP address at another port is added", async () => {
    const { destination } = await service.add(admin(), {
      host: "140.82.112.3",
      port: 8443,
    });
    expect([destination.host, destination.port]).toEqual([
      "140.82.112.3",
      8443,
    ]);
  });

  test("a row kept before its address became a credential host's stays", async () => {
    mcpServersOfA = [];
    await service.add(admin(), { host: "93.184.216.41" });
    mcpServersOfA = ["https://mcp.example.com/v1/mcp"];
    expect(
      await refusal(service.add(admin(), { host: "93.184.216.41" })),
    ).toEqual({ code: "BAD_REQUEST", reason: "credential_route_host" });
    expect(
      (await service.list(admin())).items.map((row) => [row.host, row.port]),
    ).toEqual([["93.184.216.41", 443]]);
  });

  test("[보안] one of the package download hosts, however it is written, is refused and nothing is saved", async () => {
    redirectHosts = ["API.Example.com:443", "[2001:DB8::7]:8443"];
    for (const body of [
      { host: "api.example.com" },
      { host: "API.EXAMPLE.COM.", port: 443 },
      { host: "2001:db8:0::7", port: 8443 },
      { host: "[2001:db8::7]", port: 8443 },
    ]) {
      expect([body, await refusal(service.add(admin(), body))]).toEqual([
        body,
        { code: "BAD_REQUEST", reason: "packages_redirect_host" },
      ]);
    }
    expect(await rowCount()).toBe(0);
  });

  test("[보안] a package download host saved after the list was read is refused by the store under its lock, and nothing is saved", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["api.example.com:443"])],
    );
    expect(
      await refusal(service.add(admin(), { host: "api.example.com" })),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "packages_redirect_host",
    });
    expect(await rowCount()).toBe(0);
  });

  test("the same host at another port, or a name beside a package download host, is added", async () => {
    redirectHosts = ["api.example.com:443", "example.com:443"];
    await service.add(admin(), { host: "api.example.com", port: 8443 });
    await service.add(admin(), { host: "docs.example.com" });
    expect(
      (await service.list(admin())).items.map((row) => [row.host, row.port]),
    ).toEqual([
      ["api.example.com", 8443],
      ["docs.example.com", 443],
    ]);
  });

  test("a row kept before its address became a package download host stays", async () => {
    await service.add(admin(), { host: "api.example.com" });
    redirectHosts = ["api.example.com:443"];
    expect(
      (await service.list(admin())).items.map((row) => [row.host, row.port]),
    ).toEqual([["api.example.com", 443]]);
    expect(await store.allowedAddresses()).toEqual([
      { host: "api.example.com", port: 443 },
    ]);
  });

  test("what the package download hosts are held apart from: every workspace's and every agent's allowed addresses, each once", async () => {
    await service.add(admin(), { host: "api.example.com" });
    await service.add(admin(), {
      host: "api.example.com",
      agent_id: agentsOf.a,
    });
    await service.add(admin(), {
      host: "docs.example.com",
      port: 8443,
      agent_id: agentsOf.a,
    });
    await service.add(adminB(), { host: "api.example.com" });
    await service.add(adminB(), { host: "docs.example.com" });
    const sorted = (await store.allowedAddresses()).sort((a, b) =>
      `${a.host}:${a.port}`.localeCompare(`${b.host}:${b.port}`),
    );
    expect(sorted).toEqual([
      { host: "api.example.com", port: 443 },
      { host: "docs.example.com", port: 443 },
      { host: "docs.example.com", port: 8443 },
    ]);
  });
});

describe("who may see and change the list", () => {
  test("a member, and an admin's API key, are refused", async () => {
    for (const run of [
      service.list(member()),
      service.add(member(), { host: "api.example.com" }),
      service.add(adminKey(), { host: "api.example.com" }),
    ]) {
      expect((await refusal(run)).code).toBe("FORBIDDEN");
    }
    expect(await rowCount()).toBe(0);
  });

  test("an admin the policy lets manage, but not from a console session, is refused", async () => {
    const webSessionRequired = {
      code: "FORBIDDEN",
      reason: "web_session_required",
    } as const;
    expect(await refusal(service.list(adminOnApi()))).toEqual(
      webSessionRequired,
    );
    expect(
      await refusal(service.add(adminOnApi(), { host: "api.example.com" })),
    ).toEqual(webSessionRequired);
    expect(await rowCount()).toBe(0);
    expect(await receipts(ws.a)).toEqual([]);

    const { destination } = await service.add(admin(), {
      host: "api.example.com",
    });
    expect(await refusal(service.remove(adminOnApi(), destination.id))).toEqual(
      webSessionRequired,
    );
    expect(await rowCount()).toBe(1);
    expect((await receipts(ws.a)).map((r) => r.operation)).toEqual([
      "allow_egress_destination",
    ]);
  });

  // No route builds this caller: the policy grants workspace.manage to a
  // person only, and the web surface comes from a console session. The
  // service's own principal check is what refuses it if both ever give way.
  test("an API key on the web surface is refused even where the policy allows", async () => {
    const allowing: AuthorizationPolicy = {
      authorize: async () => ({
        outcome: "allow",
        reason_code: "ok",
        effective_scopes: [],
        policy_version: "test",
        decision_id: crypto.randomUUID(),
      }),
    };
    const open = createEgressDestinationService({
      ...deps,
      authorization: allowing,
    });
    const keyOnWeb = () =>
      callerFor(
        {
          kind: "api_key",
          id: crypto.randomUUID(),
          owner_id: ws.a,
          workspace_id: ws.a,
          scopes: [...scopesForRole("admin")],
        },
        { kind: "web" },
        crypto.randomUUID(),
        { creatorId: people.admin },
      );
    const webSessionRequired = {
      code: "FORBIDDEN",
      reason: "web_session_required",
    } as const;

    // The same service lets the admin person through, so only the key differs.
    const { destination } = await open.add(admin(), {
      host: "docs.example.com",
    });
    expect((await open.list(admin())).items.length).toBe(1);

    expect(await refusal(open.list(keyOnWeb()))).toEqual(webSessionRequired);
    expect(
      await refusal(open.add(keyOnWeb(), { host: "api.example.com" })),
    ).toEqual(webSessionRequired);
    expect(await refusal(open.remove(keyOnWeb(), destination.id))).toEqual(
      webSessionRequired,
    );
    expect(await rowCount()).toBe(1);
    expect((await receipts(ws.a)).map((r) => r.operation)).toEqual([
      "allow_egress_destination",
    ]);
  });

  test("another workspace neither sees nor removes a row", async () => {
    const { destination } = await service.add(admin(), {
      host: "api.example.com",
    });
    await service.add(adminB(), { host: "docs.example.com" });
    expect((await service.list(adminB())).items.map((i) => i.host)).toEqual([
      "docs.example.com",
    ]);
    expect(await refusal(service.remove(adminB(), destination.id))).toEqual({
      code: "NOT_FOUND",
      reason: undefined,
    });
    expect((await service.list(admin())).items.map((i) => i.host)).toEqual([
      "api.example.com",
    ]);
  });
});

describe("a person who is no longer an admin when the store reads the role", () => {
  // A workspace keeps one live admin, so a second one stays while the first goes.
  async function demote() {
    const other = crypto.randomUUID();
    await db.insert(users).values({
      id: other,
      email: "other-admin@example.com",
      displayName: "other-admin",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws.a, userId: other, role: "admin" });
    await pool.query(
      "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
      [ws.a, people.admin],
    );
  }
  const change = () => ({
    principal: admin(),
    actorUserId: people.admin,
    workspaceId: ws.a,
  });
  const newId = () => {
    const id = parseEgressDestinationId(crypto.randomUUID());
    if (id === null) throw new Error("not a destination id");
    return id;
  };

  test("the store adds nothing and writes no receipt", async () => {
    await demote();
    expect(
      await store.add({
        ...change(),
        id: newId(),
        agentId: null,
        host: "api.example.com",
        port: 443,
        network: "public",
      }),
    ).toEqual({ outcome: "actor_inactive" });
    expect(await rowCount()).toBe(0);
    expect(await receipts(ws.a)).toEqual([]);
  });

  test("the store removes nothing and writes no second receipt", async () => {
    const { destination } = await service.add(admin(), {
      host: "api.example.com",
    });
    await demote();
    const id = parseEgressDestinationId(destination.id);
    if (id === null) throw new Error("not a destination id");
    expect(await store.remove({ ...change(), id })).toEqual({
      outcome: "actor_inactive",
    });
    expect(await rowCount()).toBe(1);
    expect((await receipts(ws.a)).map((r) => r.operation)).toEqual([
      "allow_egress_destination",
    ]);
  });
});

describe("removing an allowed address", () => {
  test("deletes the row and writes what it was", async () => {
    const { destination } = await service.add(admin(), {
      host: "api.example.com",
      agent_id: agentsOf.a,
    });
    expect(await service.remove(admin(), destination.id)).toEqual({
      id: destination.id,
      deleted: true,
    });
    expect((await service.list(admin())).items).toEqual([]);
    expect((await receipts(ws.a)).map((r) => r.operation)).toEqual([
      "allow_egress_destination",
      "remove_egress_destination",
    ]);
    expect((await receipts(ws.a))[1]?.result).toEqual({
      destination_id: destination.id,
      host: "api.example.com",
      port: 443,
      scope: "agent",
      agent_id: agentsOf.a,
      network: "public",
      private_acknowledged: false,
      methods: null,
      path_patterns: [],
    });
    expect(await refusal(service.remove(admin(), destination.id))).toEqual({
      code: "NOT_FOUND",
      reason: undefined,
    });
  });

  test("an agent's rows go with the agent, and their receipts stay", async () => {
    await service.add(admin(), {
      host: "api.example.com",
      agent_id: agentsOf.a,
    });
    // Its admin row goes in the same statement, as the agent's own removal takes it.
    await pool.query(
      "WITH gone AS (DELETE FROM agent_admins WHERE agent_id = $1) DELETE FROM agents WHERE id = $1",
      [agentsOf.a],
    );
    expect(await rowCount()).toBe(0);
    expect((await receipts(ws.a)).map((r) => r.operation)).toEqual([
      "allow_egress_destination",
    ]);
  });
});

describe("carrying the installation's EGRESS_ALLOWLIST", () => {
  const ENTRIES = [
    { host: "a.example.com", port: 443 },
    { host: "b.example.com", port: 8443 },
  ];

  async function rows() {
    const { rows } = await pool.query<{
      workspace_id: string;
      agent_id: string | null;
      host: string;
      port: number;
      network: string;
      source: string;
      created_by_user_id: string | null;
    }>(
      "SELECT e.workspace_id, p.agent_id, e.host, e.port, e.network, e.source, e.created_by_user_id FROM egress_bundle_entries e JOIN egress_bundle_places p ON p.bundle_id = e.bundle_id ORDER BY e.workspace_id, e.host, e.port",
    );
    return rows;
  }

  test("every workspace gets exactly the entries, public, for all its agents, by nobody", async () => {
    expect(await store.carryEnvAllowlist(ENTRIES)).toEqual({
      outcome: "carried",
      workspaces: 2,
      added: 4,
    });
    const expected = [ws.a, ws.b].sort().flatMap((workspaceId) =>
      ENTRIES.map((entry) => ({
        workspace_id: workspaceId,
        agent_id: null,
        ...entry,
        network: "public",
        source: "env_import",
        created_by_user_id: null,
      })),
    );
    expect(await rows()).toEqual(expected);
    expect((await service.list(admin())).items).toMatchObject(
      ENTRIES.map((entry) => ({
        ...entry,
        agent_id: null,
        source: "env_import",
        created_by: null,
      })),
    );
    for (const workspaceId of [ws.a, ws.b]) {
      expect(
        // Written in one transaction: one time, so no order between them.
        (await receipts(workspaceId))
          .map((receipt) => [
            receipt.operation,
            (receipt.result as { by?: string }).by,
            (receipt.result as { host?: string }).host,
          ])
          .sort((x, y) => String(x[2]).localeCompare(String(y[2]))),
      ).toEqual([
        ["allow_egress_destination", "env_import", "a.example.com"],
        ["allow_egress_destination", "env_import", "b.example.com"],
      ]);
    }
  });

  test("a second carry adds nothing, so a row an admin took away stays away", async () => {
    await store.carryEnvAllowlist(ENTRIES);
    const [first] = (await service.list(admin())).items;
    if (first === undefined) throw new Error("nothing carried");
    await service.remove(admin(), first.id);
    const before = await rows();
    expect(await store.carryEnvAllowlist(ENTRIES)).toEqual({
      outcome: "already_carried",
    });
    expect(
      await store.carryEnvAllowlist([{ host: "c.example.com", port: 443 }]),
    ).toEqual({
      outcome: "already_carried",
    });
    expect(await rows()).toEqual(before);
    expect(await rowCount()).toBe(3);
  });

  test("a row an admin already has stays theirs and gets no second receipt", async () => {
    await service.add(admin(), { host: "api.example.com" });
    await store.carryEnvAllowlist([{ host: "api.example.com", port: 443 }]);
    const ofA = (await rows()).filter((row) => row.workspace_id === ws.a);
    expect(ofA).toMatchObject([
      {
        host: "api.example.com",
        source: "console",
        created_by_user_id: people.admin,
      },
    ]);
    expect((await receipts(ws.a)).map((r) => r.operation)).toEqual([
      "allow_egress_destination",
    ]);
    expect(
      (await rows()).filter((row) => row.workspace_id === ws.b),
    ).toMatchObject([{ host: "api.example.com", source: "env_import" }]);
  });

  test("with no workspace yet nothing is marked, and the first migrate after one carries", async () => {
    const empty = await migratedPGlite();
    try {
      const emptyDb = drizzle(empty, { schema }) as unknown as schema.Database;
      const emptyStore = createPostgresEgressDestinationStore(emptyDb);
      expect(await emptyStore.carryEnvAllowlist(ENTRIES)).toEqual({
        outcome: "no_workspace",
      });
      const marked = await empty.query(
        "SELECT key FROM installation_config WHERE key = 'egress_allowlist_carried'",
      );
      expect(marked.rows).toEqual([]);
      const id = crypto.randomUUID();
      await emptyDb
        .insert(workspaces)
        .values({ id, slug: "late", name: "late" });
      expect(await emptyStore.carryEnvAllowlist(ENTRIES)).toEqual({
        outcome: "carried",
        workspaces: 1,
        added: 2,
      });
    } finally {
      await empty.close();
    }
  });

  /** Migrate's carry over the real store and the console's judgment. */
  const carried = (value: string) =>
    carryEgressAllowlist({ EGRESS_ALLOWLIST: value }, store, {
      objectStoreUrl: "https://objects.example.com",
      resolve: deps.resolve,
    });

  test("[보안] a package download host, as saved when the carry holds its lock, is carried into no workspace, as the console refuses it (packages_redirect_host)", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["API.Example.com:443"])],
    );
    expect(
      await refusal(service.add(admin(), { host: "api.example.com" })),
    ).toEqual({ code: "BAD_REQUEST", reason: "packages_redirect_host" });
    const notes = await carried("api.example.com:443");
    expect(await rowCount()).toBe(0);
    expect(notes).toEqual([
      "EGRESS_ALLOWLIST entries 1 were not carried into the allowed addresses of the workspaces whose console refuses them (packages_redirect_host)",
      "EGRESS_ALLOWLIST was carried into the allowed addresses of 2 workspaces (0 added) and is no longer read; remove it",
    ]);
  });

  test("[보안] a model connection's endpoint, by name or by the address its name answers, a repository's git host and the object store are carried into no workspace, as the console refuses them (credential_route_host)", async () => {
    for (const host of [
      "llm.example.com",
      "93.184.216.40",
      "github.com",
      "objects.example.com",
    ]) {
      expect(await refusal(service.add(admin(), { host }))).toEqual({
        code: "BAD_REQUEST",
        reason: "credential_route_host",
      });
    }
    const notes = await carried(
      "llm.example.com:443,93.184.216.40:443,docs.example.com:443,github.com:443,objects.example.com:443",
    );
    expect(await rows()).toMatchObject([
      { workspace_id: [ws.a, ws.b].sort()[0], host: "docs.example.com" },
      { workspace_id: [ws.a, ws.b].sort()[1], host: "docs.example.com" },
    ]);
    expect(notes).toEqual([
      "EGRESS_ALLOWLIST entries 1, 2, 4, 5 were not carried into the allowed addresses of the workspaces whose console refuses them (credential_route_host)",
      "EGRESS_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) and is no longer read; remove it",
    ]);
  });

  test("[보안] the address a model connection's endpoint answers, written IPv4-mapped or NAT64, dotted or hex, in any case, is carried into no workspace (credential_route_host); the next address is", async () => {
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    const notes = await carried(
      "[::ffff:10.0.3.15]:443,[::ffff:a00:30f]:443,[::FFFF:A00:30F]:443,[64:ff9b::a00:30f]:443,[::ffff:a00:310]:443",
    );
    expect((await rows()).map((row) => `${row.host} ${row.port}`)).toEqual([
      "::ffff:a00:310 443",
      "::ffff:a00:310 443",
    ]);
    // Entries 2 and 3 are entry 1 as the console keeps it: carried once,
    // refused once.
    expect(notes).toEqual([
      "EGRESS_ALLOWLIST entries 1, 4 were not carried into the allowed addresses of the workspaces whose console refuses them (credential_route_host)",
      "EGRESS_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) and is no longer read; remove it",
    ]);
  });

  // Migrate reads no credential list: docs.example.com on one is carried.
  test("[보안] as migrate runs it, from the database alone: the console's refusals, a repository's git host among them, are carried into no workspace, and a credential list left set closes nothing", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["api.example.com:443"])],
    );
    const notes = await carryEgressAllowlistOnMigrate(db, {
      EGRESS_ALLOWLIST:
        "api.example.com:443,llm.example.com:443,github.com:443,docs.example.com:443",
      EGRESS_CREDENTIAL_ALLOWLIST: "docs.example.com:443",
    });
    expect((await rows()).map((row) => `${row.host}:${row.port}`)).toEqual([
      "docs.example.com:443",
      "docs.example.com:443",
    ]);
    expect(notes).toEqual([
      "EGRESS_ALLOWLIST entries 1 were not carried into the allowed addresses of the workspaces whose console refuses them (packages_redirect_host)",
      "EGRESS_ALLOWLIST entries 2, 3 were not carried into the allowed addresses of the workspaces whose console refuses them (credential_route_host)",
      "EGRESS_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) and is no longer read; remove it",
    ]);
  });
});

describe("saved allowed addresses the console would refuse now", () => {
  /** The warning's judgment over the real store; each name it resolved. */
  async function refusals() {
    const asked: string[] = [];
    const found = await savedAddressRefusals(db, {
      objectStoreUrl: "https://objects.example.com",
      resolve: (host) => {
        asked.push(host);
        return deps.resolve(host);
      },
      collectorHost: null,
    });
    return { found, asked };
  }

  test("[보안] public rows: a host a credential is carried to, by name or by the address its name answers, and a package download host, each once; the rows stay", async () => {
    await store.carryEnvAllowlist([
      { host: "api.example.com", port: 443 },
      { host: "github.com", port: 443 },
      { host: "93.184.216.40", port: 443 },
      { host: "docs.example.com", port: 443 },
    ]);
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["API.Example.com:443"])],
    );
    expect((await refusals()).found).toEqual([
      { host: "93.184.216.40:443", reason: "credential_route_host" },
      { host: "api.example.com:443", reason: "packages_redirect_host" },
      { host: "github.com:443", reason: "credential_route_host" },
    ]);
    expect(await rowCount()).toBe(8);
  });

  test("[보안] a row allowed for some methods or paths only is named like any other", async () => {
    await service.add(admin(), {
      host: "api.example.com",
      methods: ["GET"],
      path_patterns: ["^/v1/"],
    });
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["api.example.com:443"])],
    );
    expect((await refusals()).found).toEqual([
      { host: "api.example.com:443", reason: "packages_redirect_host" },
    ]);
  });

  test("[보안] private rows: a model connection's endpoint by name and by address, and a package download host; two address rows of one name resolve it once", async () => {
    await store.carryEnvAllowlist(
      [
        { host: "db.corp", port: 5432 },
        { host: "10.0.3.15", port: 5432 },
        { host: "10.0.3.16", port: 8080 },
        { host: "10.0.3.17", port: 8080 },
      ],
      "private",
    );
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp:5432",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["10.0.3.16:8080"])],
    );
    const { found, asked } = await refusals();
    expect(found).toEqual([
      { host: "10.0.3.15:5432", reason: "credential_route_host" },
      { host: "10.0.3.16:8080", reason: "packages_redirect_host" },
      { host: "db.corp:5432", reason: "credential_route_host" },
    ]);
    // 10.0.3.15:5432 is a row of both workspaces: db.corp is asked once.
    expect(asked.filter((host) => host === "db.corp")).toEqual(["db.corp"]);
    expect(new Set(asked).size).toBe(asked.length);
    expect(await rowCount()).toBe(8);
  });

  test("[보안] as the API's settings read it: the store server.ts builds names a model connection's endpoint and the object store, and no host for a credential list left set", async () => {
    await store.carryEnvAllowlist([
      { host: "llm.example.com", port: 443 },
      { host: "docs.example.com", port: 443 },
      { host: "api.example.com", port: 443 },
      { host: "objects.example.com", port: 443 },
    ]);
    const saved = process.env.EGRESS_CREDENTIAL_ALLOWLIST;
    process.env.EGRESS_CREDENTIAL_ALLOWLIST = "docs.example.com:443";
    let found: Awaited<
      ReturnType<
        ReturnType<typeof installationConfigStoreOf>["savedAddressRefusals"]
      >
    >;
    try {
      found = await installationConfigStoreOf(
        db,
        "https://objects.example.com",
      ).savedAddressRefusals();
    } finally {
      if (saved === undefined) delete process.env.EGRESS_CREDENTIAL_ALLOWLIST;
      else process.env.EGRESS_CREDENTIAL_ALLOWLIST = saved;
    }
    expect(found).toEqual([
      { host: "llm.example.com:443", reason: "credential_route_host" },
      { host: "objects.example.com:443", reason: "credential_route_host" },
    ]);
  });

  test("[보안] public rows carried before a model connection's endpoint answered their address, written IPv4-mapped or NAT64, dotted or hex, in any case, are named (credential_route_host); the next address is not", async () => {
    expect(
      await carryEgressAllowlist(
        {
          EGRESS_ALLOWLIST:
            "[::ffff:10.0.3.15]:443,[::ffff:a00:30f]:443,[::FFFF:A00:30F]:443,[64:ff9b::a00:30f]:443,[::ffff:a00:310]:443",
        },
        store,
        { objectStoreUrl: null, resolve: deps.resolve },
      ),
    ).toContain(
      "EGRESS_ALLOWLIST was carried into the allowed addresses of 2 workspaces (6 added) and is no longer read; remove it",
    );
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    expect((await refusals()).found).toEqual([
      { host: "[::ffff:a00:30f]:443", reason: "credential_route_host" },
      { host: "[64:ff9b::a00:30f]:443", reason: "credential_route_host" },
    ]);
    expect(await rowCount()).toBe(6);
  });

  test("[보안] a private row by a name that resolves to a private address is named (resolves_to_private); the row stays, and the same address as an IP is not named", async () => {
    await store.carryEnvAllowlist(
      [
        { host: "db.corp", port: 5432 },
        { host: "10.0.3.15", port: 5432 },
      ],
      "private",
    );
    expect((await refusals()).found).toEqual([
      { host: "db.corp:5432", reason: "resolves_to_private" },
    ]);
    expect(await rowCount()).toBe(4);
  });

  test("with no row the console refuses, nothing is named; a name is resolved for its answers, and one that does not resolve now is not named", async () => {
    await store.carryEnvAllowlist([
      { host: "docs.example.com", port: 443 },
      { host: "nowhere.corp", port: 443 },
    ]);
    const { found, asked } = await refusals();
    expect(found).toEqual([]);
    expect(asked.sort()).toEqual(["docs.example.com", "nowhere.corp"]);
  });
});

describe("carrying the installation's EGRESS_PRIVATE_ALLOWLIST at the API's start", () => {
  const GATEWAY = { WORKER_GATEWAY_URL: "http://gateway.internal:3200" };

  /** The carry over the real store and address judgment; what it asked. */
  async function carried(
    env: Record<string, string>,
    options: {
      network?: EgressDestinationServiceDeps["network"];
      stop?: AbortSignal;
    } = {},
  ) {
    const asked: string[] = [];
    const network = options.network ?? deps.network;
    const notes = await carryPrivateAllowlist({
      env: { ...GATEWAY, ...env },
      collectorHost: "collector.corp",
      network: (endpoint) => {
        asked.push(new URL(endpoint).hostname);
        return network(endpoint);
      },
      judge: consoleCarryJudge({
        objectStoreUrl: null,
        resolve: deps.resolve,
        collectorHost: "collector.corp",
      }),
      store,
      wait: async () => {},
      ...(options.stop === undefined ? {} : { stop: options.stop }),
    });
    return { notes, asked };
  }

  async function privateRows() {
    const { rows } = await pool.query<{
      workspace_id: string;
      agent_id: string | null;
      host: string;
      port: number;
      network: string;
      source: string;
    }>(
      "SELECT e.workspace_id, p.agent_id, e.host, e.port, e.network, e.source FROM egress_bundle_entries e JOIN egress_bundle_places p ON p.bundle_id = e.bundle_id ORDER BY e.workspace_id, e.host, e.port",
    );
    return rows;
  }

  test("unset or blank carries nothing, asks nothing and says nothing", async () => {
    for (const value of ["", " , "]) {
      expect(await carried({ EGRESS_PRIVATE_ALLOWLIST: value })).toEqual({
        notes: [],
        asked: [],
      });
    }
    expect(await carried({})).toEqual({ notes: [], asked: [] });
    expect(await rowCount()).toBe(0);
  });

  test("the worker gateway, by WORKER_GATEWAY_URL or the old compose defaults, and the trace ingest are left quietly: no row, only the word that the list is read no more", async () => {
    expect(
      await carried({
        EGRESS_PRIVATE_ALLOWLIST:
          "gateway.internal:3200,api:3200,host.docker.internal:3200",
      }),
    ).toEqual({
      notes: ["EGRESS_PRIVATE_ALLOWLIST is no longer read; remove it"],
      asked: [],
    });
    // An https gateway on its default port is the same gateway.
    expect(
      await carried({
        WORKER_GATEWAY_URL: "https://Gateway.Internal.",
        EGRESS_PRIVATE_ALLOWLIST: "gateway.internal:443",
      }),
    ).toEqual({
      notes: ["EGRESS_PRIVATE_ALLOWLIST is no longer read; remove it"],
      asked: [],
    });
    expect(await rowCount()).toBe(0);
    // The proxy opens the trace ingest by TRACE_INGEST_URL, the port it names
    // alone: another port on its host is judged as any entry is.
    const { asked } = await carried({
      TRACE_INGEST_URL: "http://DB.Corp:4319/v1",
      EGRESS_PRIVATE_ALLOWLIST: "db.corp:4319,db.corp:4320",
    });
    expect(asked).toEqual(["db.corp"]);
    expect(
      (await privateRows()).map(({ host, port }) => `${host}:${port}`),
    ).toEqual(["db.corp:4320", "db.corp:4320"]);
  });

  test("a private entry becomes a private address of every workspace, for all its agents, with a receipt by env_import; the notes name no host", async () => {
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST:
        "gateway.internal:3200, DB.Corp.:5432,db.corp:5432,10.0.3.16:8080",
    });
    expect(await privateRows()).toEqual(
      [ws.a, ws.b].sort().flatMap((workspaceId) =>
        [
          { host: "10.0.3.16", port: 8080 },
          { host: "db.corp", port: 5432 },
        ].map((entry) => ({
          workspace_id: workspaceId,
          agent_id: null,
          ...entry,
          network: "private",
          source: "env_import",
        })),
      ),
    );
    for (const workspaceId of [ws.a, ws.b]) {
      expect(
        (await receipts(workspaceId)).map((receipt) => [
          receipt.operation,
          (receipt.result as { by?: string }).by,
          (receipt.result as { network?: string }).network,
        ]),
      ).toEqual([
        ["allow_egress_destination", "env_import", "private"],
        ["allow_egress_destination", "env_import", "private"],
      ]);
    }
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (4 added) as private ones and is no longer read; remove it",
    ]);
  });

  test("what the console would refuse as a private address is left out and named by its place alone", async () => {
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST: [
        "*.corp:443",
        "db.corp:5432",
        "api.example.com:443",
        "local.corp:80",
        "postgres:5432",
        "nowhere.corp:443",
        "collector.corp:4318",
        "no-port",
      ].join(","),
    });
    expect((await privateRows()).map((row) => row.host)).toEqual([
      "db.corp",
      "db.corp",
    ]);
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST entries 1, 8 are no exact host:port and were not carried into the allowed addresses; add what they should open in the console",
      "EGRESS_PRIVATE_ALLOWLIST entries 7 name the trace collector's host and were not carried: agents send spans through the installation, never to the collector directly",
      "EGRESS_PRIVATE_ALLOWLIST entries 3, 4, 5, 6 do not resolve to private addresses outside the installation and were not carried into the allowed addresses; add what they should open in the console",
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) as private ones and is no longer read; remove it",
    ]);
    expect(notes.join(" ")).not.toMatch(/corp|example|postgres/);
  });

  test("[보안] a package download host, as saved when the carry holds its lock, is carried into no workspace, as the console refuses it (packages_redirect_host)", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["DB.Corp:5432", "10.0.3.15:5432"])],
    );
    expect(
      await refusal(
        service.add(admin(), {
          host: "10.0.3.15",
          port: 5432,
          acknowledge_private: true,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "packages_redirect_host" });
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST: "db.corp:5432",
    });
    expect(await rowCount()).toBe(0);
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST entries 1 were not carried into the allowed addresses of the workspaces whose console refuses them (packages_redirect_host)",
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (0 added) as private ones and is no longer read; remove it",
    ]);
  });

  test("[보안] a model connection's endpoint, by name or by the address its name answers, is carried into no workspace, as the console refuses it (credential_route_host)", async () => {
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp:5432",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    for (const host of ["db.corp", "10.0.3.15"]) {
      expect(
        await refusal(
          service.add(admin(), { host, port: 5432, acknowledge_private: true }),
        ),
      ).toEqual({ code: "BAD_REQUEST", reason: "credential_route_host" });
    }
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST: "db.corp:5432,10.0.3.15:5432",
    });
    expect(await rowCount()).toBe(0);
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST entries 1, 2 were not carried into the allowed addresses of the workspaces whose console refuses them (credential_route_host)",
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (0 added) as private ones and is no longer read; remove it",
    ]);
  });

  test("[보안] another name that resolves to that endpoint's private address is carried into no workspace (credential_route_host); a name on another private address is carried, and warned of", async () => {
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp:5432",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST: "alias.corp:5432,files.corp:5432",
    });
    expect((await privateRows()).map((row) => row.host)).toEqual([
      "files.corp",
      "files.corp",
    ]);
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST entries 1 were not carried into the allowed addresses of the workspaces whose console refuses them (credential_route_host)",
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) as private ones and is no longer read; remove it",
    ]);
    expect(
      await savedAddressRefusals(db, {
        objectStoreUrl: null,
        resolve: deps.resolve,
        collectorHost: null,
      }),
    ).toEqual([{ host: "files.corp:5432", reason: "resolves_to_private" }]);
  });

  test("[보안] a name that resolves to different private addresses at each lookup is still carried, and warned of; the console would refuse it as new", async () => {
    sequences["flip.corp"] = [["10.0.3.30"], ["10.0.3.31"]];
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST: "flip.corp:5432",
    });
    expect(asked["flip.corp"]).toBeGreaterThanOrEqual(2);
    expect((await privateRows()).map((row) => row.host)).toEqual([
      "flip.corp",
      "flip.corp",
    ]);
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) as private ones and is no longer read; remove it",
    ]);
    expect(
      await savedAddressRefusals(db, {
        objectStoreUrl: null,
        resolve: deps.resolve,
        collectorHost: null,
      }),
    ).toEqual([{ host: "flip.corp:5432", reason: "resolves_to_private" }]);
    expect(
      await refusal(
        service.add(admin(), {
          host: "flip.corp",
          port: 5433,
          acknowledge_private: true,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "resolves_to_private" });
  });

  test("[보안] that endpoint's address written IPv4-mapped or NAT64 is refused by the console and carried into no workspace (credential_route_host); another IPv6 address is not", async () => {
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp:5432",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    for (const host of [
      "[::ffff:10.0.3.15]",
      "[::ffff:a00:30f]",
      "[::FFFF:A00:30F]",
      "[64:ff9b::a00:30f]",
    ]) {
      expect([
        host,
        await refusal(
          service.add(admin(), { host, port: 5432, acknowledge_private: true }),
        ),
      ]).toEqual([
        host,
        { code: "BAD_REQUEST", reason: "credential_route_host" },
      ]);
    }
    // The carry takes an address carried inside IPv6 for no private one
    // before its judge is asked; the judge it hands the store refuses it too.
    const { notes } = await carried({
      EGRESS_PRIVATE_ALLOWLIST: "[::ffff:a00:30f]:5432,[64:ff9b::a00:30f]:5432",
    });
    expect(notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST entries 1, 2 do not resolve to private addresses outside the installation and were not carried into the allowed addresses; add what they should open in the console",
      "EGRESS_PRIVATE_ALLOWLIST is no longer read; remove it",
    ]);
    expect(
      await store.carryEnvAllowlist(
        [
          { host: "::ffff:a00:30f", port: 5432 },
          { host: "64:ff9b::a00:30f", port: 5432 },
          { host: "::ffff:a00:310", port: 5432 },
        ],
        "private",
        consoleCarryJudge({
          objectStoreUrl: "https://objects.example.com",
          resolve: deps.resolve,
          collectorHost: "collector.corp",
        }),
      ),
    ).toEqual({
      outcome: "carried",
      workspaces: 2,
      added: 2,
      refused: [
        { entry: 0, reason: "credential_route_host" },
        { entry: 1, reason: "credential_route_host" },
      ],
    });
    expect(
      (await privateRows()).map((row) => `${row.host} ${row.port}`),
    ).toEqual(["::ffff:a00:310 5432", "::ffff:a00:310 5432"]);
    const { destination } = await service.add(admin(), {
      host: "[2606:4700:4700::1111]",
      port: 5432,
    });
    expect([destination.host, destination.port]).toEqual([
      "2606:4700:4700::1111",
      5432,
    ]);
  });

  test("[보안] the API's start as the server wires it: a model connection's endpoint and a package download host stay out of every workspace, named by place and reason, where the same carry judging nothing takes them", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["db.corp:6432"])],
    );
    await db.insert(providerConnections).values({
      id: `conn_${crypto.randomUUID().slice(0, 8)}`,
      definition: {
        kind: "anthropic",
        endpoint: "https://db.corp:5432",
        auth: { kind: "api_key", stored: "connection:db" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    // Names alone: an address written out would send the judge's resolver,
    // the real one here, after every credential host.
    const LIST = "db.corp:5432,db.corp:6432,db.corp:7432";
    const carriedTo = async () =>
      (await privateRows())
        .map((row) => `${row.workspace_id === ws.a ? "a" : "b"} ${row.port}`)
        .sort();

    await carryPrivateAllowlist({
      env: { ...GATEWAY, EGRESS_PRIVATE_ALLOWLIST: LIST },
      collectorHost: null,
      network: deps.network,
      judge: () => async () => null,
      store,
      wait: async () => {},
    });
    expect(await carriedTo()).toEqual([
      "a 5432",
      "a 6432",
      "a 7432",
      "b 5432",
      "b 6432",
      "b 7432",
    ]);
    await pool.query(
      "DELETE FROM egress_bundle_entries WHERE source = 'env_import'",
    );
    await pool.query(
      "DELETE FROM installation_config WHERE key = 'egress_private_allowlist_carried'",
    );

    const warned: string[] = [];
    let logged = () => {};
    const done = new Promise<"logged">((resolve) => {
      logged = () => resolve("logged");
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), 3_000);
    });
    const saved = process.env.EGRESS_PRIVATE_ALLOWLIST;
    process.env.EGRESS_PRIVATE_ALLOWLIST = LIST;
    try {
      carryAllowlist(db, null, deps.network, {
        logger: {
          warn: (note) => {
            warned.push(note);
            logged();
          },
        },
        stop: new AbortController().signal,
      });
      // PGlite has one connection: a judge reading beside the carry's locked
      // transaction instead of on it waits behind that transaction forever.
      expect(await Promise.race([done, late])).toBe("logged");
    } finally {
      clearTimeout(timer);
      if (saved === undefined) delete process.env.EGRESS_PRIVATE_ALLOWLIST;
      else process.env.EGRESS_PRIVATE_ALLOWLIST = saved;
    }
    expect(await carriedTo()).toEqual(["a 7432", "b 7432"]);
    expect(warned).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST entries 1 were not carried into the allowed addresses of the workspaces whose console refuses them (credential_route_host)",
      "EGRESS_PRIVATE_ALLOWLIST entries 2 were not carried into the allowed addresses of the workspaces whose console refuses them (packages_redirect_host)",
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) as private ones and is no longer read; remove it",
    ]);
  });

  test("a judge's refusal holds in its own workspace alone; each entry and reason is named once", async () => {
    const asked: string[] = [];
    expect(
      await store.carryEnvAllowlist(
        [
          { host: "db.corp", port: 5432 },
          { host: "10.0.3.16", port: 8080 },
        ],
        "private",
        () => async (workspaceId, entry) => {
          asked.push(`${workspaceId === ws.a ? "a" : "b"} ${entry.host}`);
          return entry.host === "db.corp" ? "credential_route_host" : null;
        },
      ),
    ).toEqual({
      outcome: "carried",
      workspaces: 2,
      added: 2,
      refused: [{ entry: 0, reason: "credential_route_host" }],
    });
    expect(asked.sort()).toEqual([
      "a 10.0.3.16",
      "a db.corp",
      "b 10.0.3.16",
      "b db.corp",
    ]);
    expect(
      (await privateRows()).map((row) => [
        row.workspace_id,
        `${row.host}:${row.port}`,
      ]),
    ).toEqual(
      [ws.a, ws.b].sort().map((workspaceId) => [workspaceId, "10.0.3.16:8080"]),
    );
    expect(
      await store.carryEnvAllowlist(
        [{ host: "db.corp", port: 6432 }],
        "public",
        () => async (workspaceId) =>
          workspaceId === ws.a ? "packages_redirect_host" : null,
      ),
    ).toEqual({
      outcome: "carried",
      workspaces: 2,
      added: 1,
      refused: [{ entry: 0, reason: "packages_redirect_host" }],
    });
    const { rows } = await pool.query<{ workspace_id: string }>(
      "SELECT e.workspace_id FROM egress_bundle_entries e JOIN egress_bundle_places p ON p.bundle_id = e.bundle_id WHERE e.port = 6432",
    );
    expect(rows).toEqual([{ workspace_id: ws.b }]);
  });

  test("a second start adds nothing, so a row an admin took away stays away; the public carry's mark is not this one's", async () => {
    await store.carryEnvAllowlist([{ host: "api.example.com", port: 443 }]);
    const env = { EGRESS_PRIVATE_ALLOWLIST: "db.corp:5432" };
    expect((await carried(env)).notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses of 2 workspaces (2 added) as private ones and is no longer read; remove it",
    ]);
    const mine = (await service.list(admin())).items.find(
      (item) => item.host === "db.corp",
    );
    if (mine === undefined) throw new Error("nothing carried");
    await service.remove(admin(), mine.id);
    const before = await privateRows();
    expect((await carried(env)).notes).toEqual([
      "EGRESS_PRIVATE_ALLOWLIST was carried into the allowed addresses before, is not carried again and is no longer read; remove it",
    ]);
    expect(
      (await carried({ EGRESS_PRIVATE_ALLOWLIST: "db.corp:6432" })).notes,
    ).toHaveLength(1);
    expect(await privateRows()).toEqual(before);
  });

  test("stopped it carries nothing and marks nothing, so the next start carries; while the installation's hosts cannot be told it asks again", async () => {
    const env = { EGRESS_PRIVATE_ALLOWLIST: "db.corp:5432" };
    const stop = new AbortController();
    stop.abort();
    expect(await carried(env, { stop: stop.signal })).toEqual({
      notes: [],
      asked: [],
    });
    expect(await rowCount()).toBe(0);
    let unknown = 2;
    const waiting: EgressDestinationServiceDeps["network"] = async (url) =>
      unknown-- > 0
        ? { problem: "installation_hosts_unavailable" }
        : deps.network(url);
    expect((await carried(env, { network: waiting })).asked).toEqual([
      "db.corp",
      "db.corp",
      "db.corp",
    ]);
    expect(await rowCount()).toBe(2);
  });
});

describe("the hosts a skill's gate reads", () => {
  test("its own workspace's rows for every agent, never another workspace's or one agent's", async () => {
    await service.add(admin(), { host: "api.example.com" });
    await service.add(admin(), { host: "api.example.com", port: 8443 });
    await service.add(admin(), {
      host: "docs.example.com",
      agent_id: agentsOf.a,
    });
    const otherAdmin = caller(ws.b, people.adminB, "admin");
    await service.add(otherAdmin, { host: "github.com", port: 8443 });
    expect(await store.workspaceHosts(ws.a)).toEqual(["api.example.com"]);
    expect(await store.workspaceHosts(ws.b)).toEqual(["github.com"]);
    expect(await store.workspaceHosts(crypto.randomUUID())).toEqual([]);
  });

  test("the skill's gate reads its workspace's rows alone, never a forward list nor the worker gateway", async () => {
    await service.add(admin(), { host: "api.example.com" });
    const hosts = skillGateHosts(db);
    expect([...(await hosts(ws.a))]).toEqual(["api.example.com"]);
    expect([...(await hosts(ws.b))]).toEqual([]);
  });
});
