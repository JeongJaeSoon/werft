import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, SecretPurpose, UserId } from "@werft-ai/contracts";
import {
  type Caller,
  SecretKey,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpConnectionAuthKind,
  type WorkspaceMcpCredential,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  memberships,
  receipts,
  secretValues,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { readSecretInTx, writeSecretInTx } from "../../secrets/index.ts";
import { idOf, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

const fake = () => `fake-${randomBytes(12).toString("hex")}`;

const URL = "https://mcp.example.invalid/v1/mcp";
const CLIENT_ID = "console-client";
const pin = (): WorkspaceMcpOAuthPin => ({
  issuer: "https://auth.example.invalid",
  authorizationEndpoint: "https://auth.example.invalid/authorize",
  tokenEndpoint: "https://auth.example.invalid/token",
  revocationEndpoint: "https://auth.example.invalid/revoke",
  registrationEndpoint: null,
  resource: URL,
  scope: "read",
  issParameterSupported: false,
  tokenEndpointAuthMethods: ["none"],
  client: { registration: "manual", clientId: CLIENT_ID, authMethod: "none" },
});

/** The constraint that refused the write, or "accepted". */
async function refusedBy(write: Promise<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    return cause?.constraint ?? String(error);
  }
  return "accepted";
}

describe("how a workspace MCP connection signs in", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  const store = () => createPostgresWorkspaceMcpStore(db, key);

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    return { ws, admin: await person(db, ws, "admin") };
  }
  const by = (admin: Caller, ws: string) => ({
    actorUserId: idOf(admin),
    principal: admin,
    workspaceId: ws,
  });

  /** A server whose workspace connection signs in with `authKind`. */
  async function register(
    ws: string,
    admin: Caller,
    authKind: WorkspaceMcpConnectionAuthKind,
    accepted: WorkspaceMcpConnectionAuthKind[] | null,
    token: string | null = null,
  ): Promise<string> {
    const takesOauth = authKind === "oauth" || accepted?.includes("oauth");
    const created = await store().create({
      ...by(admin, ws),
      id: randomUUID(),
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: URL,
      authKind,
      acceptedAuthKinds: accepted,
      network: "public",
      oauth: takesOauth ? pin() : null,
      bearerToken: token,
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    return created.record.id;
  }

  const slot = (
    ws: string,
    serverId: string,
    ref: string,
    purpose: SecretPurpose,
  ) => ({
    workspaceId: ws,
    owner: { kind: "workspace_mcp" as const, id: `${serverId}:${ref}` },
    purpose,
  });

  /** What PR 6 and PR 12 will write: an active connection of `subject`. */
  async function connect(
    ws: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
    authKind: WorkspaceMcpConnectionAuthKind,
    secrets: Partial<Record<SecretPurpose, string>>,
    accessExpiresAt: Date | null = null,
  ) {
    const ref = workspaceMcpSubjectRef(subject);
    await db.transaction(async (tx) => {
      await tx.insert(workspaceMcpConnections).values({
        serverId,
        subject: ref,
        authKind,
        state: "active",
        generation: 1,
        connectedAt: new Date(),
        accessExpiresAt,
      });
      for (const [purpose, value] of Object.entries(secrets)) {
        await writeSecretInTx(
          tx,
          key,
          slot(ws, serverId, ref, purpose as SecretPurpose),
          value,
          null,
        );
      }
    });
  }

  /** The workspace signs in with OAuth; the tokens it now holds. */
  async function signIn(ws: string, admin: Caller, serverId: string) {
    const flowId = randomUUID();
    const started = await store().beginFlow({
      ...by(admin, ws),
      serverId,
      flowId,
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + 600_000),
      verifier: fake(),
      expectedClientId: CLIENT_ID,
      registered: null,
    });
    if (started.outcome !== "started") return started.outcome;
    const tokens = {
      accessToken: fake(),
      refreshToken: fake(),
      expiresAt: new Date(Date.now() + 3_600_000),
      scope: "read",
    };
    const done = await store().completeFlow({
      ...by(admin, ws),
      serverId,
      flowId,
      tokens,
      now: new Date(),
    });
    return done.outcome === "connected" ? tokens : done.outcome;
  }

  const agentOf = (id: string): WorkspaceMcpSubject => ({
    kind: "agent",
    agentId: id as AgentId,
  });
  const userOf = (id: string): WorkspaceMcpSubject => ({
    kind: "user",
    userId: id as UserId,
  });
  const read = (ws: string, serverId: string, subject: WorkspaceMcpSubject) =>
    store().credentialOf(ws, serverId, subject);

  const serverRow = async (serverId: string) => {
    const [row] = await db
      .select({
        authKind: workspaceMcpServers.authKind,
        accepted: workspaceMcpServers.acceptedAuthKinds,
      })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, serverId));
    return row;
  };
  const connectionsOf = async (serverId: string) =>
    (
      await db
        .select({
          subject: workspaceMcpConnections.subject,
          authKind: workspaceMcpConnections.authKind,
          state: workspaceMcpConnections.state,
        })
        .from(workspaceMcpConnections)
        .where(eq(workspaceMcpConnections.serverId, serverId))
    ).sort((a, b) => a.subject.localeCompare(b.subject));
  const workspaceGenerationOf = async (serverId: string) => {
    const [row] = await db
      .select({ generation: workspaceMcpConnections.generation })
      .from(workspaceMcpConnections)
      .where(
        and(
          eq(workspaceMcpConnections.serverId, serverId),
          eq(workspaceMcpConnections.subject, "workspace"),
        ),
      );
    if (row === undefined) throw new Error("no workspace connection");
    return row.generation;
  };
  const secretsOf = async (serverId: string, ref: string) =>
    (
      await db
        .select({ purpose: secretValues.purpose })
        .from(secretValues)
        .where(eq(secretValues.ownerRef, `workspace_mcp:${serverId}:${ref}`))
    )
      .map((row) => row.purpose)
      .sort();

  type Sent = { kind: string; value?: string };

  /** What a call goes with, whatever kind carries it. */
  const sent = (credential: WorkspaceMcpCredential | null): Sent | null =>
    credential === null
      ? null
      : credential.kind === "bearer"
        ? { kind: "bearer", value: credential.token }
        : credential.kind === "oauth"
          ? { kind: "oauth", value: credential.accessToken }
          : { kind: "none" };

  /**
   * The workspace's credential as a release from before the connection's
   * own kind reads it: the server's `auth_kind` and the workspace's secrets,
   * nothing else.
   */
  async function asAnOlderReleaseReads(
    ws: string,
    serverId: string,
  ): Promise<Sent | null> {
    const [row] = await db
      .select({
        authKind: workspaceMcpServers.authKind,
        state: workspaceMcpConnections.state,
      })
      .from(workspaceMcpServers)
      .innerJoin(
        workspaceMcpConnections,
        and(
          eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
          eq(workspaceMcpConnections.subject, "workspace"),
        ),
      )
      .where(eq(workspaceMcpServers.id, serverId));
    if (!row || row.state !== "active") return null;
    const purpose =
      row.authKind === "bearer" ? "mcp_bearer_token" : "mcp_access_token";
    const value = await db.transaction((tx) =>
      readSecretInTx(tx, key, slot(ws, serverId, "workspace", purpose)),
    );
    return value === null ? null : { kind: row.authKind, value };
  }

  test("on a server that takes both, the workspace's token and a person's sign-in are each read with its own kind", async () => {
    const { ws, admin } = await world();
    const token = fake();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      token,
    );
    const userId = randomUUID();
    const accessToken = fake();
    const expiresAt = new Date(Date.now() + 3_600_000);
    await connect(
      ws,
      serverId,
      userOf(userId),
      "oauth",
      { mcp_access_token: accessToken, mcp_refresh_token: fake() },
      expiresAt,
    );
    expect(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "bearer",
      token,
    });
    expect(await read(ws, serverId, userOf(userId))).toEqual({
      kind: "oauth",
      accessToken,
      expiresAt,
      hasRefreshToken: true,
    });
    expect(await serverRow(serverId)).toEqual({
      authKind: "bearer",
      accepted: ["bearer", "oauth"],
    });
  });

  test("an agent's token beside a workspace that signed in is read as a token", async () => {
    const { ws, admin } = await world();
    const serverId = await register(ws, admin, "oauth", ["bearer", "oauth"]);
    const tokens = await signIn(ws, admin, serverId);
    if (typeof tokens === "string") throw new Error(tokens);
    const agentId = randomUUID();
    const token = fake();
    await connect(ws, serverId, agentOf(agentId), "bearer", {
      mcp_bearer_token: token,
    });
    expect(sent(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE))).toEqual({
      kind: "oauth",
      value: tokens.accessToken,
    });
    expect(await read(ws, serverId, agentOf(agentId))).toEqual({
      kind: "bearer",
      token,
    });
  });

  test("a kind the server does not take is refused: a sign-in on a token server, a token on a sign-in server", async () => {
    const { ws, admin } = await world();
    // Took both once, so it holds the metadata a sign-in would need.
    const tokenOnly = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const narrowed = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId: tokenOnly,
      accepted: ["bearer"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    expect(narrowed.outcome).toBe("saved");
    expect(await signIn(ws, admin, tokenOnly)).toBe("not_oauth");
    expect(await connectionsOf(tokenOnly)).toEqual([
      { subject: "workspace", authKind: null, state: "active" },
    ]);

    const signInOnly = await register(ws, admin, "oauth", null);
    const put = await store().setBearerToken({
      ...by(admin, ws),
      serverId: signInOnly,
      token: fake(),
    });
    expect(put.outcome).toBe("not_bearer");
    expect(await secretsOf(signInOnly, "workspace")).toEqual([]);
    expect(await serverRow(signInOnly)).toEqual({
      authKind: "oauth",
      accepted: null,
    });
  });

  test("a sign-in under way when the server stops taking OAuth does not finish", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const flowId = randomUUID();
    const started = await store().beginFlow({
      ...by(admin, ws),
      serverId,
      flowId,
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + 600_000),
      verifier: fake(),
      expectedClientId: CLIENT_ID,
      registered: null,
    });
    expect(started.outcome).toBe("started");
    await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["bearer"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    const done = await store().completeFlow({
      ...by(admin, ws),
      serverId,
      flowId,
      tokens: {
        accessToken: fake(),
        refreshToken: fake(),
        expiresAt: null,
        scope: null,
      },
      now: new Date(),
    });
    expect(done.outcome).toBe("flow_gone");
    expect(await serverRow(serverId)).toEqual({
      authKind: "bearer",
      accepted: ["bearer"],
    });
    expect(await secretsOf(serverId, "workspace")).not.toContain(
      "mcp_access_token",
    );
  });

  test("a row from before the columns reads with the server's kind, a sign-in as a sign-in and a token as a token", async () => {
    const { ws } = await world();
    const insertOldForm = async (
      authKind: "oauth" | "bearer",
      purpose: SecretPurpose,
      value: string,
    ) => {
      const serverId = randomUUID();
      // Neither new column is named, as a release from before them writes.
      await client.query(
        `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, oauth)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          serverId,
          ws,
          `old-${serverId.slice(0, 8)}`,
          URL,
          authKind,
          authKind === "oauth" ? JSON.stringify(pin()) : null,
        ],
      );
      await client.query(
        `INSERT INTO workspace_mcp_connections (server_id, subject, state,
           generation, connected_at)
         VALUES ($1, 'workspace', 'active', 1, now())`,
        [serverId],
      );
      await db.transaction((tx) =>
        writeSecretInTx(
          tx,
          key,
          slot(ws, serverId, "workspace", purpose),
          value,
          null,
        ),
      );
      return serverId;
    };
    const accessToken = fake();
    const signedIn = await insertOldForm(
      "oauth",
      "mcp_access_token",
      accessToken,
    );
    const token = fake();
    const withToken = await insertOldForm("bearer", "mcp_bearer_token", token);

    expect(await connectionsOf(signedIn)).toEqual([
      { subject: "workspace", authKind: null, state: "active" },
    ]);
    expect(await read(ws, signedIn, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "oauth",
      accessToken,
      expiresAt: null,
      hasRefreshToken: false,
    });
    expect(await read(ws, withToken, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "bearer",
      token,
    });
    // Each takes its own kind alone.
    expect((await store().get(ws, signedIn))?.acceptedAuthKinds).toEqual([
      "oauth",
    ]);
    expect((await store().get(ws, withToken))?.acceptedAuthKinds).toEqual([
      "bearer",
    ]);
  });

  test("the workspace connecting with the other kind moves the server's kind and leaves nothing of the first", async () => {
    const { ws, admin } = await world();
    const first = fake();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      first,
    );

    const tokens = await signIn(ws, admin, serverId);
    if (typeof tokens === "string") throw new Error(tokens);
    expect((await serverRow(serverId))?.authKind).toBe("oauth");
    expect(await secretsOf(serverId, "workspace")).toEqual([
      "mcp_access_token",
      "mcp_refresh_token",
    ]);
    expect(sent(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE))).toEqual({
      kind: "oauth",
      value: tokens.accessToken,
    });

    const second = fake();
    const put = await store().setBearerToken({
      ...by(admin, ws),
      serverId,
      token: second,
    });
    if (put.outcome !== "saved") throw new Error(put.outcome);
    // What the replaced sign-in held, to revoke once this is stored.
    expect(put.revocation).toMatchObject({
      token: tokens.refreshToken,
      hint: "refresh_token",
    });
    expect((await serverRow(serverId))?.authKind).toBe("bearer");
    expect(await secretsOf(serverId, "workspace")).toEqual([
      "mcp_bearer_token",
    ]);
    expect(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "bearer",
      token: second,
    });
    expect(await connectionsOf(serverId)).toEqual([
      { subject: "workspace", authKind: null, state: "active" },
    ]);
  });

  test("replacing a token on a server that takes only tokens revokes nothing", async () => {
    const { ws, admin } = await world();
    const serverId = await register(ws, admin, "bearer", null, fake());
    const put = await store().setBearerToken({
      ...by(admin, ws),
      serverId,
      token: fake(),
    });
    if (put.outcome !== "saved") throw new Error(put.outcome);
    expect(put.revocation).toBeNull();
  });

  test("taking a kind out disconnects every subject's connection made with it, once acknowledged, and leaves the others", async () => {
    const { ws, admin } = await world();
    const token = fake();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      token,
    );
    const first = randomUUID();
    const second = randomUUID();
    const agentId = randomUUID();
    const refresh = fake();
    const access = fake();
    await connect(ws, serverId, userOf(first), "oauth", {
      mcp_access_token: fake(),
      mcp_refresh_token: refresh,
    });
    await connect(ws, serverId, userOf(second), "oauth", {
      mcp_access_token: access,
    });
    const agentToken = fake();
    await connect(ws, serverId, agentOf(agentId), "bearer", {
      mcp_bearer_token: agentToken,
    });
    const before = await connectionsOf(serverId);

    const asked = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["bearer"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    expect(asked).toEqual({ outcome: "would_disconnect", connections: 2 });
    // Nothing moved for the question.
    expect(await connectionsOf(serverId)).toEqual(before);
    expect(await serverRow(serverId)).toEqual({
      authKind: "bearer",
      accepted: ["bearer", "oauth"],
    });
    expect(await read(ws, serverId, userOf(second))).toMatchObject({
      kind: "oauth",
      accessToken: access,
    });

    const saved = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["bearer"],
      oauth: null,
      acknowledgeDisconnects: true,
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.disconnected).toBe(2);
    expect(
      saved.revocations.map(({ token, hint }) => ({ token, hint })),
    ).toEqual(
      expect.arrayContaining([
        { token: refresh, hint: "refresh_token" },
        { token: access, hint: "access_token" },
      ]),
    );
    expect(saved.revocations).toHaveLength(2);
    expect(await connectionsOf(serverId)).toEqual([
      { subject: `agent:${agentId}`, authKind: "bearer", state: "active" },
      { subject: "workspace", authKind: null, state: "active" },
    ]);
    for (const userId of [first, second]) {
      expect(await secretsOf(serverId, `user:${userId}`)).toEqual([]);
      expect(await read(ws, serverId, userOf(userId))).toBeNull();
    }
    expect(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "bearer",
      token,
    });
    expect(await read(ws, serverId, agentOf(agentId))).toEqual({
      kind: "bearer",
      token: agentToken,
    });

    const [receipt] = await db
      .select({ id: receipts.id, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "set_workspace_mcp_accepted_auth_kinds"),
        ),
      );
    expect(receipt?.id ?? null).toBe(saved.receiptId);
    expect(receipt?.result).toMatchObject({
      server_id: serverId,
      before: ["bearer", "oauth"],
      after: ["bearer"],
      auth_kind: "bearer",
      disconnected: 2,
    });
    expect(JSON.stringify(receipt?.result)).not.toContain(refresh);
  });

  test("taking out the workspace's own kind leaves it disconnected on the kind that stays, and a person's sign-in as it was", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const userId = randomUUID();
    const access = fake();
    await connect(ws, serverId, userOf(userId), "oauth", {
      mcp_access_token: access,
    });
    const generation = await workspaceGenerationOf(serverId);
    const saved = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["oauth"],
      oauth: null,
      acknowledgeDisconnects: true,
    });
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.disconnected).toBe(1);
    expect(await serverRow(serverId)).toEqual({
      authKind: "oauth",
      accepted: ["oauth"],
    });
    expect(await connectionsOf(serverId)).toEqual([
      { subject: `user:${userId}`, authKind: "oauth", state: "active" },
      { subject: "workspace", authKind: null, state: "none" },
    ]);
    // A tool list fetched under the cut connection is stale on its
    // generation, not only on its state.
    expect(await workspaceGenerationOf(serverId)).toBe(generation + 1);
    expect(await secretsOf(serverId, "workspace")).toEqual([]);
    expect(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE)).toBeNull();
    expect(await read(ws, serverId, userOf(userId))).toMatchObject({
      kind: "oauth",
      accessToken: access,
    });
  });

  test("the kinds a server already takes save with no receipt, and a server starts taking OAuth only with its metadata", async () => {
    const { ws, admin } = await world();
    const serverId = await register(ws, admin, "bearer", null, fake());
    const same = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["bearer"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    expect(same).toMatchObject({
      outcome: "saved",
      receiptId: null,
      disconnected: 0,
    });
    const unknown = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["bearer", "oauth"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    expect(unknown.outcome).toBe("oauth_unknown");
    expect(await serverRow(serverId)).toEqual({
      authKind: "bearer",
      accepted: null,
    });
    const widened = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["oauth", "bearer"],
      oauth: pin(),
      acknowledgeDisconnects: false,
    });
    if (widened.outcome !== "saved") throw new Error(widened.outcome);
    expect(widened.receiptId).not.toBeNull();
    expect(widened.record.acceptedAuthKinds).toEqual(["bearer", "oauth"]);
    expect(widened.record.oauth?.issuer).toBe(pin().issuer);
    expect(widened.record.authKind).toBe("bearer");
  });

  test("a server that takes no credential takes no kinds", async () => {
    const { ws, admin } = await world();
    const created = await store().create({
      ...by(admin, ws),
      id: randomUUID(),
      name: `open-${randomUUID().slice(0, 8)}`,
      url: URL,
      authKind: "none",
      network: "public",
      oauth: null,
      bearerToken: null,
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    expect(created.record.acceptedAuthKinds).toEqual([]);
    const set = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId: created.record.id,
      accepted: ["bearer"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    expect(set.outcome).toBe("unsupported_kind");
  });

  test("a new OAuth client leaves a workspace that signs in with a token connected", async () => {
    const { ws, admin } = await world();
    const token = fake();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      token,
    );
    const set = await store().setOAuthClient({
      ...by(admin, ws),
      serverId,
      client: {
        registration: "manual",
        clientId: `client-${randomUUID().slice(0, 8)}`,
        authMethod: "none",
      },
      clientSecret: null,
    });
    expect(set.outcome).toBe("saved");
    expect(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "bearer",
      token,
    });
  });

  test("an admin demoted after the service's check changes no kinds and cuts no connection", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const userId = randomUUID();
    await connect(ws, serverId, userOf(userId), "oauth", {
      mcp_access_token: fake(),
    });
    const before = await connectionsOf(serverId);
    const generation = await workspaceGenerationOf(serverId);
    // The workspace keeps a live admin, as a demotion requires.
    await person(db, ws, "admin");
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(
        and(
          eq(memberships.workspaceId, ws),
          eq(memberships.userId, idOf(admin)),
        ),
      );
    const saved = await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["oauth"],
      oauth: null,
      acknowledgeDisconnects: true,
    });
    expect(saved).toEqual({ outcome: "actor_inactive" });
    expect(await serverRow(serverId)).toEqual({
      authKind: "bearer",
      accepted: ["bearer", "oauth"],
    });
    expect(await connectionsOf(serverId)).toEqual(before);
    expect(await workspaceGenerationOf(serverId)).toBe(generation);
    expect(await secretsOf(serverId, "workspace")).toEqual([
      "mcp_bearer_token",
    ]);
    const changed = await db
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "set_workspace_mcp_accepted_auth_kinds"),
        ),
      );
    expect(changed).toEqual([]);
  });

  test("a connection that signs in with a token is never refreshed, even on a server that takes OAuth", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const agentId = randomUUID();
    await connect(ws, serverId, agentOf(agentId), "bearer", {
      mcp_bearer_token: fake(),
    });
    let asked = 0;
    const decide = async () => {
      asked += 1;
      return { kind: "keep" as const };
    };
    for (const subject of [WORKSPACE_MCP_WORKSPACE, agentOf(agentId)]) {
      expect(await store().refresh(ws, serverId, subject, decide)).toBeNull();
    }
    expect(asked).toBe(0);
  });

  test("a connection whose kind the server no longer takes sends nothing", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const userId = randomUUID();
    await connect(ws, serverId, userOf(userId), "oauth", {
      mcp_access_token: fake(),
    });
    // Not through the store, which would have disconnected it.
    await db
      .update(workspaceMcpServers)
      .set({ acceptedAuthKinds: ["bearer"] })
      .where(eq(workspaceMcpServers.id, serverId));
    expect(await read(ws, serverId, userOf(userId))).toBeNull();
  });

  test("after every write, a release that reads only the server's kind reads the workspace's credential the same", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    await connect(ws, serverId, userOf(randomUUID()), "oauth", {
      mcp_access_token: fake(),
    });
    const same = async () => {
      const now = sent(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE));
      expect(await asAnOlderReleaseReads(ws, serverId)).toEqual(now);
      return now?.kind ?? null;
    };
    const kinds = [await same()];
    await signIn(ws, admin, serverId);
    kinds.push(await same());
    await store().setBearerToken({
      ...by(admin, ws),
      serverId,
      token: fake(),
    });
    kinds.push(await same());
    await store().setOAuthClient({
      ...by(admin, ws),
      serverId,
      client: {
        registration: "manual",
        clientId: CLIENT_ID,
        authMethod: "none",
      },
      clientSecret: null,
    });
    kinds.push(await same());
    await store().setAcceptedAuthKinds({
      ...by(admin, ws),
      serverId,
      accepted: ["oauth"],
      oauth: null,
      acknowledgeDisconnects: true,
    });
    kinds.push(await same());
    await signIn(ws, admin, serverId);
    kinds.push(await same());
    await store().disconnect({ ...by(admin, ws), serverId });
    kinds.push(await same());
    // Each step read something, or nothing, on purpose.
    expect(kinds).toEqual([
      "bearer",
      "oauth",
      "bearer",
      "bearer",
      null,
      "oauth",
      null,
    ]);
  });

  test("the CHECKs keep the workspace's row without a kind, every other row with one, and the server's kinds whole", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const subject = `user:${randomUUID()}`;
    const connection = (values: {
      subject: string;
      authKind?: "oauth" | "bearer";
    }) =>
      refusedBy(
        db
          .insert(workspaceMcpConnections)
          .values({ serverId, ...values })
          .execute(),
      );
    expect(await connection({ subject })).toBe(
      "workspace_mcp_connections_auth_kind_check",
    );
    expect(await connection({ subject, authKind: "oauth" })).toBe("accepted");
    const other = await register(ws, admin, "bearer", null, fake());
    expect(
      await refusedBy(
        db
          .update(workspaceMcpConnections)
          .set({ authKind: "bearer" })
          .where(
            and(
              eq(workspaceMcpConnections.serverId, other),
              eq(workspaceMcpConnections.subject, "workspace"),
            ),
          )
          .execute(),
      ),
    ).toBe("workspace_mcp_connections_auth_kind_check");
    expect(
      await refusedBy(
        client.query(
          "UPDATE workspace_mcp_connections SET auth_kind = 'basic' WHERE server_id = $1 AND subject = $2",
          [serverId, subject],
        ),
      ),
    ).toContain("workspace_mcp_connections_auth_kind_check");

    const server = (accepted: string[], where = other) =>
      refusedBy(
        client.query(
          "UPDATE workspace_mcp_servers SET accepted_auth_kinds = $1 WHERE id = $2",
          [accepted, where],
        ),
      );
    // Not the workspace's own kind; none at all; one that is no kind.
    for (const accepted of [["oauth"], [], ["bearer", "basic"]]) {
      expect([accepted, await server(accepted)]).toEqual([
        accepted,
        expect.stringContaining(
          "workspace_mcp_servers_accepted_auth_kinds_check",
        ),
      ]);
    }
    // Takes OAuth, and holds no metadata for it.
    expect(await server(["bearer", "oauth"])).toContain(
      "workspace_mcp_servers_oauth_check",
    );
    expect(await server(["bearer", "oauth"], serverId)).toBe("accepted");
  });

  test("a server with no stored layers takes all three, a token-only one too; a stored list is never empty or unknown", async () => {
    const { ws, admin } = await world();
    const serverId = await register(ws, admin, "bearer", null, fake());
    expect((await store().get(ws, serverId))?.connectionLayers).toEqual([
      "workspace",
      "agent",
      "user",
    ]);
    for (const layers of [[], ["workspace", "team"]]) {
      expect(
        await refusedBy(
          client.query(
            "UPDATE workspace_mcp_servers SET connection_layers = $1 WHERE id = $2",
            [layers, serverId],
          ),
        ),
      ).toContain("workspace_mcp_servers_connection_layers_check");
    }
  });

  test("turning a layer off disconnects its connections, secrets and all, once acknowledged, and leaves the others", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const userId = randomUUID();
    const agentId = randomUUID();
    const personal = fake();
    await connect(ws, serverId, userOf(userId), "bearer", {
      mcp_bearer_token: personal,
    });
    await connect(ws, serverId, agentOf(agentId), "bearer", {
      mcp_bearer_token: fake(),
    });
    const before = await connectionsOf(serverId);
    const save = (
      layers: ("workspace" | "agent" | "user")[],
      acknowledgeDisconnects: boolean,
    ) =>
      store().setAcceptedAuthKinds({
        ...by(admin, ws),
        serverId,
        layers,
        oauth: null,
        acknowledgeDisconnects,
      });

    expect(await save(["agent", "workspace"], false)).toEqual({
      outcome: "would_disconnect",
      connections: 1,
    });
    expect(await connectionsOf(serverId)).toEqual(before);
    const saved = await save(["agent", "workspace"], true);
    if (saved.outcome !== "saved") throw new Error(saved.outcome);
    expect(saved.disconnected).toBe(1);
    expect(saved.record.connectionLayers).toEqual(["workspace", "agent"]);
    expect(await secretsOf(serverId, `user:${userId}`)).toEqual([]);
    expect(await connectionsOf(serverId)).toEqual([
      { subject: `agent:${agentId}`, authKind: "bearer", state: "active" },
      { subject: "workspace", authKind: null, state: "active" },
    ]);
    const [receipt] = await db
      .select({ id: receipts.id, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "set_workspace_mcp_connection_layers"),
        ),
      );
    expect(receipt?.id ?? null).toBe(saved.receiptId);
    expect(receipt?.result).toMatchObject({
      before: ["workspace", "agent", "user"],
      after: ["workspace", "agent"],
      disconnected: 1,
    });
    expect(JSON.stringify(receipt?.result)).not.toContain(personal);

    // The workspace's row stays, with nothing to send.
    const off = await save(["agent"], true);
    if (off.outcome !== "saved") throw new Error(off.outcome);
    expect(off.record.connection.state).toBe("none");
    expect(await secretsOf(serverId, "workspace")).toEqual([]);
    expect(await read(ws, serverId, agentOf(agentId))).not.toBeNull();
  });

  test("with the workspace layer off no workspace token is kept or put in, and no workspace sign-in begins", async () => {
    const { ws, admin } = await world();
    const create = async (authKind: "bearer" | "oauth") => {
      const created = await store().create({
        ...by(admin, ws),
        id: randomUUID(),
        name: `tracker-${randomUUID().slice(0, 8)}`,
        url: URL,
        authKind,
        connectionLayers: ["agent", "user"],
        network: "public",
        oauth: authKind === "oauth" ? pin() : null,
        bearerToken: authKind === "bearer" ? fake() : null,
      });
      if (created.outcome !== "created") throw new Error(created.outcome);
      return created.record;
    };
    const tokenServer = await create("bearer");
    expect(tokenServer.connection.state).toBe("none");
    expect(await secretsOf(tokenServer.id, "workspace")).toEqual([]);
    expect(
      await store().setBearerToken({
        ...by(admin, ws),
        serverId: tokenServer.id,
        token: fake(),
      }),
    ).toEqual({ outcome: "layer_off" });
    expect(await secretsOf(tokenServer.id, "workspace")).toEqual([]);
    const oauthServer = await create("oauth");
    expect(await signIn(ws, admin, oauthServer.id)).toBe("layer_off");
  });

  test("a person's connection may name a token as well as a sign-in, put in or changed to", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const insert = (subject: string, authKind: "oauth" | "bearer") =>
      refusedBy(
        db
          .insert(workspaceMcpConnections)
          .values({ serverId, subject, authKind })
          .execute(),
      );
    const person = `user:${randomUUID()}`;
    const other = `user:${randomUUID()}`;
    expect(await insert(person, "oauth")).toBe("accepted");
    expect(await insert(other, "bearer")).toBe("accepted");
    expect(
      await refusedBy(
        db
          .update(workspaceMcpConnections)
          .set({ authKind: "bearer" })
          .where(
            and(
              eq(workspaceMcpConnections.serverId, serverId),
              eq(workspaceMcpConnections.subject, person),
            ),
          )
          .execute(),
      ),
    ).toBe("accepted");
    expect(
      (await connectionsOf(serverId)).filter((row) =>
        row.subject.startsWith("user:"),
      ),
    ).toEqual(
      [person, other]
        .sort((a, b) => a.localeCompare(b))
        .map((subject) => ({ subject, authKind: "bearer", state: "none" })),
    );
  });

  test("a person's token is theirs: the manager's writes leave it as it was, and taking tokens out deletes it without sending or recording it", async () => {
    const { ws, admin } = await world();
    const serverId = await register(
      ws,
      admin,
      "bearer",
      ["bearer", "oauth"],
      fake(),
    );
    const userId = randomUUID();
    const personal = fake();
    await connect(ws, serverId, userOf(userId), "bearer", {
      mcp_bearer_token: personal,
    });
    const mine = { kind: "bearer" as const, token: personal };

    const replaced = fake();
    const saved = await store().setBearerToken({
      ...by(admin, ws),
      serverId,
      token: replaced,
    });
    expect(saved.outcome).toBe("saved");
    expect(await read(ws, serverId, WORKSPACE_MCP_WORKSPACE)).toEqual({
      kind: "bearer",
      token: replaced,
    });
    expect(await read(ws, serverId, userOf(userId))).toEqual(mine);
    const cut = await store().disconnect({ ...by(admin, ws), serverId });
    expect(cut.outcome).toBe("disconnected");
    expect(await read(ws, serverId, userOf(userId))).toEqual(mine);

    const takeOut = (acknowledgeDisconnects: boolean) =>
      store().setAcceptedAuthKinds({
        ...by(admin, ws),
        serverId,
        accepted: ["oauth"],
        oauth: null,
        acknowledgeDisconnects,
      });
    expect(await takeOut(false)).toEqual({
      outcome: "would_disconnect",
      connections: 1,
    });
    expect(await read(ws, serverId, userOf(userId))).toEqual(mine);
    const done = await takeOut(true);
    if (done.outcome !== "saved") throw new Error(done.outcome);
    expect(done.disconnected).toBe(1);
    expect(done.revocations).toEqual([]);
    expect(await secretsOf(serverId, `user:${userId}`)).toEqual([]);
    expect(await read(ws, serverId, userOf(userId))).toBeNull();
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "set_workspace_mcp_accepted_auth_kinds"),
        ),
      );
    expect(JSON.stringify(receipt?.result)).not.toContain(personal);
  });
});
