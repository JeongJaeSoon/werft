import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, UserId } from "@werft-ai/contracts";
import {
  type Caller,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  SecretKey,
  SessionServiceError,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpSubject,
} from "@werft-ai/platform";
import {
  FAKE_ISSUER,
  FAKE_MCP_URL,
  fakeRemote,
} from "@werft-ai/platform/testing/workspace-mcp";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import { createPostgresMemberStore } from "../../index.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentAdmins,
  memberships,
  receipts,
  secretValues,
  workspaceMcpConnections,
  workspaces,
} from "../../schema.ts";
import { createPostgresMcpTokenRevocationStore } from "../../secrets/token-revocations.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import { allowFor } from "../../testing/member-manage-allow.ts";
import {
  acting,
  idOf,
  joinTeam,
  newTeam,
  person,
} from "../../testing/people.ts";
import { createPostgresAgentWorkspaceMcpStore } from "./agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

const PIN: WorkspaceMcpOAuthPin = {
  issuer: "https://auth.example.com",
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  revocationEndpoint: "https://auth.example.com/revoke",
  registrationEndpoint: "https://auth.example.com/register",
  resource: "https://mcp.example.com/v1/mcp",
  scope: "read:issues",
  issParameterSupported: true,
  tokenEndpointAuthMethods: ["none"],
  client: { registration: "dcr", clientId: "client-1", authMethod: "none" },
};
const HOUR = 60 * 60 * 1000;

const fresh = () => randomBytes(18).toString("base64url");

describe("writing a person's workspace MCP connection", () => {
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
  const as = (caller: Caller) => ({
    principal: caller,
    actorUserId: idOf(caller),
  });
  const userOf = (caller: Caller): WorkspaceMcpSubject => ({
    kind: "user",
    userId: idOf(caller) as UserId,
  });

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "owner");
    const member = await person(db, ws, "member");
    return { ws, admin, member };
  }

  async function bearerServer(ws: string, admin: Caller, value: string) {
    const created = await store().create({
      ...as(admin),
      workspaceId: ws,
      id: randomUUID(),
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: "https://mcp.example.com/v1/mcp",
      authKind: "bearer",
      network: "public",
      oauth: null,
      bearerToken: value,
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    return created.record.id;
  }

  async function oauthServer(ws: string, admin: Caller) {
    const created = await store().create({
      ...as(admin),
      workspaceId: ws,
      id: randomUUID(),
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: "https://mcp.example.com/v1/mcp",
      authKind: "oauth",
      network: "public",
      oauth: PIN,
      bearerToken: null,
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    return created.record.id;
  }

  async function signIn(
    ws: string,
    serverId: string,
    caller: Caller,
    subject: WorkspaceMcpSubject,
    access: string,
    refresh: string,
    beforeFinish: () => Promise<unknown> = async () => {},
  ) {
    const flowId = randomUUID();
    const begun = await store().beginFlow({
      ...as(caller),
      subject,
      workspaceId: ws,
      serverId,
      flowId,
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + HOUR),
      verifier: fresh(),
      expectedClientId: "client-1",
      registered: null,
    });
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    await beforeFinish();
    return store().completeFlow({
      ...as(caller),
      subject,
      workspaceId: ws,
      serverId,
      flowId,
      tokens: {
        accessToken: access,
        refreshToken: refresh,
        expiresAt: new Date(Date.now() + HOUR),
        scope: "read:issues",
      },
      now: new Date(),
    });
  }

  const secretOwnersOf = async (serverId: string) =>
    (
      await db
        .select({ ownerRef: secretValues.ownerRef })
        .from(secretValues)
        .where(like(secretValues.ownerRef, `workspace_mcp:${serverId}:%`))
    )
      .map((row) => row.ownerRef)
      .sort();

  test("a person's static credential sits beside the workspace's, which stays as it was", async () => {
    const { ws, admin, member } = await world();
    const shared = fresh();
    const serverId = await bearerServer(ws, admin, shared);
    const own = fresh();

    const saved = await store().setBearerToken({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      token: own,
    });

    expect(saved.outcome).toBe("saved");
    if (saved.outcome !== "saved") return;
    expect(saved.record.connection.state).toBe("active");
    expect(saved.record.connection.connectedBy?.userId).toBe(idOf(member));
    expect(saved.record.bearerLast4).toBe(own.slice(-4));
    expect(await store().credentialOf(ws, serverId, userOf(member))).toEqual({
      kind: "bearer",
      token: own,
    });
    expect(
      await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
    ).toEqual({ kind: "bearer", token: shared });
    const workspaceView = await store().get(ws, serverId);
    expect(workspaceView?.connection.connectedBy?.userId).toBe(idOf(admin));
    expect(workspaceView?.bearerLast4).toBe(shared.slice(-4));
  });

  test("nobody else writes a person's connection, a workspace owner neither", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bearerServer(ws, admin, fresh());
    const other = await person(db, ws, "member");

    for (const caller of [admin, other]) {
      const refused = await store().setBearerToken({
        ...as(caller),
        subject: userOf(member),
        workspaceId: ws,
        serverId,
        token: fresh(),
      });
      expect(refused.outcome).toBe("actor_inactive");
    }
    const begun = await store().beginFlow({
      ...as(admin),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      flowId: randomUUID(),
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + HOUR),
      verifier: fresh(),
      expectedClientId: null,
      registered: null,
    });
    expect(begun.outcome).toBe("actor_inactive");
    const cut = await store().disconnect({
      ...as(admin),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
    });
    expect(cut.outcome).toBe("actor_inactive");
    expect(
      await db
        .select({ subject: workspaceMcpConnections.subject })
        .from(workspaceMcpConnections)
        .where(eq(workspaceMcpConnections.serverId, serverId)),
    ).toEqual([{ subject: "workspace" }]);
  });

  test("a person who is no longer a member writes nothing of their own", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bearerServer(ws, admin, fresh());
    await db
      .delete(memberships)
      .where(
        and(
          eq(memberships.workspaceId, ws),
          eq(memberships.userId, idOf(member)),
        ),
      );

    const refused = await store().setBearerToken({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      token: fresh(),
    });

    expect(refused.outcome).toBe("actor_inactive");
    expect(await store().credentialOf(ws, serverId, userOf(member))).toBe(null);
  });

  test("no connection is written for an agent the workspace does not have", async () => {
    const { ws, admin } = await world();
    const serverId = await bearerServer(ws, admin, fresh());

    const refused = await store().setBearerToken({
      ...as(admin),
      subject: { kind: "agent", agentId: randomUUID() as AgentId },
      workspaceId: ws,
      serverId,
      token: fresh(),
    });

    expect(refused.outcome).toBe("actor_inactive");
  });

  test("a person's sign-in is read and finished on their own connection only", async () => {
    const { ws, admin, member } = await world();
    const serverId = await oauthServer(ws, admin);
    const flowId = randomUUID();
    const begun = await store().beginFlow({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      flowId,
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + HOUR),
      verifier: fresh(),
      expectedClientId: "client-1",
      registered: null,
    });
    expect(begun.outcome).toBe("started");

    expect(await store().readFlow(ws, serverId)).toBe(null);
    expect((await store().readFlow(ws, serverId, userOf(member)))?.flowId).toBe(
      flowId,
    );
    const onWorkspace = await store().completeFlow({
      ...as(admin),
      workspaceId: ws,
      serverId,
      flowId,
      tokens: {
        accessToken: fresh(),
        refreshToken: null,
        expiresAt: null,
        scope: null,
      },
      now: new Date(),
    });
    expect(onWorkspace.outcome).toBe("flow_gone");

    const access = fresh();
    const connected = await store().completeFlow({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      flowId,
      tokens: {
        accessToken: access,
        refreshToken: fresh(),
        expiresAt: new Date(Date.now() + HOUR),
        scope: "read:issues",
      },
      now: new Date(),
    });

    expect(connected.outcome).toBe("connected");
    expect(
      await store().credentialOf(ws, serverId, userOf(member)),
    ).toMatchObject({ kind: "oauth", accessToken: access });
    expect(
      await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
    ).toBe(null);
    expect((await store().get(ws, serverId))?.connection.state).toBe("none");
    expect((await store().list(ws, userOf(member)))[0]?.connection.state).toBe(
      "active",
    );
  });

  test("a person's disconnect takes out their tokens alone and says whose it was", async () => {
    const { ws, admin, member } = await world();
    const serverId = await oauthServer(ws, admin);
    const ownRefresh = fresh();
    await signIn(
      ws,
      serverId,
      admin,
      WORKSPACE_MCP_WORKSPACE,
      fresh(),
      fresh(),
    );
    await signIn(ws, serverId, member, userOf(member), fresh(), ownRefresh);

    const cut = await store().disconnect({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
    });

    expect(cut.outcome).toBe("disconnected");
    if (cut.outcome !== "disconnected") return;
    expect(cut.record.connection.state).toBe("none");
    const booked = await createPostgresMcpTokenRevocationStore(db, key).claim(
      cut.revocationId ?? "",
    );
    expect(booked?.revocation.token).toBe(ownRefresh);
    expect(await secretOwnersOf(serverId)).toEqual([
      `workspace_mcp:${serverId}:workspace`,
      `workspace_mcp:${serverId}:workspace`,
    ]);
    expect((await store().get(ws, serverId))?.connection.state).toBe("active");
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "disconnect_workspace_mcp_server"),
        ),
      );
    expect(receipt?.result).toMatchObject({
      server_id: serverId,
      subject: `user:${idOf(member)}`,
    });
  });

  /** A server that takes both kinds; the workspace itself has no connection. */
  async function bothServer(ws: string, admin: Caller) {
    const serverId = await oauthServer(ws, admin);
    const set = await store().setAcceptedAuthKinds({
      ...as(admin),
      workspaceId: ws,
      serverId,
      accepted: ["bearer", "oauth"],
      oauth: null,
      acknowledgeDisconnects: false,
    });
    if (set.outcome !== "saved") throw new Error(set.outcome);
    return serverId;
  }
  const setLayers = (
    ws: string,
    admin: Caller,
    serverId: string,
    layers: ("workspace" | "agent" | "user")[],
  ) =>
    store().setAcceptedAuthKinds({
      ...as(admin),
      workspaceId: ws,
      serverId,
      layers,
      oauth: null,
      acknowledgeDisconnects: true,
    });
  const kindsOf = (serverId: string) =>
    db
      .select({
        subject: workspaceMcpConnections.subject,
        authKind: workspaceMcpConnections.authKind,
      })
      .from(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, serverId))
      .orderBy(workspaceMcpConnections.subject);

  test("a person's row names its own kind, whichever they use, and the server's stays", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bothServer(ws, admin);
    const subject = userOf(member);
    const ref = `user:${idOf(member)}`;
    const put = () =>
      store().setBearerToken({
        ...as(member),
        subject,
        workspaceId: ws,
        serverId,
        token: fresh(),
      });

    expect((await put()).outcome).toBe("saved");
    expect(await kindsOf(serverId)).toEqual([
      { subject: ref, authKind: "bearer" },
      { subject: "workspace", authKind: null },
    ]);
    const kept = fresh();
    const signedIn = await signIn(ws, serverId, member, subject, fresh(), kept);
    expect(signedIn.outcome).toBe("connected");
    expect(await kindsOf(serverId)).toEqual([
      { subject: ref, authKind: "oauth" },
      { subject: "workspace", authKind: null },
    ]);
    expect((await store().get(ws, serverId, subject))?.bearerLast4).toBe(null);
    const back = await put();
    if (back.outcome !== "saved") throw new Error(back.outcome);
    // The sign-in the token replaced is handed back to revoke.
    expect(back.revocation?.token).toBe(kept);
    expect(await kindsOf(serverId)).toEqual([
      { subject: ref, authKind: "bearer" },
      { subject: "workspace", authKind: null },
    ]);
    expect((await store().get(ws, serverId))?.authKind).toBe("oauth");
  });

  test("a server that does not take people's connections refuses theirs and holds none", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bothServer(ws, admin);
    const subject = userOf(member);
    const flowId = randomUUID();
    const begin = () =>
      store().beginFlow({
        ...as(member),
        subject,
        workspaceId: ws,
        serverId,
        flowId,
        stateSha256: randomBytes(32),
        expiresAt: new Date(Date.now() + HOUR),
        verifier: fresh(),
        expectedClientId: "client-1",
        registered: null,
      });
    expect((await begin()).outcome).toBe("started");
    expect(
      (await setLayers(ws, admin, serverId, ["workspace", "agent"])).outcome,
    ).toBe("saved");

    const finished = await store().completeFlow({
      ...as(member),
      subject,
      workspaceId: ws,
      serverId,
      flowId,
      tokens: {
        accessToken: fresh(),
        refreshToken: null,
        expiresAt: null,
        scope: null,
      },
      now: new Date(),
    });
    expect(finished.outcome).toBe("flow_gone");
    expect((await begin()).outcome).toBe("layer_off");
    const put = await store().setBearerToken({
      ...as(member),
      subject,
      workspaceId: ws,
      serverId,
      token: fresh(),
    });
    expect(put.outcome).toBe("layer_off");
    expect(await secretOwnersOf(serverId)).toEqual([]);
    expect(await kindsOf(serverId)).toEqual([
      { subject: "workspace", authKind: null },
    ]);
  });

  test("a person's own layer is theirs: the workspace's off leaves it open", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bothServer(ws, admin);
    await setLayers(ws, admin, serverId, ["user"]);

    const put = await store().setBearerToken({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      token: fresh(),
    });

    expect(put.outcome).toBe("saved");
  });

  test("disconnecting where nothing was connected writes no row and no receipt", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bothServer(ws, admin);

    const cut = await store().disconnect({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
    });

    expect(cut).toMatchObject({ outcome: "disconnected", revocationId: null });
    expect(await kindsOf(serverId)).toEqual([
      { subject: "workspace", authKind: null },
    ]);
    expect(
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, ws),
            eq(receipts.operation, "disconnect_workspace_mcp_server"),
          ),
        ),
    ).toEqual([]);
  });

  test("a new client leaves a connection made with a token as it is", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bothServer(ws, admin);
    const other = await person(db, ws, "member");
    const own = fresh();
    await store().setBearerToken({
      ...as(member),
      subject: userOf(member),
      workspaceId: ws,
      serverId,
      token: own,
    });
    await signIn(ws, serverId, other, userOf(other), fresh(), fresh());

    const saved = await store().setOAuthClient({
      ...as(admin),
      workspaceId: ws,
      serverId,
      client: {
        registration: "manual",
        clientId: "client-2",
        authMethod: "none",
      },
      clientSecret: null,
    });

    expect(saved.outcome).toBe("saved");
    expect(await store().credentialOf(ws, serverId, userOf(member))).toEqual({
      kind: "bearer",
      token: own,
    });
    expect(await store().credentialOf(ws, serverId, userOf(other))).toBe(null);
    expect(await secretOwnersOf(serverId)).toEqual([
      `workspace_mcp:${serverId}:user:${idOf(member)}`,
    ]);
  });

  test("a new client takes every subject's tokens with the old one", async () => {
    const { ws, admin, member } = await world();
    const serverId = await oauthServer(ws, admin);
    await signIn(
      ws,
      serverId,
      admin,
      WORKSPACE_MCP_WORKSPACE,
      fresh(),
      fresh(),
    );
    await signIn(ws, serverId, member, userOf(member), fresh(), fresh());

    const saved = await store().setOAuthClient({
      ...as(admin),
      workspaceId: ws,
      serverId,
      client: {
        registration: "manual",
        clientId: "client-2",
        authMethod: "none",
      },
      clientSecret: null,
    });

    expect(saved.outcome).toBe("saved");
    expect(await secretOwnersOf(serverId)).toEqual([]);
    expect((await store().list(ws, userOf(member)))[0]?.connection.state).toBe(
      "none",
    );
  });

  // An agent with `agentAdmin` as its owner, managed by `team`.
  async function agentIn(ws: string, agentAdmin: Caller, team?: string) {
    return (await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId: team ?? (await fixtureTeam(db, ws)),
        slug: `agent-${randomUUID().slice(0, 8)}`,
        name: "agent",
      },
      { userId: idOf(agentAdmin) },
    )) as AgentId;
  }
  const agentOf = (agentId: AgentId): WorkspaceMcpSubject => ({
    kind: "agent",
    agentId,
  });
  const subjectsOf = async (serverId: string) =>
    (
      await db
        .select({ subject: workspaceMcpConnections.subject })
        .from(workspaceMcpConnections)
        .where(eq(workspaceMcpConnections.serverId, serverId))
    )
      .map((row) => row.subject)
      .sort();

  test("the agent's manager and a workspace owner write the agent's connection, which sits beside the workspace's", async () => {
    const { ws, admin, member } = await world();
    const workspaceValue = fresh();
    const serverId = await bearerServer(ws, admin, workspaceValue);
    const agentId = await agentIn(ws, member);

    for (const caller of [member, admin]) {
      const own = fresh();
      const saved = await store().setBearerToken({
        ...as(caller),
        subject: agentOf(agentId),
        workspaceId: ws,
        serverId,
        token: own,
      });
      expect(saved.outcome).toBe("saved");
      if (saved.outcome !== "saved") return;
      expect(saved.record.connection.connectedBy?.userId).toBe(idOf(caller));
      expect(
        await store().credentialOf(ws, serverId, agentOf(agentId)),
      ).toEqual({ kind: "bearer", token: own });
    }
    expect(
      await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
    ).toEqual({ kind: "bearer", token: workspaceValue });
    expect(
      (await store().get(ws, serverId))?.connection.connectedBy?.userId,
    ).toBe(idOf(admin));
    const written = await db
      .select({ targetRef: receipts.targetRef, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "set_workspace_mcp_credential"),
        ),
      );
    const onAgent = written.filter(
      (row) =>
        (row.result as { subject?: string }).subject === `agent:${agentId}`,
    );
    expect(onAgent).toHaveLength(2);
    for (const row of onAgent) {
      expect(row.targetRef).toMatchObject({
        resource: { kind: "agent", id: agentId },
      });
    }
  });

  test("another team's member, another agent's manager and a plain member do not write the agent's connection", async () => {
    const { ws, admin, member } = await world();
    const serverId = await oauthServer(ws, admin);
    const teamMember = await person(db, ws, "member");
    const team = await newTeam(db, admin);
    await joinTeam(db, admin, team, teamMember);
    const otherAdmin = await person(db, ws, "member");
    await agentIn(ws, otherAdmin, team);
    const agentId = await agentIn(ws, member);
    const plain = await person(db, ws, "member");

    for (const caller of [teamMember, otherAdmin, plain]) {
      const refused = await store().setBearerToken({
        ...as(caller),
        subject: agentOf(agentId),
        workspaceId: ws,
        serverId,
        token: fresh(),
      });
      expect(refused.outcome).toBe("actor_inactive");
      const begun = await store().beginFlow({
        ...as(caller),
        subject: agentOf(agentId),
        workspaceId: ws,
        serverId,
        flowId: randomUUID(),
        stateSha256: randomBytes(32),
        expiresAt: new Date(Date.now() + HOUR),
        verifier: fresh(),
        expectedClientId: "client-1",
        registered: null,
      });
      expect(begun.outcome).toBe("actor_inactive");
      const cut = await store().disconnect({
        ...as(caller),
        subject: agentOf(agentId),
        workspaceId: ws,
        serverId,
      });
      expect(cut.outcome).toBe("actor_inactive");
    }
    expect(await subjectsOf(serverId)).toEqual(["workspace"]);
  });

  test("an agent's sign-in is finished on the agent's connection by the one who started it", async () => {
    const { ws, admin, member } = await world();
    const serverId = await oauthServer(ws, admin);
    const agentId = await agentIn(ws, member);
    const flowId = randomUUID();
    const begun = await store().beginFlow({
      ...as(member),
      subject: agentOf(agentId),
      workspaceId: ws,
      serverId,
      flowId,
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + HOUR),
      verifier: fresh(),
      expectedClientId: "client-1",
      registered: null,
    });
    expect(begun.outcome).toBe("started");
    expect(await store().readFlow(ws, serverId)).toBe(null);
    expect(
      (await store().readFlow(ws, serverId, agentOf(agentId)))?.flowId,
    ).toBe(flowId);

    const connected = await signIn(
      ws,
      serverId,
      member,
      agentOf(agentId),
      fresh(),
      fresh(),
    );

    expect(connected.outcome).toBe("connected");
    expect(
      (await store().credentialOf(ws, serverId, agentOf(agentId)))?.kind,
    ).toBe("oauth");
    expect(
      await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
    ).toBe(null);
    expect(
      (await store().list(ws, agentOf(agentId)))[0]?.connection.state,
    ).toBe("active");
    expect((await store().get(ws, serverId))?.connection.state).toBe("none");
  });

  test("a sign-in started while allowed is not finished once the person no longer manages the agent, or is no member", async () => {
    const { ws, admin, member } = await world();
    const serverId = await oauthServer(ws, admin);
    const agentId = await agentIn(ws, member);
    await db
      .insert(agentAdmins)
      .values({ workspaceId: ws, agentId, userId: idOf(admin) });

    const onAgent = await signIn(
      ws,
      serverId,
      member,
      agentOf(agentId),
      fresh(),
      fresh(),
      () =>
        db
          .delete(agentAdmins)
          .where(
            and(
              eq(agentAdmins.agentId, agentId),
              eq(agentAdmins.userId, idOf(member)),
            ),
          ),
    );
    expect(onAgent.outcome).toBe("actor_inactive");
    expect(await store().credentialOf(ws, serverId, agentOf(agentId))).toBe(
      null,
    );

    const onOwn = await signIn(
      ws,
      serverId,
      member,
      userOf(member),
      fresh(),
      fresh(),
      () =>
        db
          .delete(memberships)
          .where(
            and(
              eq(memberships.workspaceId, ws),
              eq(memberships.userId, idOf(member)),
            ),
          ),
    );
    expect(onOwn.outcome).toBe("actor_inactive");
    expect(await store().credentialOf(ws, serverId, userOf(member))).toBe(null);
  });

  test("a person who leaves takes the sign-ins they started, and leaves the tokens they gave the workspace and an agent", async () => {
    const { ws, admin } = await world();
    const member = await person(db, ws, "owner");
    const [forAll, forAgent] = [fresh(), fresh()];
    const bearerId = await bearerServer(ws, member, forAll);
    const oauthId = await oauthServer(ws, admin);
    const made = await agentIn(ws, member);
    await store().setBearerToken({
      ...as(member),
      subject: agentOf(made),
      workspaceId: ws,
      serverId: bearerId,
      token: forAgent,
    });
    await store().beginFlow({
      ...as(member),
      subject: agentOf(made),
      workspaceId: ws,
      serverId: oauthId,
      flowId: randomUUID(),
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + HOUR),
      verifier: fresh(),
      expectedClientId: "client-1",
      registered: null,
    });

    const result = await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: idOf(member),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    });

    expect(result.outcome).toBe("changed");
    for (const [subject, token] of [
      [WORKSPACE_MCP_WORKSPACE, forAll],
      [agentOf(made), forAgent],
    ] as const) {
      expect(
        (await store().get(ws, bearerId, subject))?.connection,
      ).toMatchObject({
        state: "active",
        connectedBy: { userId: idOf(member) },
      });
      expect(await store().credentialOf(ws, bearerId, subject)).toEqual({
        kind: "bearer",
        token,
      });
    }
    expect(await store().readFlow(ws, oauthId, agentOf(made))).toBe(null);
    expect(await secretOwnersOf(oauthId)).toEqual([]);
  });

  function services(accepted: string[] = []) {
    const remote = fakeRemote({ accepted });
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    });
    const connections = store();
    return {
      remote,
      connections,
      service: createWorkspaceMcpService({
        authorization,
        store: connections,
        tokenRevocations: createPostgresMcpTokenRevocationStore(db, key),
        secretStoreOn: true,
        remote: { http: remote.http, allowsUrl: remote.allowsUrl },
        serverUrlProblem: () => null,
        serverNetwork: async () => ({ network: "public" }),
        redirectUriFor: (id) =>
          `https://console.example.com/settings/workspace/mcp-servers/${id}/callback`,
      }),
      tab: createAgentWorkspaceMcpService({
        authorization,
        store: createPostgresAgentWorkspaceMcpStore(db),
        connections,
      }),
    };
  }

  async function refusalOf(run: Promise<unknown>) {
    try {
      await run;
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      const details = error.details as { reason_code?: string } | null;
      return `${error.code}:${details?.reason_code ?? ""}`;
    }
    return "answered";
  }

  const rowOf = async (
    context: ReturnType<typeof services>,
    caller: Caller,
    agentId: AgentId,
    serverId: string,
  ) =>
    (await context.tab.list(caller, agentId)).items.find(
      (item) => item.server_id === serverId,
    );

  test("an agent's manager puts in the agent's token; the agent's tab shows it and no answer or receipt holds it", async () => {
    const { ws, admin, member } = await world();
    const shared = fresh();
    const own = fresh();
    const context = services([shared, own]);
    const server = await context.service.create(admin, {
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: shared,
    });
    const agentId = await agentIn(ws, member);

    await context.service.putAgentBearerToken(member, agentId, server.id, {
      token: own,
    });

    const row = await rowOf(context, member, agentId, server.id);
    expect(row?.agent_connection).toEqual({
      allowed: true,
      workspace_allowed: true,
      accepted_auth_kinds: ["bearer"],
      auth_kind: "bearer",
      bearer_last4: own.slice(-4),
      state: "active",
      reauth_reason: null,
      connected_by: { user_id: idOf(member), display_name: "member" },
      connected_at: expect.any(String),
      sign_in_ready: true,
      tool_count: 1,
    });
    expect(row?.connected_by?.user_id).toBe(idOf(admin));
    expect(
      await context.connections.credentialOf(ws, server.id, agentOf(agentId)),
    ).toEqual({ kind: "bearer", token: own });
    expect(
      await context.connections.credentialOf(
        ws,
        server.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toEqual({ kind: "bearer", token: shared });
    const written = await db
      .select({ targetRef: receipts.targetRef, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.ownerId, ws));
    expect(written.length).toBeGreaterThan(0);
    expect(JSON.stringify([row, written])).not.toContain(own);
  });

  test("an agent's manager signs the agent in on the workspace's callback, then disconnects the agent alone", async () => {
    const { ws, admin, member } = await world();
    const context = services();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const agentId = await agentIn(ws, member);

    const started = await context.service.startAgentOAuth(
      member,
      agentId,
      server.id,
    );
    const url = new URL(started.authorization_url);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `https://console.example.com/settings/workspace/mcp-servers/${server.id}/callback`,
    );
    const back = {
      code: "example-code",
      state: url.searchParams.get("state") ?? "",
      iss: FAKE_ISSUER,
    };
    expect(
      await refusalOf(context.service.completeOAuth(admin, server.id, back)),
    ).toMatch(/:oauth_state_invalid$/);
    await context.service.completeAgentOAuth(member, agentId, server.id, back);

    expect(
      (await context.connections.credentialOf(ws, server.id, agentOf(agentId)))
        ?.kind,
    ).toBe("oauth");
    expect(
      await context.connections.credentialOf(
        ws,
        server.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toBe(null);
    expect(
      (await rowOf(context, member, agentId, server.id))?.agent_connection
        ?.state,
    ).toBe("active");

    expect(
      await context.service.disconnectAgent(member, agentId, server.id),
    ).toBe(true);
    expect(context.remote.revoked).toHaveLength(1);
    expect(
      (await rowOf(context, member, agentId, server.id))?.agent_connection
        ?.state,
    ).toBe("none");
  });

  test("a server that does not take the workspace's connection says so on the tab", async () => {
    const { ws, admin, member } = await world();
    const context = services();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      connection_layers: ["agent"],
    });
    const agentId = await agentIn(ws, member);

    expect(
      (await rowOf(context, member, agentId, server.id))?.agent_connection,
    ).toMatchObject({ allowed: true, workspace_allowed: false });
  });

  test("a server that does not take agents' connections says so on the tab and refuses a token and a sign-in", async () => {
    const { ws, admin, member } = await world();
    const context = services();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth", "bearer"],
      connection_layers: ["workspace", "user"],
    });
    const agentId = await agentIn(ws, member);

    expect(
      (await rowOf(context, member, agentId, server.id))?.agent_connection,
    ).toMatchObject({ allowed: false, state: "none", auth_kind: null });
    expect(
      await refusalOf(
        context.service.putAgentBearerToken(member, agentId, server.id, {
          token: fresh(),
        }),
      ),
    ).toBe("BAD_REQUEST:layer_off");
    expect(
      await refusalOf(
        context.service.startAgentOAuth(member, agentId, server.id),
      ),
    ).toBe("BAD_REQUEST:layer_off");
    expect(await secretOwnersOf(server.id)).toEqual([]);
  });

  test("an agent's row names its own kind; the server's stays", async () => {
    const { ws, admin, member } = await world();
    const serverId = await bothServer(ws, admin);
    const agentId = await agentIn(ws, member);

    const saved = await store().setBearerToken({
      ...as(member),
      subject: agentOf(agentId),
      workspaceId: ws,
      serverId,
      token: fresh(),
    });

    expect(saved.outcome).toBe("saved");
    expect(await kindsOf(serverId)).toEqual([
      { subject: `agent:${agentId}`, authKind: "bearer" },
      { subject: "workspace", authKind: null },
    ]);
    expect((await store().get(ws, serverId))?.authKind).toBe("oauth");
  });

  test("another team's member, another agent's manager and a plain member are refused the agent's connection: 403", async () => {
    const { ws, admin, member } = await world();
    const context = services();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const teamMember = await person(db, ws, "member");
    const team = await newTeam(db, admin);
    await joinTeam(db, admin, team, teamMember);
    const otherAdmin = await person(db, ws, "member");
    await agentIn(ws, otherAdmin, team);
    const agentId = await agentIn(ws, member);
    const plain = await person(db, ws, "member");
    const runs = (caller: Caller) => [
      context.service.putAgentBearerToken(caller, agentId, server.id, {
        token: fresh(),
      }),
      context.service.startAgentOAuth(caller, agentId, server.id),
      context.service.completeAgentOAuth(caller, agentId, server.id, {
        code: "example-code",
        state: fresh(),
      }),
      context.service.disconnectAgent(caller, agentId, server.id),
    ];

    for (const caller of [teamMember, otherAdmin, plain]) {
      for (const run of runs(caller)) {
        expect(await refusalOf(run)).toBe("FORBIDDEN:role");
      }
    }
    expect(await subjectsOf(server.id)).toEqual(["workspace"]);
  });

  test("another workspace's owner does not write the agent's connection", async () => {
    const { ws, admin, member } = await world();
    const context = services();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const agentId = await agentIn(ws, member);
    const elsewhere = (await world()).admin;

    const refusals = [];
    for (const run of [
      context.service.putAgentBearerToken(elsewhere, agentId, server.id, {
        token: fresh(),
      }),
      context.service.startAgentOAuth(elsewhere, agentId, server.id),
      context.service.disconnectAgent(elsewhere, agentId, server.id),
    ]) {
      refusals.push(await refusalOf(run));
    }
    // The store's check under its lock refuses writes; a sign-in finds no
    // such server in the caller's workspace.
    expect(refusals).toEqual(["FORBIDDEN:", "NOT_FOUND:", "FORBIDDEN:"]);
    expect(await subjectsOf(server.id)).toEqual(["workspace"]);
  });
});
