import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, UserId } from "@werft-ai/contracts";
import {
  type Caller,
  SecretKey,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAgentStore,
  createPostgresMemberStore,
} from "../../index.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  secretValues,
  workspaceMcpConnections,
  workspaces,
} from "../../schema.ts";
import { writeSecretInTx } from "../../secrets/index.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import { allowFor } from "../../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../../testing/people.ts";
import {
  createPostgresWorkspaceMcpStore,
  disconnectWorkspaceMcpOf,
} from "./workspace-mcp.ts";

const fakeToken = () => `fake-${randomBytes(12).toString("hex")}`;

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

describe("a workspace MCP connection's subject", () => {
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
    const admin = await person(db, ws, "owner");
    const member = await person(db, ws, "member");
    return { ws, admin, member };
  }

  /** A bearer server, connected for the workspace with `token`. */
  async function server(ws: string, admin: Caller, token: string) {
    const created = await store().create({
      actorUserId: idOf(admin),
      principal: admin,
      workspaceId: ws,
      id: randomUUID(),
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: "https://mcp.example.invalid/v1/mcp",
      authKind: "bearer",
      network: "public",
      oauth: null,
      bearerToken: token,
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    return created.record.id;
  }

  /** What PR 6 and PR 12 will write: an active bearer connection of `subject`. */
  async function connect(
    ws: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
    token: string,
  ) {
    const ref = workspaceMcpSubjectRef(subject);
    await db.transaction(async (tx) => {
      await tx.insert(workspaceMcpConnections).values({
        serverId,
        subject: ref,
        authKind: "bearer",
        state: "active",
        generation: 1,
        connectedAt: new Date(),
      });
      await writeSecretInTx(
        tx,
        key,
        {
          workspaceId: ws,
          owner: { kind: "workspace_mcp", id: `${serverId}:${ref}` },
          purpose: "mcp_bearer_token",
        },
        token,
        null,
      );
    });
  }

  const subjectsOf = async (serverId: string) =>
    (
      await db
        .select({ subject: workspaceMcpConnections.subject })
        .from(workspaceMcpConnections)
        .where(eq(workspaceMcpConnections.serverId, serverId))
    )
      .map((row) => row.subject)
      .sort();

  const secretOwnersOf = async (serverId: string): Promise<string[]> =>
    (
      await db
        .select({ ownerRef: secretValues.ownerRef })
        .from(secretValues)
        .where(like(secretValues.ownerRef, `workspace_mcp:${serverId}:%`))
    )
      .map((row) => row.ownerRef)
      .sort();

  const agentOf = (id: string): WorkspaceMcpSubject => ({
    kind: "agent",
    agentId: id as AgentId,
  });
  const userOf = (id: string): WorkspaceMcpSubject => ({
    kind: "user",
    userId: id as UserId,
  });

  test("the stored subject is lower-case whatever case the id came in", () => {
    const id = randomUUID();
    expect(workspaceMcpSubjectRef(WORKSPACE_MCP_WORKSPACE)).toBe("workspace");
    expect(workspaceMcpSubjectRef(agentOf(id.toUpperCase()))).toBe(
      `agent:${id}`,
    );
    expect(workspaceMcpSubjectRef(userOf(id.toUpperCase()))).toBe(`user:${id}`);
  });

  test("an agent's and a person's connection sit beside the workspace's, one per subject", async () => {
    const { ws, admin } = await world();
    const serverId = await server(ws, admin, fakeToken());
    const agentId = randomUUID();
    const userId = randomUUID();
    await connect(ws, serverId, agentOf(agentId), fakeToken());
    await connect(ws, serverId, userOf(userId), fakeToken());
    expect(await subjectsOf(serverId)).toEqual(
      [`agent:${agentId}`, `user:${userId}`, "workspace"].sort(),
    );
    expect(
      await refusedBy(
        db
          .insert(workspaceMcpConnections)
          .values({
            serverId,
            subject: `agent:${agentId}`,
            authKind: "bearer",
          })
          .execute(),
      ),
    ).toBe("workspace_mcp_connections_pk");
  });

  test("the CHECK refuses a bare prefix, an unknown prefix, an empty or an upper-case subject", async () => {
    const { ws, admin } = await world();
    const serverId = await server(ws, admin, fakeToken());
    const id = randomUUID();
    for (const subject of [
      "agent:",
      "user:",
      `robot:${id}`,
      "",
      `agent:${id.toUpperCase()}`,
      `agent:${id}x`,
      `workspace:${id}`,
    ]) {
      const insert = db
        .insert(workspaceMcpConnections)
        // With a kind every subject may have, so the subject is all the row
        // has wrong.
        .values({ serverId, subject, authKind: "oauth" })
        .execute();
      expect([subject, await refusedBy(insert)]).toEqual([
        subject,
        "workspace_mcp_connections_subject_check",
      ]);
    }
    expect(await subjectsOf(serverId)).toEqual(["workspace"]);
  });

  test("a subject's credential is only its own", async () => {
    const { ws, admin } = await world();
    const workspaceToken = fakeToken();
    const agentToken = fakeToken();
    const serverId = await server(ws, admin, workspaceToken);
    const agentId = randomUUID();
    await connect(ws, serverId, agentOf(agentId), agentToken);
    expect(
      await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
    ).toEqual({ kind: "bearer", token: workspaceToken });
    expect(await store().credentialOf(ws, serverId, agentOf(agentId))).toEqual({
      kind: "bearer",
      token: agentToken,
    });
    expect(
      await store().credentialOf(ws, serverId, userOf(randomUUID())),
    ).toBeNull();
    expect(
      await store().credentialOf(ws, serverId, agentOf(randomUUID())),
    ).toBeNull();
  });

  test("disconnecting the workspace's connection leaves an agent's as it was", async () => {
    const { ws, admin } = await world();
    const agentToken = fakeToken();
    const serverId = await server(ws, admin, fakeToken());
    const agentId = randomUUID();
    await connect(ws, serverId, agentOf(agentId), agentToken);
    const done = await store().disconnect({
      actorUserId: idOf(admin),
      principal: admin,
      workspaceId: ws,
      serverId,
    });
    expect(done.outcome).toBe("disconnected");
    expect(
      await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
    ).toBeNull();
    expect(await store().credentialOf(ws, serverId, agentOf(agentId))).toEqual({
      kind: "bearer",
      token: agentToken,
    });
  });

  test("a deleted agent's connections and secrets go in the delete's transaction", async () => {
    const { ws, admin } = await world();
    const serverId = await server(ws, admin, fakeToken());
    const agentId = await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId: await fixtureTeam(db, ws),
        slug: `agent-${randomUUID().slice(0, 8)}`,
        name: "agent",
      },
      { userId: idOf(admin) },
    );
    const otherAgent = randomUUID();
    await connect(ws, serverId, agentOf(agentId), fakeToken());
    await connect(ws, serverId, agentOf(otherAgent), fakeToken());
    const archived = await createPostgresAgentStore(db).archive({
      principal: admin,
      workspaceId: ws,
      agentId,
      deletedBy: idOf(admin),
    });
    expect(archived.outcome).toBe("archived");
    expect(await subjectsOf(serverId)).toEqual(
      [`agent:${otherAgent}`, "workspace"].sort(),
    );
    expect(await secretOwnersOf(serverId)).toEqual(
      [
        `workspace_mcp:${serverId}:agent:${otherAgent}`,
        `workspace_mcp:${serverId}:workspace`,
      ].sort(),
    );
  });

  test("a person who leaves the workspace loses their own connections and secrets", async () => {
    const { ws, admin, member } = await world();
    const serverId = await server(ws, admin, fakeToken());
    const stays = await person(db, ws, "member");
    await connect(ws, serverId, userOf(idOf(member)), fakeToken());
    await connect(ws, serverId, userOf(idOf(stays)), fakeToken());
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
    expect(await subjectsOf(serverId)).toEqual(
      [`user:${idOf(stays)}`, "workspace"].sort(),
    );
    expect(await secretOwnersOf(serverId)).toEqual(
      [
        `workspace_mcp:${serverId}:user:${idOf(stays)}`,
        `workspace_mcp:${serverId}:workspace`,
      ].sort(),
    );
  });

  test("losing one workspace keeps the person's connections in another; a disabled account loses all", async () => {
    const one = await world();
    const two = await world();
    const who = await person(db, two.ws, "owner");
    const userId = idOf(who);
    const first = await server(one.ws, one.admin, fakeToken());
    const second = await server(two.ws, two.admin, fakeToken());
    await connect(one.ws, first, userOf(userId), fakeToken());
    await connect(two.ws, second, userOf(userId), fakeToken());
    const signingIn = await signedIn(two.ws, two.admin);
    const flowId = randomUUID();
    const begun = await store().beginFlow({
      actorUserId: userId,
      principal: who,
      subject: WORKSPACE_MCP_WORKSPACE,
      workspaceId: two.ws,
      serverId: signingIn,
      flowId,
      stateSha256: randomBytes(32),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      verifier: fakeToken(),
      expectedClientId: "console-client",
      registered: null,
    });
    expect(begun.outcome).toBe("started");
    await db.transaction((tx) => disconnectWorkspaceMcpOf(tx, userId, one.ws));
    expect((await store().readFlow(two.ws, signingIn))?.flowId).toBe(flowId);
    expect(await subjectsOf(first)).toEqual(["workspace"]);
    expect(await subjectsOf(second)).toEqual(
      [`user:${userId}`, "workspace"].sort(),
    );
    await db.transaction((tx) => disconnectWorkspaceMcpOf(tx, userId, null));
    expect(await store().readFlow(two.ws, signingIn)).toBeNull();
    expect(await subjectsOf(second)).toEqual(["workspace"]);
    expect(await secretOwnersOf(second)).toEqual([
      `workspace_mcp:${second}:workspace`,
    ]);
  });

  test("a deleted server takes every subject's connection and secrets with it", async () => {
    const { ws, admin } = await world();
    const serverId = await server(ws, admin, fakeToken());
    await connect(ws, serverId, agentOf(randomUUID()), fakeToken());
    await connect(ws, serverId, userOf(randomUUID()), fakeToken());
    const deleted = await store().delete({
      actorUserId: idOf(admin),
      principal: admin,
      workspaceId: ws,
      serverId,
    });
    expect(deleted.outcome).toBe("deleted");
    expect(await subjectsOf(serverId)).toEqual([]);
    expect(await secretOwnersOf(serverId)).toEqual([]);
    const [left] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(secretValues)
      .where(
        and(
          eq(secretValues.workspaceId, ws),
          like(secretValues.ownerRef, "workspace_mcp:%"),
        ),
      );
    expect(left?.count).toBe(0);
  });

  /** Every connection row and stored secret of the servers, as they stand. */
  const stateOf = async (ws: string, serverIds: string[]) => ({
    rows: (
      await db
        .select()
        .from(workspaceMcpConnections)
        .where(inArray(workspaceMcpConnections.serverId, serverIds))
    ).sort((a, b) =>
      `${a.serverId}:${a.subject}` < `${b.serverId}:${b.subject}` ? -1 : 1,
    ),
    secrets: (
      await db
        .select({
          ownerRef: secretValues.ownerRef,
          purpose: secretValues.purpose,
          updatedAt: secretValues.updatedAt,
          last4: secretValues.last4,
        })
        .from(secretValues)
        .where(eq(secretValues.workspaceId, ws))
    ).sort((a, b) =>
      `${a.ownerRef}:${a.purpose}` < `${b.ownerRef}:${b.purpose}` ? -1 : 1,
    ),
  });

  /** A server the workspace signed in to with OAuth, its sign-in refreshable. */
  async function signedIn(ws: string, admin: Caller) {
    const created = await store().create({
      actorUserId: idOf(admin),
      principal: admin,
      workspaceId: ws,
      id: randomUUID(),
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: "https://mcp.example.invalid/v1/mcp",
      authKind: "oauth",
      network: "public",
      oauth: {
        issuer: "https://auth.example.invalid",
        authorizationEndpoint: "https://auth.example.invalid/authorize",
        tokenEndpoint: "https://auth.example.invalid/token",
        revocationEndpoint: null,
        registrationEndpoint: null,
        resource: "https://mcp.example.invalid/v1/mcp",
        scope: null,
        issParameterSupported: false,
        tokenEndpointAuthMethods: ["none"],
        client: {
          registration: "manual",
          clientId: "console-client",
          authMethod: "none",
        },
      },
      bearerToken: null,
    });
    if (created.outcome !== "created") throw new Error(created.outcome);
    const serverId = created.record.id;
    await db.transaction(async (tx) => {
      await tx
        .update(workspaceMcpConnections)
        .set({ state: "active", generation: 1, connectedAt: new Date() })
        .where(
          and(
            eq(workspaceMcpConnections.serverId, serverId),
            eq(workspaceMcpConnections.subject, "workspace"),
          ),
        );
      for (const purpose of [
        "mcp_access_token",
        "mcp_refresh_token",
      ] as const) {
        await writeSecretInTx(
          tx,
          key,
          {
            workspaceId: ws,
            owner: { kind: "workspace_mcp", id: `${serverId}:workspace` },
            purpose,
          },
          fakeToken(),
          null,
        );
      }
    });
    return serverId;
  }

  test("a subject of a kind this release does not know names no connection", () => {
    for (const kind of ["robot", "constructor", "__proto__", ""]) {
      expect(() =>
        workspaceMcpSubjectRef({ kind } as unknown as WorkspaceMcpSubject),
      ).toThrow("not a workspace MCP subject kind");
    }
  });

  test("a subject of a kind this release does not know reads no credential and refreshes nothing; the workspace's connection is as it was", async () => {
    const { ws, admin } = await world();
    const servers = [
      await server(ws, admin, fakeToken()),
      await signedIn(ws, admin),
    ];
    // Both are the workspace's to read, so there is something to leak.
    for (const serverId of servers) {
      expect(
        await store().credentialOf(ws, serverId, WORKSPACE_MCP_WORKSPACE),
      ).not.toBeNull();
    }
    const before = await stateOf(ws, servers);
    let asked = 0;
    for (const kind of ["robot", "constructor"]) {
      const subject = { kind } as unknown as WorkspaceMcpSubject;
      for (const serverId of servers) {
        // An error or nothing: never a credential, never a refresh.
        const read = async () => store().credentialOf(ws, serverId, subject);
        const refreshed = async () =>
          store().refresh(ws, serverId, subject, async () => {
            asked += 1;
            return { kind: "backoff" };
          });
        expect([kind, await read().catch(() => null)]).toEqual([kind, null]);
        expect([kind, await refreshed().catch(() => null)]).toEqual([
          kind,
          null,
        ]);
      }
    }
    expect(asked).toBe(0);
    expect(await stateOf(ws, servers)).toEqual(before);
  });

  test("with an agent's and a person's connection beside it, the list and a read give the server once, with the workspace's connection", async () => {
    const { ws, admin } = await world();
    const serverId = await server(ws, admin, fakeToken());
    const done = await store().disconnect({
      actorUserId: idOf(admin),
      principal: admin,
      workspaceId: ws,
      serverId,
    });
    expect(done.outcome).toBe("disconnected");
    // The only active rows are not the workspace's.
    await connect(ws, serverId, agentOf(randomUUID()), fakeToken());
    await connect(ws, serverId, userOf(randomUUID()), fakeToken());
    const listed = await store().list(ws);
    expect(listed.map((record) => record.id)).toEqual([serverId]);
    expect(listed[0]?.connection.state).toBe("none");
    const read = await store().get(ws, serverId);
    expect(read?.connection.state).toBe("none");
  });
});
