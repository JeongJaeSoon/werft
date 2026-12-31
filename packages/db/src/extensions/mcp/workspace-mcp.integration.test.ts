import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  callerFor,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  type OutboundRequest,
  type OutboundResponse,
  type Principal,
  SecretKey,
  WORKSPACE_MCP_WORKSPACE as WORKSPACE_SUBJECT,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpStore,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, like, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresMemberStore } from "../../index.ts";
import * as schema from "../../schema.ts";
import {
  memberships,
  receipts,
  retiredCatalogMcp,
  secretValues,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { createPostgresMcpTokenRevocationStore } from "../../secrets/token-revocations.ts";
import { memberManageAllow } from "../../testing/member-manage-allow.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const FAKE_BEARER = "example-bearer-not-real";
const FAKE_ACCESS = "example-access-not-real";
const FAKE_REFRESH = "example-refresh-not-real";
const FAKE_CLIENT_VALUE = "example-client-value-not-real";
const FAKES = [FAKE_BEARER, FAKE_ACCESS, FAKE_REFRESH, FAKE_CLIENT_VALUE];

const PIN: WorkspaceMcpOAuthPin = {
  issuer: "https://auth.example.com",
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  revocationEndpoint: "https://auth.example.com/revoke",
  registrationEndpoint: "https://auth.example.com/register",
  resource: "https://mcp.example.com/v1/mcp",
  scope: "read:issues",
  issParameterSupported: true,
  tokenEndpointAuthMethods: ["client_secret_basic"],
  client: null,
};

const HOUR = 60 * 60 * 1000;
const MCP_URL = "https://mcp.example.com/v1/mcp";

/** A remote MCP server with no sign-in that lists `listed` and nothing else. */
function listingRemote(listed: unknown[]) {
  const answer = (
    status: number,
    json?: unknown,
    headers: Record<string, string> = {},
  ): OutboundResponse => ({
    status,
    text: json === undefined ? "" : JSON.stringify(json),
    headers: new Headers({ "Content-Type": "application/json", ...headers }),
  });
  return {
    http: async (request: OutboundRequest) => {
      const message = JSON.parse(request.body ?? "{}") as {
        id?: number;
        method?: string;
      };
      if (message.method === "initialize") {
        return answer(
          200,
          {
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: "2025-06-18", capabilities: {} },
          },
          { "mcp-session-id": "it-session" },
        );
      }
      if (message.method === "tools/list") {
        return answer(200, {
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: listed },
        });
      }
      return answer(202);
    },
    allowsUrl: () => true,
  };
}

/**
 * `listingRemote` that also signs people in: its authorization server's
 * answers are the usual ones, with `change` laid over them.
 */
function oauthRemote(
  change: {
    resource?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    registration?: Record<string, unknown>;
    token?: Record<string, unknown>;
  } = {},
) {
  const listing = listingRemote([{ name: "search" }]);
  const issuer = "https://auth.example.com";
  const json = (body: unknown, status = 200): OutboundResponse => ({
    status,
    text: JSON.stringify(body),
    headers: new Headers({ "Content-Type": "application/json" }),
  });
  return {
    allowsUrl: () => true,
    http: async (request: OutboundRequest) => {
      const at = `${request.method} ${request.url}`;
      if (
        at ===
        "GET https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp"
      ) {
        return json({
          resource: MCP_URL,
          authorization_servers: [issuer],
          scopes_supported: ["read"],
          ...change.resource,
        });
      }
      if (at === `GET ${issuer}/.well-known/oauth-authorization-server`) {
        return json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          registration_endpoint: `${issuer}/register`,
          code_challenge_methods_supported: ["S256"],
          ...change.metadata,
        });
      }
      if (at === `POST ${issuer}/register`) {
        return json({ client_id: "dcr-client", ...change.registration }, 201);
      }
      if (at === `POST ${issuer}/token`) {
        return json({
          access_token: FAKE_ACCESS,
          token_type: "Bearer",
          refresh_token: FAKE_REFRESH,
          expires_in: 3600,
          scope: "read",
          ...change.token,
        });
      }
      return listing.http(request);
    },
  };
}

integration("workspace MCP servers on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let store: WorkspaceMcpStore;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "workspace_mcp_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    store = createPostgresWorkspaceMcpStore(db, key);
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function workspace() {
    const id = randomUUID();
    await db.insert(workspaces).values({ id, slug: `ws-${id}`, name: "Acme" });
    return id;
  }

  async function member(
    workspaceId: string,
    role: "owner" | "member",
    displayName: string = role,
  ) {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return userId;
  }

  const asUser = (workspaceId: string, userId: string) => ({
    actorUserId: userId,
    principal: {
      ownerId: workspaceId,
      requestId: `req-${randomUUID()}`,
      actor: {
        principal: { kind: "user", id: userId },
        userId,
        workspaceId,
        apiKeyId: null,
      },
    } satisfies Principal,
  });

  async function team() {
    const ws = await workspace();
    return {
      ws,
      owner: await member(ws, "owner"),
      admin: await member(ws, "owner", "Owner Kim"),
      plain: await member(ws, "member"),
    };
  }

  function create(
    ws: string,
    actor: string,
    overrides: Partial<Parameters<WorkspaceMcpStore["create"]>[0]> = {},
  ) {
    return store.create({
      ...asUser(ws, actor),
      workspaceId: ws,
      id: randomUUID(),
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: "https://mcp.example.com/v1/mcp",
      authKind: "bearer",
      network: "public",
      oauth: null,
      bearerToken: FAKE_BEARER,
      ...overrides,
    });
  }

  async function created(...args: Parameters<typeof create>) {
    const result = await create(...args);
    if (result.outcome !== "created") throw new Error(result.outcome);
    return result.record;
  }

  const secretsOf = (ws: string) =>
    db
      .select()
      .from(secretValues)
      .where(
        and(
          eq(secretValues.workspaceId, ws),
          like(secretValues.purpose, "mcp_%"),
        ),
      );

  const purposesOf = async (ws: string) =>
    (await secretsOf(ws)).map((row) => row.purpose).sort();

  const receiptsOf = (ws: string) =>
    db.select().from(receipts).where(eq(receipts.ownerId, ws));

  /** Every row this workspace wrote, with no credential in plain text. */
  async function expectNoPlainCredential(ws: string) {
    const written = JSON.stringify({
      secrets: await secretsOf(ws),
      receipts: await receiptsOf(ws),
      connections: await db.select().from(workspaceMcpConnections),
    });
    for (const fake of FAKES) expect(written).not.toContain(fake);
  }

  async function startedFlow(
    ws: string,
    actor: string,
    serverId: string,
    expiresAt: Date,
  ) {
    const flowId = randomUUID();
    const current = (await store.get(ws, serverId))?.oauth?.client ?? null;
    const started = await store.beginFlow({
      ...asUser(ws, actor),
      workspaceId: ws,
      serverId,
      flowId,
      stateSha256: createHash("sha256").update(flowId).digest(),
      expiresAt,
      verifier: "example-verifier-not-real",
      expectedClientId: current?.clientId ?? null,
      registered:
        current !== null
          ? null
          : {
              client: {
                registration: "dcr",
                clientId: "client-1",
                authMethod: "client_secret_basic",
              },
              clientSecret: FAKE_CLIENT_VALUE,
            },
    });
    expect(started.outcome).toBe("started");
    return flowId;
  }

  async function connectedOAuth(ws: string, actor: string) {
    const server = await created(ws, actor, {
      authKind: "oauth",
      oauth: PIN,
      bearerToken: null,
    });
    const flowId = await startedFlow(
      ws,
      actor,
      server.id,
      new Date(Date.now() + HOUR),
    );
    const done = await store.completeFlow({
      ...asUser(ws, actor),
      workspaceId: ws,
      serverId: server.id,
      flowId,
      now: new Date(),
      tokens: {
        accessToken: FAKE_ACCESS,
        refreshToken: FAKE_REFRESH,
        expiresAt: new Date(Date.now() + HOUR),
        scope: "read:issues",
      },
    });
    if (done.outcome !== "connected") throw new Error(done.outcome);
    return done.record;
  }

  test("a static token connects as the owner who gave it, and only the cipher is stored", async () => {
    const { ws, admin } = await team();
    const record = await created(ws, admin);
    expect(record.connection).toMatchObject({
      state: "active",
      generation: 1,
      connectedBy: { userId: admin, displayName: "Owner Kim" },
    });
    expect(record.createdBy).toEqual({
      userId: admin,
      displayName: "Owner Kim",
    });
    expect(record.bearerLast4).toBe("real");
    expect(await store.credentialOf(ws, record.id, WORKSPACE_SUBJECT)).toEqual({
      kind: "bearer",
      token: FAKE_BEARER,
    });
    expect((await receiptsOf(ws)).map((row) => row.operation)).toEqual([
      "create_workspace_mcp_server",
    ]);
    await expectNoPlainCredential(ws);
  });

  test("a server that takes no credential connects as no one and stores nothing", async () => {
    const { ws, admin } = await team();
    const record = await created(ws, admin, {
      authKind: "none",
      bearerToken: null,
    });
    expect(record.authKind).toBe("none");
    expect(record.connection).toMatchObject({
      state: "active",
      generation: 1,
      connectedBy: null,
    });
    expect(record.connection.connectedAt).not.toBeNull();
    expect(record.bearerLast4).toBeNull();
    expect(await purposesOf(ws)).toEqual([]);
    expect(await store.credentialOf(ws, record.id, WORKSPACE_SUBJECT)).toEqual({
      kind: "none",
    });
    const asked = {
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: record.id,
    };
    expect(
      (await store.setBearerToken({ ...asked, token: "x".repeat(16) })).outcome,
    ).toBe("no_credential");
    expect((await store.disconnect(asked)).outcome).toBe("no_credential");
    expect(
      (
        await store.setOAuthClient({
          ...asked,
          client: {
            registration: "manual",
            clientId: "c1",
            authMethod: "none",
          },
          clientSecret: null,
        })
      ).outcome,
    ).toBe("not_oauth");
    expect(await purposesOf(ws)).toEqual([]);
    expect((await store.get(ws, record.id))?.connection.state).toBe("active");
    expect((await store.delete(asked)).outcome).toBe("deleted");
    expect(await store.get(ws, record.id)).toBeNull();
  });

  test("the receipts of a registration and a deletion say the server and its host:port, no more of the address", async () => {
    const { ws, admin } = await team();
    const { id } = await created(ws, admin, {
      url: "https://MCP.example.com/v1/mcp?team=kept-out",
    });
    await store.delete({ ...asUser(ws, admin), workspaceId: ws, serverId: id });
    const said = (await receiptsOf(ws)).filter((row) =>
      ["create_workspace_mcp_server", "delete_workspace_mcp_server"].includes(
        row.operation,
      ),
    );
    expect(said).toHaveLength(2);
    for (const { result } of said) {
      expect(result).toMatchObject({
        server_id: id,
        url: "https://mcp.example.com",
        host_port: "mcp.example.com:443",
      });
    }
  });

  describe("a server's network", () => {
    const createdReceipts = async (ws: string) =>
      (
        await db
          .select({ actor: receipts.actor, result: receipts.result })
          .from(receipts)
          .where(
            and(
              eq(receipts.ownerId, ws),
              eq(receipts.operation, "create_workspace_mcp_server"),
            ),
          )
      ).map((row) => ({
        actor: row.actor === null ? null : "person",
        result: row.result as Record<string, unknown>,
      }));

    test("a private server an owner acknowledged keeps its network, with one receipt naming it", async () => {
      const { ws, admin } = await team();
      const record = await created(ws, admin, {
        url: "http://mcp.lan:8080/mcp",
        authKind: "none",
        bearerToken: null,
        network: "private",
      });
      expect(record.network).toBe("private");
      const audit = await createdReceipts(ws);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor: "person",
        result: {
          network: "private",
          acknowledged_private: true,
          url: "http://mcp.lan:8080",
          host_port: "mcp.lan:8080",
        },
      });
      const publicOne = await created(ws, admin);
      expect(publicOne.network).toBe("public");
      const publicReceipt = (await createdReceipts(ws)).find(
        (row) => row.result.server_id === publicOne.id,
      );
      expect(publicReceipt?.result.network).toBe("public");
      expect(publicReceipt?.result).not.toHaveProperty("acknowledged_private");
    });

    test("the operator's private server is carried once, however often asked; one with a network stays", async () => {
      const { ws, admin } = await team();
      const old = await created(ws, admin, {
        url: "http://mcp.lan:8080/mcp",
        authKind: "none",
        bearerToken: null,
      });
      // As an image from before wrote it.
      await db
        .update(workspaceMcpServers)
        .set({ network: null })
        .where(eq(workspaceMcpServers.id, old.id));
      const said = await created(ws, admin);
      const imported = async () =>
        (await createdReceipts(ws)).filter((row) => row.actor === null);
      expect(
        (await store.unjudged()).filter((row) => row.workspaceId === ws),
      ).toEqual([{ workspaceId: ws, serverId: old.id, url: old.url }]);
      expect(await store.carryOperatorPrivate(ws, old.id)).toEqual({
        outcome: "carried",
      });
      // Again, from this replica or another: nothing more.
      expect(await store.carryOperatorPrivate(ws, old.id)).toEqual({
        outcome: "unchanged",
      });
      expect(await store.carryOperatorPrivate(ws, said.id)).toEqual({
        outcome: "unchanged",
      });
      expect((await store.get(ws, old.id))?.network).toBe("private");
      expect((await store.get(ws, said.id))?.network).toBe("public");
      expect(await imported()).toEqual([
        {
          actor: null,
          result: {
            server_id: old.id,
            name: old.name,
            url: "http://mcp.lan:8080",
            host_port: "mcp.lan:8080",
            auth_kind: "none",
            network: "private",
            by: "env_import",
          },
        },
      ]);
      expect(
        (await store.unjudged()).filter((row) => row.workspaceId === ws),
      ).toEqual([]);
    });

    test("the CHECK takes no other network", async () => {
      const { ws, admin } = await team();
      const record = await created(ws, admin);
      await expect(
        db
          .update(workspaceMcpServers)
          .set({ network: "internal" as "private" })
          .where(eq(workspaceMcpServers.id, record.id))
          .execute(),
      ).rejects.toThrow();
    });
  });

  test("a server of a kind this release does not know is not disconnected", async () => {
    const { ws, admin } = await team();
    const record = await created(ws, admin);
    // What a later release's migration could allow and write.
    await db.execute(
      sql`ALTER TABLE workspace_mcp_servers DROP CONSTRAINT workspace_mcp_servers_auth_kind_check, ADD CONSTRAINT workspace_mcp_servers_auth_kind_check CHECK (auth_kind IN ('oauth', 'bearer', 'none', 'mtls')) NOT VALID`,
    );
    await db
      .update(workspaceMcpServers)
      .set({ authKind: "mtls" as never })
      .where(eq(workspaceMcpServers.id, record.id));
    await db.delete(secretValues).where(eq(secretValues.workspaceId, ws));
    const before = (await store.get(ws, record.id))?.connection;
    expect(before?.state).toBe("active");
    const result = await store.disconnect({
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: record.id,
    });
    expect(result.outcome).toBe("unsupported_kind");
    expect((await store.get(ws, record.id))?.connection).toEqual(before);
    expect(
      await store.credentialOf(ws, record.id, WORKSPACE_SUBJECT),
    ).toBeNull();
    expect((await receiptsOf(ws)).map((row) => row.operation)).toEqual([
      "create_workspace_mcp_server",
    ]);
  });

  test("a credential left on a server that takes none, or of a kind this release does not know, is never read out", async () => {
    const { ws, admin } = await team();
    // One row holds a static token, the other an OAuth access and refresh token.
    const bearer = await created(ws, admin);
    const oauth = await connectedOAuth(ws, admin);
    await db.execute(
      sql`ALTER TABLE workspace_mcp_servers DROP CONSTRAINT workspace_mcp_servers_auth_kind_check, ADD CONSTRAINT workspace_mcp_servers_auth_kind_check CHECK (auth_kind IN ('oauth', 'bearer', 'none', 'mtls')) NOT VALID`,
    );
    const left = await purposesOf(ws);
    expect(left).toContain("mcp_bearer_token");
    expect(left).toContain("mcp_access_token");
    for (const record of [bearer, oauth]) {
      for (const kind of ["none", "mtls"] as const) {
        await db
          .update(workspaceMcpServers)
          .set({ authKind: kind as never, oauth: null })
          .where(eq(workspaceMcpServers.id, record.id));
        expect(await purposesOf(ws)).toEqual(left);
        expect(
          await store.credentialOf(ws, record.id, WORKSPACE_SUBJECT),
        ).toEqual(kind === "none" ? { kind: "none" } : null);
      }
    }
  });

  test("a member, or an owner no longer one, writes nothing", async () => {
    const { ws, admin, plain } = await team();
    expect((await create(ws, plain)).outcome).toBe("actor_inactive");
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(
        and(eq(memberships.workspaceId, ws), eq(memberships.userId, admin)),
      );
    expect((await create(ws, admin)).outcome).toBe("actor_inactive");
    expect(await store.list(ws)).toEqual([]);
    expect(await receiptsOf(ws)).toEqual([]);
  });

  test("a name is one tool prefix in a workspace; a retired catalog server's name is free", async () => {
    const { ws, admin } = await team();
    const other = await team();
    const catalogName = `catalog-${randomUUID().slice(0, 8)}`;
    await db.insert(retiredCatalogMcp).values({
      name: catalogName,
      url: "https://catalog.example.com/mcp",
      credentialRef: "docs",
    });
    expect((await create(ws, admin, { name: catalogName })).outcome).toBe(
      "created",
    );
    await created(ws, admin, { name: "tracker" });
    expect((await create(ws, admin, { name: "tracker" })).outcome).toBe(
      "name_taken",
    );
    // Another workspace's tools are another agent's; the prefix may repeat.
    expect(
      (await create(other.ws, other.admin, { name: "tracker" })).outcome,
    ).toBe("created");
  });

  // The service refuses `memory` for a new server; the table does not, so a
  // server registered under it before keeps its name.
  test("a server named memory stays", async () => {
    const { ws, admin } = await team();
    await created(ws, admin, { name: "memory" });
    expect((await store.list(ws)).map((server) => server.name)).toEqual([
      "memory",
    ]);
  });

  test("a workspace's servers are not counted: the 65th is created", async () => {
    const { ws, admin } = await team();
    for (let n = 0; n < 64; n += 1) await created(ws, admin);
    expect((await create(ws, admin)).outcome).toBe("created");
    expect(await store.list(ws)).toHaveLength(65);
  });

  test("a sign-in completes only for its starter, its flow and before it expires", async () => {
    const { ws, admin, owner } = await team();
    const server = await created(ws, admin, {
      authKind: "oauth",
      oauth: PIN,
      bearerToken: null,
    });
    expect(server.connection.state).toBe("none");
    const flowId = await startedFlow(
      ws,
      admin,
      server.id,
      new Date(Date.now() + HOUR),
    );
    const flow = await store.readFlow(ws, server.id);
    expect(flow).toMatchObject({
      flowId,
      startedByUserId: admin,
      verifier: "example-verifier-not-real",
      clientSecret: FAKE_CLIENT_VALUE,
      oauth: { client: { clientId: "client-1" } },
    });
    const tokens = {
      accessToken: FAKE_ACCESS,
      refreshToken: FAKE_REFRESH,
      expiresAt: new Date(Date.now() + HOUR),
      scope: "read:issues",
    };
    const complete = (
      actor: string,
      overrides: { flowId?: string; now?: Date } = {},
    ) =>
      store.completeFlow({
        ...asUser(ws, actor),
        workspaceId: ws,
        serverId: server.id,
        flowId,
        now: new Date(),
        tokens,
        ...overrides,
      });
    expect((await complete(owner)).outcome).toBe("actor_inactive");
    expect((await complete(admin, { flowId: randomUUID() })).outcome).toBe(
      "flow_gone",
    );
    expect(
      (await complete(admin, { now: new Date(Date.now() + 2 * HOUR) })).outcome,
    ).toBe("flow_gone");
    const done = await complete(admin);
    if (done.outcome !== "connected") throw new Error(done.outcome);
    expect(done.record.connection).toMatchObject({
      state: "active",
      generation: 1,
      grantedScope: "read:issues",
      connectedBy: { userId: admin },
    });
    expect(await store.readFlow(ws, server.id)).toBeNull();
    expect((await complete(admin)).outcome).toBe("flow_gone");
    expect(
      await store.credentialOf(ws, server.id, WORKSPACE_SUBJECT),
    ).toMatchObject({
      kind: "oauth",
      accessToken: FAKE_ACCESS,
      hasRefreshToken: true,
    });
    expect(await purposesOf(ws)).toEqual([
      "mcp_access_token",
      "mcp_client_secret",
      "mcp_refresh_token",
    ]);
    await expectNoPlainCredential(ws);
  });

  test("a sign-in past its expiry is gone even when the caller's clock is behind", async () => {
    const { ws, admin } = await team();
    const server = await created(ws, admin, {
      authKind: "oauth",
      oauth: PIN,
      bearerToken: null,
    });
    const flowId = await startedFlow(
      ws,
      admin,
      server.id,
      new Date(Date.now() - 1000),
    );
    const done = await store.completeFlow({
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: server.id,
      flowId,
      now: new Date(Date.now() - HOUR),
      tokens: {
        accessToken: FAKE_ACCESS,
        refreshToken: FAKE_REFRESH,
        expiresAt: null,
        scope: null,
      },
    });
    expect(done.outcome).toBe("flow_gone");
    expect((await store.get(ws, server.id))?.connection.state).toBe("none");
  });

  test("a sign-in built for one client does not start once another landed", async () => {
    const { ws, admin, owner } = await team();
    const server = await created(ws, admin, {
      authKind: "oauth",
      oauth: PIN,
      bearerToken: null,
    });
    await startedFlow(ws, owner, server.id, new Date(Date.now() + HOUR));
    const late = await store.beginFlow({
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: server.id,
      flowId: randomUUID(),
      stateSha256: createHash("sha256").update("late").digest(),
      expiresAt: new Date(Date.now() + HOUR),
      verifier: "example-verifier-not-real",
      expectedClientId: null,
      registered: {
        client: {
          registration: "dcr",
          clientId: "client-late",
          authMethod: "none",
        },
        clientSecret: null,
      },
    });
    expect(late.outcome).toBe("client_changed");
    const kept = await store.get(ws, server.id);
    expect(kept?.oauth?.client?.clientId).toBe("client-1");
    expect((await store.readFlow(ws, server.id))?.startedByUserId).toBe(owner);
  });

  test("a list read short is marked with why until a read ends; one of 300 tools is stored whole, and a later short read leaves it so", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    const tools = Array.from({ length: 300 }, (_, n) => ({
      name: `t${n}`,
      description: null,
      readOnly: false,
    }));
    const save = (incomplete: "too_large" | "unfinished" | null) =>
      store.saveTools({
        check: asUser(ws, admin),
        subject: WORKSPACE_SUBJECT,
        workspaceId: ws,
        serverId: server.id,
        generation: server.connection.generation,
        tools,
        skipped: 0,
        unlistable: null,
        incomplete,
        readAt: new Date(),
      });
    const short = await save("too_large");
    if (short.outcome !== "saved") throw new Error(short.outcome);
    expect(short.record.toolsIncomplete).toBe("too_large");
    const slow = await save("unfinished");
    if (slow.outcome !== "saved") throw new Error(slow.outcome);
    expect(slow.record.toolsIncomplete).toBe("unfinished");
    const whole = await save(null);
    if (whole.outcome !== "saved") throw new Error(whole.outcome);
    expect(whole.record.tools).toHaveLength(300);
    expect(whole.record.tools.at(-1)?.name).toBe("t299");
    expect(whole.record.toolsIncomplete).toBe(null);
    // The mark is of the list that is kept, and leaves its server out of every
    // session: the whole one stays, and only the answer says the read fell short.
    const later = await save("too_large");
    if (later.outcome !== "saved") throw new Error(later.outcome);
    expect(later.changes).toBe("unfinished");
    expect(later.record.toolsIncomplete).toBe(null);
    expect(later.record.toolsReadAt).toEqual(whole.record.toolsReadAt);
  });

  test("a tool list is stored only for the connection it was read with, by a manager", async () => {
    const { ws, admin, owner } = await team();
    const server = await connectedOAuth(ws, admin);
    const save = (actor: string, generation: number) =>
      store.saveTools({
        check: asUser(ws, actor),
        subject: WORKSPACE_SUBJECT,
        workspaceId: ws,
        serverId: server.id,
        generation,
        tools: [{ name: "search", description: null, readOnly: true }],
        skipped: 0,
        unlistable: null,
        incomplete: null,
        readAt: new Date(),
      });
    const saved = await save(admin, server.connection.generation);
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.record.tools).toEqual([{ name: "search", description: null }]);
    expect(saved.record.toolsReadOnly).toEqual(["search"]);
    expect((await save(admin, server.connection.generation + 1)).outcome).toBe(
      "stale",
    );
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(
        and(eq(memberships.workspaceId, ws), eq(memberships.userId, admin)),
      );
    expect((await save(admin, server.connection.generation)).outcome).toBe(
      "actor_inactive",
    );
    const off = await store.disconnect({
      ...asUser(ws, owner),
      workspaceId: ws,
      serverId: server.id,
    });
    if (off.outcome !== "disconnected") throw new Error(off.outcome);
    expect((await save(owner, server.connection.generation)).outcome).toBe(
      "stale",
    );
    expect((await save(owner, off.record.connection.generation)).outcome).toBe(
      "stale",
    );
    expect(
      (
        await store.saveTools({
          check: asUser(ws, owner),
          subject: WORKSPACE_SUBJECT,
          workspaceId: ws,
          serverId: randomUUID(),
          generation: 1,
          tools: [],
          skipped: 0,
          unlistable: null,
          incomplete: null,
          readAt: new Date(),
        })
      ).outcome,
    ).toBe("not_found");
  });

  test("a tool sessions cannot list is kept with the list and goes with the next read", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    const save = (
      unlistable: { tool: string; hint: string; value: string } | null,
    ) =>
      store.saveTools({
        check: asUser(ws, admin),
        subject: WORKSPACE_SUBJECT,
        workspaceId: ws,
        serverId: server.id,
        generation: server.connection.generation,
        tools: [
          { name: "search", description: null, readOnly: true },
          { name: "h_str", description: null, readOnly: false },
        ],
        skipped: 0,
        unlistable,
        incomplete: null,
        readAt: new Date(),
      });
    const saved = await save({
      tool: "h_str",
      hint: "readOnlyHint",
      value: '"true"',
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.record.toolsUnlistable).toEqual({
      tool: "h_str",
      hint: "readOnlyHint",
      value: '"true"',
    });
    expect(saved.record.tools).toEqual([
      { name: "search", description: null },
      { name: "h_str", description: null },
    ]);
    expect((await store.get(ws, server.id))?.toolsUnlistable).toEqual({
      tool: "h_str",
      hint: "readOnlyHint",
      value: '"true"',
    });
    const fixed = await save(null);
    if (fixed.outcome !== "saved") throw new Error(fixed.outcome);
    expect(fixed.record.toolsUnlistable).toBeNull();
  });

  test("a list with no kept tool still keeps the tool sessions cannot list, in its own column", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    const note = { tool: "bad name!", hint: "readOnlyHint", value: '"true"' };
    const saved = await store.saveTools({
      check: asUser(ws, admin),
      subject: WORKSPACE_SUBJECT,
      workspaceId: ws,
      serverId: server.id,
      generation: server.connection.generation,
      tools: [],
      skipped: 1,
      unlistable: note,
      incomplete: null,
      readAt: new Date(),
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.record.tools).toEqual([]);
    expect(saved.record.toolsUnlistable).toEqual(note);
    const [row] = await db
      .select({
        tools: workspaceMcpServers.tools,
        unlistable: workspaceMcpServers.toolsUnlistable,
      })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, server.id));
    expect(row).toEqual({ tools: [], unlistable: note });
    expect((await store.get(ws, server.id))?.toolsUnlistable).toEqual(note);
  });

  test("a note left inside a tool entry by an earlier release is never read", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    await db
      .update(workspaceMcpServers)
      .set({
        tools: [
          {
            name: "search",
            description: null,
            unlistable: { tool: "old", hint: "readOnlyHint", value: "1" },
          },
        ] as never,
      })
      .where(eq(workspaceMcpServers.id, server.id));
    const read = await store.get(ws, server.id);
    expect(read?.tools).toEqual([{ name: "search", description: null }]);
    expect(read?.toolsUnlistable).toBeNull();
  });

  test("a name and a hint value cut at an emoji register and read again; the row holds the list", async () => {
    const { ws, admin } = await team();
    const grin = "😀";
    const remote = listingRemote([
      {
        name: "a".repeat(199) + grin,
        annotations: { readOnlyHint: "a".repeat(198) + grin },
      },
      { name: "search", description: "d".repeat(1023) + grin },
    ]);
    const service = createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store,
      secretStoreOn: true,
      remote,
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: () => null,
    });
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: FAKE_BEARER,
    });
    const note = {
      tool: "a".repeat(199),
      hint: "readOnlyHint" as const,
      value: `"${"a".repeat(198)}`,
    };
    const stored = () =>
      db
        .select({
          tools: workspaceMcpServers.tools,
          readAt: workspaceMcpServers.toolsReadAt,
          unlistable: workspaceMcpServers.toolsUnlistable,
        })
        .from(workspaceMcpServers)
        .where(eq(workspaceMcpServers.id, registered.id));
    for (const answered of [
      registered,
      await service.refreshTools(caller, registered.id),
    ]) {
      expect(answered.tools_unlistable).toEqual(note);
      expect(answered.tools_read_at).not.toBeNull();
    }
    const [row] = await stored();
    expect(row?.tools).toEqual([
      { name: "search", description: "d".repeat(1023) },
    ]);
    expect(row?.readAt).not.toBeNull();
    expect(row?.unlistable).toEqual(note);
  });

  function serviceListing(listed: unknown[]) {
    return createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store,
      secretStoreOn: true,
      remote: listingRemote(listed),
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: () => null,
    });
  }

  test("annotations that are not an object reach the registration and a read again as the annotations hint", async () => {
    const { ws, admin } = await team();
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const cases: [unknown, string][] = [
      [null, "null"],
      ["x", '"x"'],
      [[], "[]"],
      [5, "5"],
    ];
    for (const [index, [annotations, value]] of cases.entries()) {
      const service = serviceListing([{ name: "ann_t", annotations }]);
      const registered = await service.create(caller, {
        name: `ann${index}`,
        url: MCP_URL,
        auth_kind: "bearer",
        token: FAKE_BEARER,
      });
      const expected = {
        tool: "ann_t",
        hint: "annotations" as const,
        value,
      };
      expect(registered.tools_unlistable).toEqual(expected);
      expect(
        (await service.refreshTools(caller, registered.id)).tools_unlistable,
      ).toEqual(expected);
      const [row] = await db
        .select({ unlistable: workspaceMcpServers.toolsUnlistable })
        .from(workspaceMcpServers)
        .where(eq(workspaceMcpServers.id, registered.id));
      expect(row?.unlistable).toEqual(expected);
    }
  });

  test("a tool named with a surrogate alone is left out of a registration and a read again; an emoji name is kept", async () => {
    const { ws, admin } = await team();
    const grin = "😀";
    const service = serviceListing([
      { name: `n${grin.charAt(0)}m` },
      { name: `n${grin.charAt(1)}m` },
      { name: `n${grin}m` },
    ]);
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: FAKE_BEARER,
    });
    for (const answered of [
      registered,
      await service.refreshTools(caller, registered.id),
    ]) {
      expect(answered.tools.map((tool) => tool.name)).toEqual([`n${grin}m`]);
      expect(answered.tools_skipped).toBe(2);
      expect(answered.tools_read_at).not.toBeNull();
    }
    const [row] = await db
      .select({
        tools: workspaceMcpServers.tools,
        deletedAt: workspaceMcpServers.deletedAt,
      })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, registered.id));
    expect(row?.tools).toEqual([{ name: `n${grin}m`, description: null }]);
    expect(row?.deletedAt).toBeNull();
  });

  const NUL = String.fromCharCode(0);
  const FFFD = String.fromCharCode(0xfffd);

  test("a NUL in a tool's description registers and reads again, stored as U+FFFD", async () => {
    const { ws, admin } = await team();
    const service = serviceListing([
      { name: "search", description: `a${NUL}b` },
    ]);
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: FAKE_BEARER,
    });
    for (const answered of [
      registered,
      await service.refreshTools(caller, registered.id),
    ]) {
      expect(
        answered.tools.map((tool) => [tool.name, tool.description]),
      ).toEqual([["search", `a${FFFD}b`]]);
    }
    const [row] = await db
      .select({
        tools: workspaceMcpServers.tools,
        deletedAt: workspaceMcpServers.deletedAt,
      })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, registered.id));
    expect(row?.tools).toEqual([{ name: "search", description: `a${FFFD}b` }]);
    expect(row?.deletedAt).toBeNull();
  });

  test("a tool named with a NUL is left out of a registration and a read again", async () => {
    const { ws, admin } = await team();
    const service = serviceListing([{ name: `n${NUL}m` }, { name: "search" }]);
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: FAKE_BEARER,
    });
    for (const answered of [
      registered,
      await service.refreshTools(caller, registered.id),
    ]) {
      expect(answered.tools.map((tool) => tool.name)).toEqual(["search"]);
      expect(answered.tools_skipped).toBe(1);
    }
    const [row] = await db
      .select({ deletedAt: workspaceMcpServers.deletedAt })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, registered.id));
    expect(row?.deletedAt).toBeNull();
  });

  test("a tool named with a NUL whose annotations are null registers; the note names it with U+FFFD", async () => {
    const { ws, admin } = await team();
    const service = serviceListing([{ name: `x${NUL}y`, annotations: null }]);
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: FAKE_BEARER,
    });
    const expected = {
      tool: `x${FFFD}y`,
      hint: "annotations" as const,
      value: "null",
    };
    expect(registered.tools).toEqual([]);
    expect(registered.tools_skipped).toBe(1);
    expect(registered.tools_unlistable).toEqual(expected);
    expect(
      (await service.refreshTools(caller, registered.id)).tools_unlistable,
    ).toEqual(expected);
    const [row] = await db
      .select({ unlistable: workspaceMcpServers.toolsUnlistable })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, registered.id));
    expect(row?.unlistable).toEqual(expected);
  });

  function serviceSigningIn(remote: ReturnType<typeof oauthRemote>) {
    return createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store,
      secretStoreOn: true,
      remote,
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: (id) => `https://console.example.com/mcp/${id}/callback`,
    });
  }

  const serversOf = (ws: string) =>
    db
      .select({
        id: workspaceMcpServers.id,
        oauth: workspaceMcpServers.oauth,
      })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.workspaceId, ws));

  test("a lone surrogate in a tool's description registers and reads again, stored as U+FFFD", async () => {
    const { ws, admin } = await team();
    const lone = "😀".charAt(0);
    const service = serviceListing([
      { name: "search", description: `a${lone}b${lone}` },
    ]);
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: FAKE_BEARER,
    });
    for (const answered of [
      registered,
      await service.refreshTools(caller, registered.id),
    ]) {
      expect(
        answered.tools.map((tool) => [tool.name, tool.description]),
      ).toEqual([["search", `a${FFFD}b${FFFD}`]]);
    }
    const [row] = await db
      .select({ tools: workspaceMcpServers.tools })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, registered.id));
    expect(row?.tools).toEqual([
      { name: "search", description: `a${FFFD}b${FFFD}` },
    ]);
  });

  test("a url with a NUL is refused as a bad request and no server is stored", async () => {
    const { ws, admin } = await team();
    const service = serviceListing([{ name: "search" }]);
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    for (const url of [
      `${MCP_URL}?a=${NUL}`,
      `https://mcp.example.com/${NUL}`,
    ]) {
      await expect(
        service.create(caller, {
          name: "tracker",
          url,
          auth_kind: "bearer",
          token: FAKE_BEARER,
        }),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        details: { reason_code: "url_invalid" },
      });
    }
    expect(await serversOf(ws)).toEqual([]);
  });

  test("a NUL in the metadata's scopes_supported fails an OAuth registration as mcp_failed and stores no server", async () => {
    const { ws, admin } = await team();
    const service = serviceSigningIn(
      oauthRemote({ resource: { scopes_supported: [`read${NUL}`] } }),
    );
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    await expect(
      service.create(caller, {
        name: "tracker",
        url: MCP_URL,
        auth_kind: "oauth",
      }),
    ).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "mcp_failed" },
    });
    expect(await serversOf(ws)).toEqual([]);
  });

  test("a lone surrogate in the metadata's scopes_supported fails an OAuth registration as mcp_failed and stores no server", async () => {
    const { ws, admin } = await team();
    const service = serviceSigningIn(
      oauthRemote({
        metadata: { scopes_supported: [`read${"😀".charAt(0)}`] },
      }),
    );
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    await expect(
      service.create(caller, {
        name: "tracker",
        url: MCP_URL,
        auth_kind: "oauth",
      }),
    ).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "mcp_failed" },
    });
    expect(await serversOf(ws)).toEqual([]);
  });

  test("a NUL in the authorization_endpoint's query and in token_endpoint_auth_methods_supported fail an OAuth registration as mcp_failed", async () => {
    const { ws, admin } = await team();
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    for (const metadata of [
      { authorization_endpoint: `https://auth.example.com/authorize?x=${NUL}` },
      { token_endpoint_auth_methods_supported: [`none${NUL}`] },
    ]) {
      await expect(
        serviceSigningIn(oauthRemote({ metadata })).create(caller, {
          name: "tracker",
          url: MCP_URL,
          auth_kind: "oauth",
        }),
      ).rejects.toMatchObject({
        code: "BACKEND_UNAVAILABLE",
        details: { reason_code: "mcp_failed" },
      });
    }
    expect(await serversOf(ws)).toEqual([]);
  });

  test("a NUL in the client id of a registration fails the sign-in start as mcp_failed and the pin keeps no client", async () => {
    const { ws, admin } = await team();
    const service = serviceSigningIn(
      oauthRemote({ registration: { client_id: `c${NUL}1` } }),
    );
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const created = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "oauth",
    });
    await expect(service.startOAuth(caller, created.id)).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "mcp_failed" },
    });
    const [row] = await serversOf(ws);
    expect(row?.oauth?.client).toBeNull();
  });

  test("a NUL in the scope of the token answer fails the callback as mcp_failed and leaves the server unconnected", async () => {
    const { ws, admin } = await team();
    const service = serviceSigningIn(
      oauthRemote({ token: { scope: `read${NUL}` } }),
    );
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const created = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "oauth",
    });
    const started = await service.startOAuth(caller, created.id);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    await expect(
      service.completeOAuth(caller, created.id, {
        code: "example-code",
        state,
      }),
    ).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "mcp_failed" },
    });
    const [connection] = await db
      .select({
        state: workspaceMcpConnections.state,
        grantedScope: workspaceMcpConnections.grantedScope,
      })
      .from(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, created.id));
    expect(connection).toEqual({ state: "none", grantedScope: null });
  });

  test("a clean OAuth sign-in through the same remote connects and keeps its scope", async () => {
    const { ws, admin } = await team();
    const service = serviceSigningIn(oauthRemote());
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const created = await service.create(caller, {
      name: "tracker",
      url: MCP_URL,
      auth_kind: "oauth",
    });
    const started = await service.startOAuth(caller, created.id);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    const server = await service.completeOAuth(caller, created.id, {
      code: "example-code",
      state,
    });
    expect(server.connection).toMatchObject({
      state: "active",
      granted_scope: "read",
    });
  });

  test("a new token whose tools cannot be stored leaves the existing server in place", async () => {
    const { ws, admin } = await team();
    const caller = callerFor(
      userPrincipal(admin, ws, "owner"),
      { kind: "web" },
      randomUUID(),
    );
    const registered = await serviceListing([{ name: "search" }]).create(
      caller,
      {
        name: "tracker",
        url: MCP_URL,
        auth_kind: "bearer",
        token: FAKE_BEARER,
      },
    );
    const failing = createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store: {
        ...store,
        saveTools: async () => {
          throw new Error("storage went away");
        },
      },
      secretStoreOn: true,
      remote: listingRemote([{ name: "search" }]),
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: () => null,
    });
    await expect(
      failing.putBearerToken(caller, registered.id, { token: FAKE_BEARER }),
    ).rejects.toThrow("storage went away");
    const [row] = await db
      .select({
        deletedAt: workspaceMcpServers.deletedAt,
        tools: workspaceMcpServers.tools,
      })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, registered.id));
    expect(row?.deletedAt).toBeNull();
    expect(row?.tools).toEqual([{ name: "search", description: null }]);
  });

  test("a refresh stores what it decided under the lock", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    const seen: (string | null)[] = [];
    const refreshed = await store.refresh(
      ws,
      server.id,
      WORKSPACE_SUBJECT,
      async (input) => {
        seen.push(input.refreshToken, input.clientSecret);
        return {
          kind: "store",
          tokens: {
            accessToken: "example-access-2",
            refreshToken: null,
            expiresAt: new Date(Date.now() + HOUR),
            scope: "read:issues",
          },
          grantedScope: "read:issues",
        };
      },
    );
    expect(seen).toEqual([FAKE_REFRESH, FAKE_CLIENT_VALUE]);
    expect(refreshed?.connection.state).toBe("active");
    expect(
      await store.credentialOf(ws, server.id, WORKSPACE_SUBJECT),
    ).toMatchObject({
      accessToken: "example-access-2",
      hasRefreshToken: true,
    });
    const backedOff = await store.refresh(
      ws,
      server.id,
      WORKSPACE_SUBJECT,
      async () => ({
        kind: "backoff",
      }),
    );
    expect(backedOff?.connection.refreshFailedAt).toBeInstanceOf(Date);
    const reauth = await store.refresh(
      ws,
      server.id,
      WORKSPACE_SUBJECT,
      async () => ({
        kind: "reauth",
        reason: "invalid_client",
        dropClient: true,
      }),
    );
    expect(reauth?.connection).toMatchObject({
      state: "needs_reauth",
      reauthReason: "invalid_client",
      refreshFailedAt: null,
    });
    expect(reauth?.oauth?.client).toBeNull();
    expect(
      await store.credentialOf(ws, server.id, WORKSPACE_SUBJECT),
    ).toBeNull();
    expect(await purposesOf(ws)).toEqual([]);
    expect(
      await store.refresh(ws, server.id, WORKSPACE_SUBJECT, async () => ({
        kind: "keep",
      })),
    ).toBeNull();
  });

  test("disconnect hands back what to revoke and drops the person's tokens", async () => {
    const { ws, admin, owner } = await team();
    const server = await connectedOAuth(ws, admin);
    const result = await store.disconnect({
      ...asUser(ws, owner),
      workspaceId: ws,
      serverId: server.id,
    });
    if (result.outcome !== "disconnected") throw new Error(result.outcome);
    const booked = await createPostgresMcpTokenRevocationStore(db, key).claim(
      result.revocationId ?? "",
    );
    expect(booked?.revocation).toEqual({
      oauth: {
        ...PIN,
        client: {
          registration: "dcr",
          clientId: "client-1",
          authMethod: "client_secret_basic",
        },
      },
      token: FAKE_REFRESH,
      hint: "refresh_token",
      clientSecret: FAKE_CLIENT_VALUE,
    });
    expect(result.record.connection).toMatchObject({
      state: "none",
      generation: 2,
      connectedBy: null,
    });
    expect(await purposesOf(ws)).toEqual(["mcp_client_secret"]);

    const bearer = await created(ws, admin);
    await store.disconnect({
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: bearer.id,
    });
    expect(
      await store.credentialOf(ws, bearer.id, WORKSPACE_SUBJECT),
    ).toBeNull();
    expect((await store.get(ws, bearer.id))?.bearerLast4).toBeNull();
    expect(
      (await receiptsOf(ws)).filter(
        (row) => row.operation === "disconnect_workspace_mcp_server",
      ),
    ).toHaveLength(2);
  });

  test("a new client drops the tokens issued to the old one", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    const saved = await store.setOAuthClient({
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: server.id,
      client: {
        registration: "manual",
        clientId: "client-2",
        authMethod: "none",
      },
      clientSecret: null,
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.record.connection.state).toBe("none");
    expect(saved.record.oauth?.client?.clientId).toBe("client-2");
    expect(saved.record.hasClientSecret).toBe(false);
    expect(await purposesOf(ws)).toEqual([]);
  });

  test("delete marks the row and takes its connection and every secret", async () => {
    const { ws, admin } = await team();
    const server = await connectedOAuth(ws, admin);
    const result = await store.delete({
      ...asUser(ws, admin),
      workspaceId: ws,
      serverId: server.id,
    });
    expect(result).toMatchObject({
      outcome: "deleted",
      revocation: { token: FAKE_REFRESH },
    });
    expect(await store.get(ws, server.id)).toBeNull();
    expect(
      await db
        .select()
        .from(workspaceMcpConnections)
        .where(eq(workspaceMcpConnections.serverId, server.id)),
    ).toEqual([]);
    expect(await purposesOf(ws)).toEqual([]);
    expect(
      (
        await store.delete({
          ...asUser(ws, admin),
          workspaceId: ws,
          serverId: server.id,
        })
      ).outcome,
    ).toBe("not_found");
    const [kept] = await db
      .select()
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, server.id));
    expect(kept).toMatchObject({ deletedBy: admin, oauth: null });
    expect(kept?.deletedAt).toBeInstanceOf(Date);
    expect(await store.list(ws)).toEqual([]);
    // The name is free again, and the deleted row is not counted.
    const again = await created(ws, admin, { name: server.name });
    expect(again.id).not.toBe(server.id);
    expect((await store.list(ws)).map((row) => row.id)).toEqual([again.id]);
  });

  test("disabling the person who connected leaves what they connected, and ends the sign-in they started", async () => {
    const { ws, admin, owner } = await team();
    const oauth = await connectedOAuth(ws, admin);
    const bearer = await created(ws, admin);
    const ownerServer = await connectedOAuth(ws, owner);
    // A sign-in they only started, on a server the owner connected.
    await startedFlow(ws, admin, ownerServer.id, new Date(Date.now() + HOUR));
    const offboarded = await createPostgresMemberStore(db).setAccess({
      decision: memberManageAllow({ workspaceId: ws, actorUserId: owner }),
      actor: {
        principal: asUser(ws, owner).principal,
        workspaceId: ws,
        userId: owner,
      },
      userId: admin,
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    });
    expect(offboarded.outcome).toBe("changed");
    for (const [id, kind, userId] of [
      [oauth.id, "oauth", admin],
      [bearer.id, "bearer", admin],
      [ownerServer.id, "oauth", owner],
    ] as const) {
      expect((await store.get(ws, id))?.connection).toMatchObject({
        state: "active",
        connectedBy: { userId },
      });
      expect((await store.credentialOf(ws, id, WORKSPACE_SUBJECT))?.kind).toBe(
        kind,
      );
    }
    expect(await store.readFlow(ws, ownerServer.id)).toBeNull();
    expect(
      await store.credentialOf(ws, ownerServer.id, WORKSPACE_SUBJECT),
    ).toMatchObject({
      kind: "oauth",
      hasRefreshToken: true,
    });
  });
});
