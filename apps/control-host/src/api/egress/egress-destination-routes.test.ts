import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import {
  type CreateEgressDestinationRequest,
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
  monitoringConnections,
  providerConnections,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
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
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { errorOf } from "../../testing/api-error.ts";
import { fakeWebSessions } from "../../testing/web-session.ts";
import { createApiApp } from "../app.ts";
import { connectionNetworkCheck } from "../installation/connection-network.ts";
import { installationConfigStoreOf } from "../installation-config.ts";
import { savedAddressRefusals, skillGateHosts } from "./egress-allowlist.ts";
import {
  egressModelEndpoints,
  egressRoutedHosts,
} from "./egress-credential-route.ts";
import { egressDestinationRoutes } from "./egress-destination-routes.ts";

// Allowed addresses over the real policy, store, address judgment and
// credential-route check; only name resolution is a table.

const secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");

/** All seven methods: the API keeps them as null, every method. */
const EVERY = {
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
} as const satisfies { methods: CreateEgressDestinationRequest["methods"] };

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
  "static.crates.io": ["104.16.0.36"],
  "repo1.maven.org": ["104.16.0.37"],
  "objects.example.com": ["93.184.216.42"],
  "npm.pkg.github.com": ["140.82.112.34"],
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
const admin = () => caller(ws.a, people.admin, "owner");
const member = () => caller(ws.a, people.member, "member");
const adminB = () => caller(ws.b, people.adminB, "owner");
const adminKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: ws.a,
      workspace_id: ws.a,
      scopes: [...scopesForRole("owner")],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: people.admin },
  );

// The policy grants an owner person workspace.manage on any surface (and
// refuses every API key, stored or not, before the service looks further);
// only the web-session check in the service stands between this caller and
// the list.
const adminOnApi = () =>
  callerFor(
    {
      kind: "user",
      id: people.admin,
      workspace_id: ws.a,
      role: "owner",
      scopes: [...scopesForRole("owner")],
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
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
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
    ["admin", ws.a, "owner"],
    ["member", ws.a, "member"],
    ["adminB", ws.b, "owner"],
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
    routedHosts: egressRoutedHosts(sources),
    directHosts: egressModelEndpoints(sources),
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

  test("a row brought in from an address set is a console row whose receipt names the set", async () => {
    const { destination } = await service.add(admin(), {
      host: "api.example.com",
      preset: "npm",
    });
    expect(destination.source).toBe("console");
    expect(destination).not.toHaveProperty("preset");
    expect(
      (await receipts(ws.a)).map(
        ({ result }) => (result as { preset?: unknown }).preset,
      ),
    ).toEqual(["npm"]);
  });

  test("[보안] methods left out or null open read only (GET, HEAD, OPTIONS); all seven open every method, kept as null", async () => {
    const left = await service.add(admin(), { host: "api.example.com" });
    expect(left.destination.methods).toEqual(["GET", "HEAD", "OPTIONS"]);
    const nulled = await service.add(admin(), {
      host: "api.example.com",
      methods: null,
    });
    expect(nulled).toEqual({ destination: left.destination, created: false });
    const every = await service.add(admin(), {
      host: "api.example.com",
      ...EVERY,
    });
    expect(every.created).toBe(true);
    expect(every.destination.methods).toBeNull();
    expect(
      (await receipts(ws.a)).map(
        ({ result }) => (result as { methods: unknown }).methods,
      ),
    ).toEqual([["GET", "HEAD", "OPTIONS"], null]);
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
    const whole = await service.add(admin(), {
      host: "api.example.com",
      ...EVERY,
    });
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
    const { rows } = await pool.query("SELECT outcome FROM authz_decisions");
    expect(rows).toEqual([]);
  });

  test("acknowledged, it is kept as private and the receipt says so", async () => {
    const { destination, created } = await service.add(admin(), {
      host: "10.0.3.15",
      port: 5432,
      acknowledge_private: true,
      ...EVERY,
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

  test("[보안] another name for a model connection's endpoint: judged as any name is, refused on a private or NAT64 address, saved on a public one", async () => {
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
    for (const [host, reason] of [
      ["alias.corp", "resolves_to_private"],
      ["nat64-alias.corp", "address_not_allowed"],
    ] as const) {
      expect([
        host,
        await refusal(
          service.add(admin(), { host, port: 5432, acknowledge_private: true }),
        ),
      ]).toEqual([host, { code: "BAD_REQUEST", reason }]);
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

  test("[보안] a wildcard other than a leading *. over two labels, a port in the host, a scheme, a path or a zone id", async () => {
    for (const host of [
      "*",
      "*.com",
      "docs.*.com",
      "example.*",
      "cdn*.example.com",
      "*.*.example.com",
      "*.10.0.0.1",
      "*.example.com:443",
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

  test("[보안] a leading *. over two labels is saved as public, unresolved, over the API and the console route, even over a credential host", async () => {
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
        secretKey,
      }),
    });
    const post = (host: string) =>
      app.request("/v1/workspace/egress-destinations", {
        method: "POST",
        headers: {
          Cookie: web.cookieFor("owner", { userId: people.admin }),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ host }),
      });
    const saved = await post("*.Docs.Example.com.");
    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({
      host: "*.docs.example.com",
      port: 443,
      network: "public",
      methods: ["GET", "HEAD", "OPTIONS"],
    });
    for (const host of ["*", "*.com", "docs.*.com", "cdn*.example.com"]) {
      const response = await post(host);
      expect([
        host,
        response.status,
        (await errorOf(response)).details,
      ]).toEqual([host, 400, { reason_code: "host_invalid" }]);
    }
    // llm.example.com is a model connection's: the wildcard still saves, and
    // the credential route keeps taking that name's requests.
    const over = await service.add(admin(), { host: "*.example.com" });
    expect(over.destination.host).toBe("*.example.com");
    expect(over.destination.notice).toBeUndefined();
    // An agent's manager asks; only a workspace owner adds.
    expect(
      await refusal(service.add(member(), { host: "*.example.org" })),
    ).toMatchObject({ code: "FORBIDDEN" });
  });

  test("[보안] a connection to an address the installation carries a credential to is refused, one it carries none to is saved", async () => {
    const web = fakeWebSessions(ws.a);
    const app = createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      registerRoutes: egressDestinationRoutes({
        db,
        authorization: deps.authorization,
        network: deps.network,
        objectStoreUrl: "https://objects.example.com",
        redirectHosts: deps.redirectHosts,
        secretKey,
      }),
    });
    const register = async (host: string) => {
      const response = await app.request("/v1/workspace/api-connections", {
        method: "POST",
        headers: {
          Cookie: web.cookieFor("owner", { userId: people.admin }),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: host,
          hosts: [{ host }],
          fields: [
            {
              field_no: 1,
              env_name: `KEY_${host.replaceAll(/[^a-z]/g, "_").toUpperCase()}`,
              placement: "bearer",
            },
          ],
        }),
      });
      return response.status === 201
        ? "saved"
        : (await errorOf(response)).details;
    };
    for (const host of [
      "llm.example.com",
      "github.com",
      "objects.example.com",
      "registry.npmjs.org",
    ])
      expect([host, await register(host)]).toEqual([
        host,
        { reason_code: "credential_route_host" },
      ]);
    for (const host of ["git.gone.example", "api.example.com"])
      expect([host, await register(host)]).toEqual([host, "saved"]);
    // A model connection's address takes a key of one's own once it is allowed.
    await service.add(admin(), { host: "llm.example.com" });
    expect(await register("llm.example.com")).toBe("saved");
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
        secretKey,
      }),
    });
    for (const host of ["0:0::0:0:0.0.0.1", "[0:0::0:0:0.0.0.1]"]) {
      const response = await app.request("/v1/workspace/egress-destinations", {
        method: "POST",
        headers: {
          Cookie: web.cookieFor("owner", { userId: people.admin }),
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

  test("[보안] a block row is saved unresolved with a receipt that says so, warns on a credential address and never claims direct calls", async () => {
    const { destination, created } = await service.add(admin(), {
      host: "llm.example.com",
      kind: "block",
    });
    expect(created).toBe(true);
    expect(destination).toMatchObject({
      kind: "block",
      network: null,
      notice: "credential_route",
    });
    expect(destination).not.toHaveProperty("direct_calls");
    expect(asked).toEqual({});
    expect(
      (await receipts(ws.a)).map(
        ({ result }) => (result as { kind?: unknown }).kind,
      ),
    ).toEqual(["block"]);
    // Listed as it was answered, beside an allow of the same address.
    await service.add(admin(), { host: "llm.example.com" });
    expect(
      (await service.list(admin())).items.map((item) => item.kind).sort(),
    ).toEqual(["block", undefined]);
  });

  test("[보안] a block takes no methods, paths or preset, and only an owner adds or removes one", async () => {
    for (const extra of [
      { methods: ["GET" as const] },
      { path_patterns: ["^/v1/"] },
      { preset: "npm" as const },
    ]) {
      expect(
        await refusal(
          service.add(admin(), {
            host: "api.example.com",
            kind: "block",
            ...extra,
          }),
        ),
      ).toEqual({ code: "BAD_REQUEST", reason: "block_narrowed" });
    }
    expect(
      (
        await refusal(
          service.add(member(), { host: "api.example.com", kind: "block" }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(await rowCount()).toBe(0);
    const { destination } = await service.add(admin(), {
      host: "*.example.com",
      kind: "block",
    });
    expect((await refusal(service.remove(member(), destination.id))).code).toBe(
      "FORBIDDEN",
    );
    await service.remove(admin(), destination.id);
    expect((await receipts(ws.a)).map(({ operation }) => operation)).toEqual([
      "allow_egress_destination",
      "remove_egress_destination",
    ]);
    expect(await rowCount()).toBe(0);
  });

  // No operator's list names them: the repository's git host and the object
  // store come from their settings, as the connection and the MCP server do.
  test("[보안] an address a credential is carried to for the workspace is saved and marked: a repository's git host, a model connection, an MCP server", async () => {
    for (const host of ["github.com", "llm.example.com", "mcp.example.com"]) {
      const { destination } = await service.add(admin(), { host });
      // Only the model connection's opens to the session's own calls.
      expect([host, destination.notice, destination.direct_calls]).toEqual([
        host,
        "credential_route",
        host === "llm.example.com" ? true : undefined,
      ]);
    }
    expect(
      (await service.list(admin())).items.map((item) => [
        item.host,
        item.direct_calls,
      ]),
    ).toContainEqual(["llm.example.com", true]);
    expect((await receipts(ws.a)).map(({ operation }) => operation)).toEqual(
      Array(3).fill("allow_egress_destination"),
    );
    // Another port of the same name carries none, nor a removed repository.
    for (const body of [
      { host: "github.com", port: 8443 },
      { host: "git.gone.example" },
    ]) {
      const { destination } = await service.add(admin(), body);
      expect(destination.notice).toBeUndefined();
    }
  });

  test("[보안] a public registry, GitHub Packages and the object store are saved, told which route they take (notice), listed so and removed with receipts", async () => {
    const added = [];
    for (const [host, notice] of [
      ["registry.npmjs.org", "packages_route"],
      ["npm.pkg.github.com", "credential_route"],
      ["objects.example.com", "credential_route"],
    ] as const) {
      const { destination, created } = await service.add(admin(), { host });
      expect([host, created, destination.notice]).toEqual([host, true, notice]);
      added.push(destination);
    }
    // Another port is no route of theirs: no notice.
    const other = await service.add(admin(), {
      host: "registry.npmjs.org",
      port: 8443,
    });
    expect(other.destination.notice).toBeUndefined();
    expect(
      (await service.list(admin())).items.map((item) => [
        item.host,
        item.port,
        item.notice,
      ]),
    ).toEqual([
      ["npm.pkg.github.com", 443, "credential_route"],
      ["objects.example.com", 443, "credential_route"],
      ["registry.npmjs.org", 443, "packages_route"],
      ["registry.npmjs.org", 8443, undefined],
    ]);
    for (const destination of added) {
      await service.remove(admin(), destination.id);
    }
    expect(
      (await receipts(ws.a)).map(({ operation, result }) => [
        operation,
        (result as { host: string }).host,
      ]),
    ).toEqual([
      ["allow_egress_destination", "registry.npmjs.org"],
      ["allow_egress_destination", "npm.pkg.github.com"],
      ["allow_egress_destination", "objects.example.com"],
      ["allow_egress_destination", "registry.npmjs.org"],
      ["remove_egress_destination", "registry.npmjs.org"],
      ["remove_egress_destination", "npm.pkg.github.com"],
      ["remove_egress_destination", "objects.example.com"],
    ]);
  });

  test("[보안] each name of a public registry is told the packages route, an allow and a block, over plain HTTP too", async () => {
    for (const body of [
      { host: "static.crates.io" },
      { host: "repo1.maven.org", port: 80 },
      { host: "repo.maven.apache.org", kind: "block" as const },
    ]) {
      const { destination } = await service.add(admin(), body);
      expect([body.host, destination.notice]).toEqual([
        body.host,
        "packages_route",
      ]);
    }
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
        (await service.add(admin(), { host: "github.com" })).destination.notice,
      ).toBe("credential_route");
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
      collectorHosts: async () => ["docs.example.com"],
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

  test("the hosts monitoring data goes to, as they are connected now", async () => {
    const hosts = {
      werft: "collector.example.com",
      claude_agent_sdk: "engine.example.com",
    } as const;
    await db.insert(monitoringConnections).values(
      (["werft", "claude_agent_sdk"] as const).map((source) => ({
        source,
        target: {
          destination: "custom" as const,
          endpoint: `http://${hosts[source]}:4318`,
        },
        signals: ["traces" as const],
        hasCredential: false,
      })),
    );
    const routes = egressDestinationRoutes({
      db,
      authorization: deps.authorization,
      network: deps.network,
      objectStoreUrl: null,
      redirectHosts: deps.redirectHosts,
      secretKey,
    });
    const web = fakeWebSessions(ws.a);
    const app = createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      registerRoutes: routes,
    });
    for (const host of Object.values(hosts)) {
      const response = await app.request("/v1/workspace/egress-destinations", {
        method: "POST",
        headers: {
          Cookie: web.cookieFor("owner", { userId: people.admin }),
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ host, port: 443 }),
      });
      expect([host, response.status]).toEqual([host, 400]);
      expect((await errorOf(response)).details).toMatchObject({
        reason_code: "trace_collector_host",
      });
    }
    expect(await rowCount()).toBe(0);
  });

  // The mark is by name: the proxy holds the address to its own judgment.
  test("an IP address a credential host answers is saved as any other", async () => {
    const { destination } = await service.add(admin(), {
      host: "140.82.112.3",
    });
    expect([destination.host, destination.notice]).toEqual([
      "140.82.112.3",
      undefined,
    ]);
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
  test("a member, and an owner's API key, are refused", async () => {
    for (const run of [
      service.list(member()),
      service.add(member(), { host: "api.example.com" }),
      service.add(adminKey(), { host: "api.example.com" }),
    ]) {
      expect((await refusal(run)).code).toBe("FORBIDDEN");
    }
    expect(await rowCount()).toBe(0);
  });

  test("an owner the policy lets manage, but not from a console session, is refused", async () => {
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
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        crypto.randomUUID(),
        { creatorId: people.admin },
      );
    const webSessionRequired = {
      code: "FORBIDDEN",
      reason: "web_session_required",
    } as const;

    // The same service lets the owner person through, so only the key differs.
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

describe("a person who is no longer an owner when the store reads the role", () => {
  // A workspace keeps one live owner, so a second one stays while the first goes.
  async function demote() {
    const other = crypto.randomUUID();
    await db.insert(users).values({
      id: other,
      email: "other-admin@example.com",
      displayName: "other-admin",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws.a, userId: other, role: "owner" });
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
      ...EVERY,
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
    // Its manager row goes in the same statement, as the agent's own removal takes it.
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

describe("saved allowed addresses the console would refuse now", () => {
  /** Rows an earlier release carried in, the console's refusals or not. */
  async function kept(
    entries: readonly { host: string; port: number }[],
    network: "public" | "private" = "public",
  ) {
    for (const workspaceId of [ws.a, ws.b]) {
      const bundleId = crypto.randomUUID();
      await db
        .insert(schema.egressBundles)
        .values({ id: bundleId, workspaceId, name: "default" });
      await db
        .insert(schema.egressBundlePlaces)
        .values({ bundleId, workspaceId, agentId: null });
      await db.insert(schema.egressBundleEntries).values(
        entries.map((entry) => ({
          ...entry,
          id: crypto.randomUUID(),
          bundleId,
          workspaceId,
          network,
          source: "env_import" as const,
        })),
      );
    }
  }

  test("a carried row lists as env_import, created by nobody, and an owner can remove it", async () => {
    await kept([{ host: "docs.example.com", port: 443 }]);
    const [row] = (await service.list(admin())).items;
    expect(row).toMatchObject({ source: "env_import", created_by: null });
    if (row === undefined) throw new Error("nothing listed");
    await service.remove(admin(), row.id);
    expect((await service.list(admin())).items).toEqual([]);
  });

  /** The warning's judgment over the real store; each name it resolved. */
  async function refusals() {
    const asked: string[] = [];
    const found = await savedAddressRefusals(db, {
      resolve: (host) => {
        asked.push(host);
        return deps.resolve(host);
      },
      collectorHosts: async () => [],
    });
    return { found, asked };
  }

  test("[보안] public rows: a package download host is named once, a host a credential is carried to is not; the rows stay", async () => {
    await kept([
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
      { host: "api.example.com:443", reason: "packages_redirect_host" },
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

  test("[보안] private rows: a name and a package download host are named, a model endpoint's address is not; two rows of one name resolve it once", async () => {
    await kept(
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
      { host: "10.0.3.16:8080", reason: "packages_redirect_host" },
      { host: "db.corp:5432", reason: "resolves_to_private" },
    ]);
    // db.corp:5432 is a row of both workspaces: db.corp is asked once.
    expect(asked.filter((host) => host === "db.corp")).toEqual(["db.corp"]);
    expect(new Set(asked).size).toBe(asked.length);
    expect(await rowCount()).toBe(8);
  });

  test("the store server.ts builds reads the saved package download hosts", async () => {
    await kept([{ host: "api.example.com", port: 443 }]);
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["api.example.com:443"])],
    );
    expect(
      await installationConfigStoreOf(db).savedAddressRefusals(),
    ).toContainEqual({
      host: "api.example.com:443",
      reason: "packages_redirect_host",
    });
  });

  test("[보안] a private row by a name that resolves to a private address is named (resolves_to_private); the row stays, and the same address as an IP is not named", async () => {
    await kept(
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
    await kept([
      { host: "docs.example.com", port: 443 },
      { host: "nowhere.corp", port: 443 },
    ]);
    const { found, asked } = await refusals();
    expect(found).toEqual([]);
    expect(asked.sort()).toEqual(["docs.example.com", "nowhere.corp"]);
  });
});

describe("the hosts a skill's gate reads", () => {
  test("its own workspace's rows for every agent, never another workspace's or one agent's", async () => {
    await service.add(admin(), { host: "api.example.com", ...EVERY });
    await service.add(admin(), {
      host: "api.example.com",
      port: 8443,
      ...EVERY,
    });
    await service.add(admin(), {
      host: "docs.example.com",
      agent_id: agentsOf.a,
      ...EVERY,
    });
    // A read-only row narrows the address, so the gate does not count it.
    await service.add(admin(), { host: "docs.example.com" });
    const otherAdmin = caller(ws.b, people.adminB, "owner");
    await service.add(otherAdmin, {
      host: "github.com",
      port: 8443,
      ...EVERY,
    });
    expect(await store.workspaceHosts(ws.a)).toEqual(["api.example.com"]);
    expect(await store.workspaceHosts(ws.b)).toEqual(["github.com"]);
    expect(await store.workspaceHosts(crypto.randomUUID())).toEqual([]);
  });

  test("the skill's gate reads its workspace's rows alone, never a forward list nor the worker gateway", async () => {
    await service.add(admin(), { host: "api.example.com", ...EVERY });
    const hosts = skillGateHosts(db);
    expect([...(await hosts(ws.a))]).toEqual(["api.example.com"]);
    expect([...(await hosts(ws.b))]).toEqual([]);
  });
});
