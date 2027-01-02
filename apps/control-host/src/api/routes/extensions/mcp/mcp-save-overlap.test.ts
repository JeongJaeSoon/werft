import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentWorkspaceMcpServerListSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  WEB_SESSION_COOKIE_NAME,
  workspaceMcpServerListSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresWorkspaceMcpStore,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  type IdentityStore,
  type ResolvedWebSession,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { errorOf } from "../../../../testing/api-error.ts";
import { createApiApp } from "../../../app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "../../../auth.ts";
import { registerAgentWorkspaceMcpRoutes } from "./agent-mcp.ts";
import { registerWorkspaceMcpServerRoutes } from "./workspace-mcp-servers.ts";

// Two owners have the same settings open and save one after the other, over
// the real routes, services and stores.
const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const people = { ada: randomUUID(), bo: randomUUID() };
type Person = keyof typeof people;

let client: PGlite;
let db: schema.Database;
let app: ReturnType<typeof createApiApp>;
const signedIn = new Map<string, ResolvedWebSession>();
const cookies = {} as Record<Person, string>;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows stand alone: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: WORKSPACE, slug: "overlap", name: "Overlap" });
  for (const [who, id] of Object.entries(people) as [Person, string][]) {
    const email = `${who}@example.invalid`;
    await db.insert(schema.users).values({ id, email, displayName: who });
    await db
      .insert(schema.memberships)
      .values({ workspaceId: WORKSPACE, userId: id, role: "owner" });
    const token = generateWebSessionToken();
    cookies[who] = `${WEB_SESSION_COOKIE_NAME}=${token}`;
    signedIn.set(Buffer.from(hashWebSessionToken(token)).toString("hex"), {
      sessionId: randomUUID(),
      userId: id,
      email,
      displayName: who,
      locale: null,
      workspaceId: WORKSPACE,
      role: "owner",
      expiresAt: new Date(Date.now() + 600_000),
    });
  }
  await fixtureAgent(db, {
    id: AGENT,
    workspaceId: WORKSPACE,
    managingTeamId: await fixtureTeam(db, WORKSPACE),
    slug: "alpha",
    name: "Alpha",
  });
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
  });
  const connections = servers();
  const workspaceMcp = createWorkspaceMcpService({
    authorization,
    store: connections,
    secretStoreOn: true,
    remote: {
      http: async () => {
        throw new Error("nothing here is sent out");
      },
      allowsUrl: () => true,
    },
    serverUrlProblem: () => null,
    serverNetwork: async () => ({ network: "public" }),
    redirectUriFor: () => null,
  });
  app = createApiApp({
    authorization,
    keyStore: { find: async () => null },
    hiddenAgentRefs: async () => ({
      agentIds: new Set(),
      releaseIds: new Set(),
    }),
    identity: {
      resolveWebSession: async (hash: Uint8Array) =>
        signedIn.get(Buffer.from(hash).toString("hex")) ?? null,
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    registerRoutes: (router) => {
      registerWorkspaceMcpServerRoutes(router, workspaceMcp);
      registerAgentWorkspaceMcpRoutes(
        router,
        createAgentWorkspaceMcpService({
          authorization,
          store: createPostgresAgentWorkspaceMcpStore(db),
          connections,
        }),
        workspaceMcp,
      );
    },
  });
});

afterAll(async () => {
  await client.close();
});

const sealing = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const servers = () => createPostgresWorkspaceMcpStore(db, sealing);
const toolsOf = (names: string[]) =>
  names.map((name) => ({ name, description: null }));

/** A server that takes both kinds of sign-in, connected with a token. */
async function register(): Promise<string> {
  const id = randomUUID();
  const url = "https://mcp.example.invalid/v1/mcp";
  const auth = "https://auth.example.invalid";
  await db.insert(schema.workspaceMcpServers).values({
    id,
    workspaceId: WORKSPACE,
    name: `tracker-${id.slice(0, 8)}`,
    url,
    authKind: "bearer",
    acceptedAuthKinds: ["bearer", "oauth"],
    network: "public",
    oauth: {
      issuer: auth,
      authorizationEndpoint: `${auth}/authorize`,
      tokenEndpoint: `${auth}/issue`,
      revocationEndpoint: null,
      registrationEndpoint: null,
      resource: url,
      scope: "read",
      issParameterSupported: false,
      tokenEndpointAuthMethods: ["none"],
      client: {
        registration: "manual",
        clientId: "console",
        authMethod: "none",
      },
    },
    tools: toolsOf(["look", "wipe"]),
    toolChoices: { look: "allow", wipe: "allow" },
    toolsReadAt: new Date(),
    createdByUserId: people.ada,
  });
  await db.insert(schema.workspaceMcpConnections).values({
    serverId: id,
    subject: "workspace",
    state: "active",
    generation: 1,
    connectedByUserId: people.ada,
    connectedAt: new Date(),
  });
  return id;
}

async function call(who: Person, path: string, body?: unknown) {
  return app.request(path, {
    method: body === undefined ? "GET" : "PUT",
    headers: {
      Cookie: cookies[who],
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function serverOf(id: string) {
  const { items } = workspaceMcpServerListSchema.parse(
    await (await call("ada", "/v1/workspace/mcp-servers")).json(),
  );
  const found = items.find((item) => item.id === id);
  if (found === undefined) throw new Error("the server is not listed");
  return found;
}

const receiptsOf = async (id: string) =>
  (await db.select().from(schema.receipts)).filter(
    ({ result }) => (result as { server_id?: string } | null)?.server_id === id,
  ).length;

type Save = {
  what: string;
  path: (serverId: string) => string;
  /** What a client reads, as the save says it read it. */
  read: (serverId: string) => Promise<Record<string, unknown>>;
  first: Record<string, unknown>;
  second: Record<string, unknown>;
};

const seenPermissions = (tools: { name: string; permission: string }[]) => ({
  expected_permissions: Object.fromEntries(
    tools.map(({ name, permission }) => [name, permission]),
  ),
});
const PERMISSION_SAVES = {
  first: { permissions: { look: "allow", wipe: "ask" } },
  second: { permissions: { look: "ask", wipe: "block" } },
};

const SAVES: Save[] = [
  {
    what: "tool permissions",
    path: (id) => `/v1/workspace/mcp-servers/${id}/tools`,
    read: async (id) => {
      const { tools } = await serverOf(id);
      return seenPermissions(tools);
    },
    ...PERMISSION_SAVES,
  },
  {
    what: "kinds of sign-in",
    path: (id) => `/v1/workspace/mcp-servers/${id}/accepted-auth-kinds`,
    read: async (id) => ({
      expected_accepted_auth_kinds: (await serverOf(id)).accepted_auth_kinds,
    }),
    first: { accepted_auth_kinds: ["bearer"] },
    second: { accepted_auth_kinds: ["oauth"], acknowledge_disconnects: true },
  },
  {
    what: "connection layers",
    path: (id) => `/v1/workspace/mcp-servers/${id}/connection-layers`,
    read: async (id) => ({
      expected_connection_layers: (await serverOf(id)).connection_layers,
    }),
    first: { connection_layers: ["workspace", "agent"] },
    second: {
      connection_layers: ["agent", "user"],
      acknowledge_disconnects: true,
    },
  },
  {
    what: "an agent's tool permissions",
    path: (id) => `/v1/agents/${AGENT}/mcp/workspace-servers/${id}/tools`,
    read: async (id) => {
      const { items } = agentWorkspaceMcpServerListSchema.parse(
        await (
          await call("ada", `/v1/agents/${AGENT}/mcp/workspace-servers`)
        ).json(),
      );
      return seenPermissions(
        items.find((item) => item.server_id === id)?.tools ?? [],
      );
    },
    ...PERMISSION_SAVES,
  },
];

describe.each(SAVES)("$what", ({ path, read, first, second }) => {
  test("a save over what another person saved since is refused and changes nothing; read again, it is saved", async () => {
    const id = await register();
    const seen = await read(id);
    expect((await call("ada", path(id), { ...seen, ...first })).status).toBe(
      200,
    );
    const saved = await read(id);
    expect(saved).not.toEqual(seen);

    const late = await call("bo", path(id), { ...seen, ...second });
    expect(late.status).toBe(412);
    expect((await errorOf(late)).code).toBe("VERSION_MISMATCH");
    expect(await read(id)).toEqual(saved);
    expect(await receiptsOf(id)).toBe(1);

    expect((await call("bo", path(id), { ...saved, ...second })).status).toBe(
      200,
    );
    expect(await read(id)).not.toEqual(saved);
    expect(await receiptsOf(id)).toBe(2);
  });

  test("a save that does not say what it read is refused and changes nothing", async () => {
    const id = await register();
    const seen = await read(id);
    expect((await call("bo", path(id), second)).status).toBe(400);
    expect(await read(id)).toEqual(seen);
  });
});

describe("a word for a tool the server no longer lists", () => {
  const relist = (id: string, names: string[]) =>
    db
      .update(schema.workspaceMcpServers)
      .set({ tools: toolsOf(names) })
      .where(eq(schema.workspaceMcpServers.id, id));

  const PERMISSIONS = SAVES.filter(({ first }) => "permissions" in first);

  test.each(PERMISSIONS)(
    "$what: a block stands through a save of the others, and is there when the tool is listed again",
    async ({ path, read, second }) => {
      const id = await register();
      await call("ada", path(id), { ...(await read(id)), ...second });
      await relist(id, ["look"]);
      const late = await call("bo", path(id), {
        permissions: { look: "allow" },
        expected_permissions: { look: "ask" },
      });
      expect(late.status).toBe(200);
      await relist(id, ["look", "wipe"]);
      expect(await read(id)).toEqual({
        expected_permissions: { look: "allow", wipe: "block" },
      });
    },
  );

  test.each(PERMISSIONS)(
    "$what: saves of two tools by two people both stand",
    async ({ path, read }) => {
      const id = await register();
      for (const [who, tool] of [
        ["ada", "look"],
        ["bo", "wipe"],
      ] as const) {
        const saved = await call(who, path(id), {
          permissions: { [tool]: "ask" },
          expected_permissions: { [tool]: "allow" },
        });
        expect(saved.status).toBe(200);
      }
      expect(await read(id)).toEqual({
        expected_permissions: { look: "ask", wipe: "ask" },
      });
    },
  );

  type Server = Partial<typeof schema.workspaceMcpServers.$inferInsert>;
  type Connection = Partial<typeof schema.workspaceMcpConnections.$inferInsert>;
  const toolsPath = (id: string) => `/v1/workspace/mcp-servers/${id}/tools`;
  const setServer = (id: string, server: Server) =>
    db
      .update(schema.workspaceMcpServers)
      .set({ toolDefault: "read_only", ...server })
      .where(eq(schema.workspaceMcpServers.id, id));
  const choicesOf = async (id: string) =>
    (
      await db
        .select({ kept: schema.workspaceMcpServers.toolChoices })
        .from(schema.workspaceMcpServers)
        .where(eq(schema.workspaceMcpServers.id, id))
    )[0]?.kept;
  const setConnection = (id: string, connection: Connection) =>
    db
      .update(schema.workspaceMcpConnections)
      .set({ state: "active", reauthReason: null, ...connection })
      .where(eq(schema.workspaceMcpConnections.serverId, id));
  /** A server with three tools it then lists no more, one of them blocked. */
  const gone = async () => {
    const id = await register();
    await setServer(id, {
      toolChoices: { look: "block", wipe: "allow", add: "ask", drop: "block" },
    });
    await relist(id, ["look"]);
    return id;
  };
  const saveLook = async (id: string) => {
    const answer = await call("ada", toolsPath(id), {
      permissions: { look: "block" },
      expected_permissions: { look: "block" },
    });
    expect(answer.status).toBe(200);
  };
  const lastResult = async (id: string) =>
    (await db.select().from(schema.receipts))
      .map(({ result }) => result as Record<string, unknown> | null)
      .filter((result) => result?.server_id === id)
      .at(-1);
  const wipeOf = async (id: string) => {
    await relist(id, ["look", "wipe"]);
    return (await serverOf(id)).tools.find(({ name }) => name === "wipe");
  };

  test("an allow and an ask go with the next save, whose receipt names the tools", async () => {
    const id = await gone();
    await saveLook(id);
    expect(await lastResult(id)).toMatchObject({
      before: { look: "block" },
      after: { look: "block" },
      dropped_allows: ["add", "wipe"],
    });
    expect(await choicesOf(id)).toEqual({ look: "block", drop: "block" });
    expect(await wipeOf(id)).toMatchObject({ permission: "block" });
  });

  test.each<[string, Server, Connection]>([
    ["the workspace is not connected", {}, { state: "none" }],
    [
      "the server asks to sign in again",
      {},
      { state: "needs_reauth", reauthReason: "expired" },
    ],
    ["the list was never read", { toolsReadAt: null }, {}],
    ["the list was cut short", { toolsIncomplete: "unfinished" }, {}],
  ])(
    "none goes while %s, and they go once the list is read",
    async (_, server, connection) => {
      const id = await gone();
      await setServer(id, server);
      await setConnection(id, connection);
      await saveLook(id);
      expect(await receiptsOf(id)).toBe(0);

      await setServer(id, { toolsReadAt: new Date(), toolsIncomplete: null });
      await setConnection(id, { state: "active" });
      await saveLook(id);
      expect(await lastResult(id)).toMatchObject({
        dropped_allows: ["add", "wipe"],
      });
    },
  );
});
