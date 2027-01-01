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
    toolDefault: "read_only",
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

const SAVES: Save[] = [
  {
    what: "tool permissions",
    path: (id) => `/v1/workspace/mcp-servers/${id}/tools`,
    read: async (id) => {
      const { tool_default, tools } = await serverOf(id);
      return {
        expected_tool_default: tool_default,
        expected_tool_choices: Object.fromEntries(
          tools.flatMap(({ name, choice }) =>
            choice === null ? [] : [[name, choice]],
          ),
        ),
      };
    },
    first: { tool_default: "read_only", tool_choices: { wipe: "block" } },
    second: { tool_default: "allow_all", tool_choices: { look: "allow" } },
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
    what: "tools blocked for an agent",
    path: (id) => `/v1/agents/${AGENT}/mcp/workspace-servers/${id}/tools`,
    read: async (id) => {
      const { items } = agentWorkspaceMcpServerListSchema.parse(
        await (
          await call("ada", `/v1/agents/${AGENT}/mcp/workspace-servers`)
        ).json(),
      );
      const tools = items.find((item) => item.server_id === id)?.tools ?? [];
      return {
        expected_tool_choices: Object.fromEntries(
          tools.flatMap(({ name, agent_blocked }) =>
            agent_blocked ? [[name, "block"]] : [],
          ),
        ),
      };
    },
    first: { tool_choices: { wipe: "block" } },
    second: { tool_choices: { look: "block" } },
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

  test.each(SAVES.filter(({ first }) => "tool_choices" in first))(
    "$what: a block stands through a save of the others, and is there when the tool is listed again",
    async ({ path, read, first, second }) => {
      const id = await register();
      await call("ada", path(id), { ...(await read(id)), ...first });
      const seen = await read(id);
      await relist(id, ["look"]);
      expect((await call("bo", path(id), { ...seen, ...second })).status).toBe(
        200,
      );
      await relist(id, ["look", "wipe"]);
      expect(await read(id)).toMatchObject({
        expected_tool_choices: {
          wipe: "block",
          ...(second.tool_choices as object),
        },
      });
    },
  );

  type Server = Partial<typeof schema.workspaceMcpServers.$inferInsert>;
  type Connection = Partial<typeof schema.workspaceMcpConnections.$inferInsert>;
  const toolsPath = (id: string) => `/v1/workspace/mcp-servers/${id}/tools`;
  const READ_ONLY = { tool_default: "read_only", tool_choices: {} };
  const setServer = (id: string, server: Server) =>
    db
      .update(schema.workspaceMcpServers)
      .set({ toolDefault: "read_only", ...server })
      .where(eq(schema.workspaceMcpServers.id, id));
  const setConnection = (id: string, connection: Connection) =>
    db
      .update(schema.workspaceMcpConnections)
      .set({ state: "active", reauthReason: null, ...connection })
      .where(eq(schema.workspaceMcpConnections.serverId, id));
  /** A server with `wipe` allowed, which it then lists no more. */
  const allowedThenGone = async () => {
    const id = await register();
    await setServer(id, { toolChoices: { wipe: "allow", drop: "block" } });
    await relist(id, ["look"]);
    return id;
  };
  /** Every tool put back to the default, as a person who sees the list does. */
  const saveDefaults = async (id: string) => {
    const answer = await call("ada", toolsPath(id), {
      ...READ_ONLY,
      expected_tool_default: "read_only",
      expected_tool_choices: {},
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

  test("the server names every allow the next save drops, and that save's receipt names the same", async () => {
    const id = await register();
    expect(await serverOf(id)).not.toHaveProperty("tool_allows_dropped");
    await setServer(id, {
      toolChoices: {
        wipe: "allow",
        look: "allow",
        drop: "block",
        add: "allow",
      },
    });
    await relist(id, ["look"]);
    const { tool_allows_dropped: told } = await serverOf(id);
    expect(told).toEqual(["add", "wipe"]);
    const answer = await call("ada", toolsPath(id), {
      ...READ_ONLY,
      expected_tool_default: "read_only",
      expected_tool_choices: { look: "allow" },
    });
    expect(answer.status).toBe(200);
    expect((await lastResult(id))?.dropped_allows).toEqual(told);
    expect(await serverOf(id)).not.toHaveProperty("tool_allows_dropped");
  });

  test("an allow goes with the next save, whose receipt names the tool", async () => {
    const id = await allowedThenGone();
    await saveDefaults(id);
    expect(await lastResult(id)).toMatchObject({
      before: { tool_choices: { drop: "block", wipe: "allow" } },
      after: { tool_choices: { drop: "block" } },
      dropped_allows: ["wipe"],
    });
    expect(await wipeOf(id)).toMatchObject({ choice: null, allowed: false });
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
    "no allow goes or is said to while %s, and it goes once the list is read",
    async (_, server, connection) => {
      const id = await allowedThenGone();
      await setServer(id, server);
      await setConnection(id, connection);
      expect(await serverOf(id)).not.toHaveProperty("tool_allows_dropped");
      await saveDefaults(id);
      expect(await receiptsOf(id)).toBe(0);

      await setServer(id, { toolsReadAt: new Date(), toolsIncomplete: null });
      await setConnection(id, { state: "active" });
      await saveDefaults(id);
      expect(await lastResult(id)).toMatchObject({ dropped_allows: ["wipe"] });
    },
  );
});
