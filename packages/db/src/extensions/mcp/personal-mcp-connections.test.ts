import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type UserId } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  SecretKey,
  SessionServiceError,
  WORKSPACE_MCP_WORKSPACE,
} from "@werft-ai/platform";
import {
  FAKE_ISSUER,
  FAKE_MCP_URL,
  fakeRemote,
} from "@werft-ai/platform/testing/workspace-mcp";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemberStore } from "../../index.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { receipts, workspaces } from "../../schema.ts";
import { createPostgresMcpTokenRevocationStore } from "../../secrets/token-revocations.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import { allowFor } from "../../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../../testing/people.ts";
import { makeFixtureRelease, releaseAgent } from "../../testing/spec-pins.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

const fresh = () => randomBytes(18).toString("base64url");

async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      const details = error.details as { reason_code?: string } | null;
      return { code: error.code, reason: details?.reason_code };
    }
    throw error;
  }
  throw new Error("answered normally");
}

describe("a person's own MCP connections", () => {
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

  function setup(accepted: string[] = []) {
    const remote = fakeRemote({ accepted });
    const store = createPostgresWorkspaceMcpStore(db, key);
    const service = createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store,
      tokenRevocations: createPostgresMcpTokenRevocationStore(db, key),
      secretStoreOn: true,
      remote: { http: remote.http, allowsUrl: remote.allowsUrl },
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: (id) =>
        `https://console.example.com/settings/workspace/mcp-servers/${id}/callback`,
    });
    return { remote, store, service };
  }

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "owner");
    const member = await person(db, ws, "member");
    // An agent open to the workspace, which has every server on.
    const { agentId } = await releaseAgent(
      db,
      await makeFixtureRelease(db, { workspaceId: ws }),
    );
    return { ws, admin, member, agentId };
  }

  const turn = (
    state: "on" | "off",
    { ws, agentId, serverId }: Record<"ws" | "agentId" | "serverId", string>,
  ) =>
    db
      .insert(schema.agentMcpServerSettings)
      .values({
        workspaceId: ws,
        agentId,
        serverId,
        state,
        stateAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          schema.agentMcpServerSettings.agentId,
          schema.agentMcpServerSettings.serverId,
        ],
        set: { state },
      });

  const keyOf = (ws: string, creator: Caller) =>
    callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: ws,
        workspace_id: ws,
        scopes: [...scopesForRole("member")],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: idOf(creator) },
    );

  async function signIn(
    context: ReturnType<typeof setup>,
    caller: Caller,
    serverId: string,
  ) {
    const started = await context.service.startPersonalOAuth(caller, serverId);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    return context.service.completePersonalOAuth(caller, serverId, {
      code: "example-code",
      state,
      iss: FAKE_ISSUER,
    });
  }

  test("a person puts in their own static token; the workspace's connection and others' lists stay as they were", async () => {
    const { ws, admin, member } = await world();
    const shared = fresh();
    const own = fresh();
    const context = setup([shared, own]);
    const server = await context.service.create(admin, {
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: shared,
    });

    const saved = await context.service.putPersonalBearerToken(
      member,
      server.id,
      { token: own },
    );

    expect(saved).toMatchObject({
      server_id: server.id,
      accepted_auth_kinds: ["bearer"],
      connection: { state: "active", auth_kind: "bearer" },
      bearer_last4: own.slice(-4),
    });
    expect(Object.keys(saved).sort()).toEqual([
      "accepted_auth_kinds",
      "bearer_last4",
      "connection",
      "name",
      "server_id",
      "sign_in_ready",
      "tool_count",
    ]);
    expect((await context.service.listPersonal(member)).items).toEqual([saved]);
    expect(
      (await context.service.listPersonal(admin)).items.map((item) => [
        item.connection.state,
        item.bearer_last4,
      ]),
    ).toEqual([["none", null]]);
    const workspaceView = (await context.service.list(admin)).items[0];
    expect(workspaceView?.connection.connected_by?.user_id).toBe(idOf(admin));
    expect(workspaceView?.bearer).toEqual({ last4: shared.slice(-4) });
    expect(
      await context.store.credentialOf(ws, server.id, {
        kind: "user",
        userId: idOf(member) as UserId,
      }),
    ).toEqual({ kind: "bearer", token: own });
  });

  test("a person signs in with OAuth on the shared callback; it is theirs alone", async () => {
    const { ws, admin, member } = await world();
    const context = setup();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const started = await context.service.startPersonalOAuth(member, server.id);
    expect(
      new URL(started.authorization_url).searchParams.get("redirect_uri"),
    ).toBe(
      `https://console.example.com/settings/workspace/mcp-servers/${server.id}/callback`,
    );
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";

    expect(
      await refusal(
        context.service.completeOAuth(admin, server.id, {
          code: "example-code",
          state,
          iss: FAKE_ISSUER,
        }),
      ),
    ).toMatchObject({ reason: "oauth_state_invalid" });
    const connected = await context.service.completePersonalOAuth(
      member,
      server.id,
      { code: "example-code", state, iss: FAKE_ISSUER },
    );

    expect(connected).toMatchObject({
      server_id: server.id,
      connection: { state: "active", granted_scope: "read:issues" },
      bearer_last4: null,
    });
    expect((await context.service.list(admin)).items[0]?.connection.state).toBe(
      "none",
    );
    expect(
      await context.store.credentialOf(ws, server.id, WORKSPACE_MCP_WORKSPACE),
    ).toBe(null);
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "connect_workspace_mcp_server"),
        ),
      );
    expect(receipt?.result).toMatchObject({
      server_id: server.id,
      subject: `user:${idOf(member)}`,
    });
    expect(JSON.stringify(receipt?.result)).not.toContain("fake-");
  });

  test("another person's sign-in is not finished on mine", async () => {
    const { admin, member } = await world();
    const context = setup();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const started = await context.service.startPersonalOAuth(member, server.id);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";

    expect(
      await refusal(
        context.service.completePersonalOAuth(admin, server.id, {
          code: "example-code",
          state,
          iss: FAKE_ISSUER,
        }),
      ),
    ).toMatchObject({ reason: "oauth_state_invalid" });
  });

  test("disconnecting is one's own: an owner's disconnect leaves a member's connection", async () => {
    const { ws, admin, member } = await world();
    const context = setup();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    await signIn(context, member, server.id);

    const adminCut = await context.service.disconnectPersonal(admin, server.id);
    expect(adminCut.revoked).toBe(null);
    expect(
      (await context.service.listPersonal(member)).items[0]?.connection.state,
    ).toBe("active");

    const own = await context.service.disconnectPersonal(member, server.id);
    expect(own.connection.connection.state).toBe("none");
    expect(own.revoked).toBe(true);
    expect(context.remote.revoked).toHaveLength(1);
    expect(
      await context.store.credentialOf(ws, server.id, {
        kind: "user",
        userId: idOf(member) as UserId,
      }),
    ).toBe(null);
  });

  test("an API key neither reads nor writes anyone's own connection", async () => {
    const { ws, admin, member } = await world();
    const context = setup();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const memberKey = keyOf(ws, member);

    for (const run of [
      context.service.listPersonal(memberKey),
      context.service.putPersonalBearerToken(memberKey, server.id, {
        token: fresh(),
      }),
      context.service.startPersonalOAuth(memberKey, server.id),
      context.service.disconnectPersonal(memberKey, server.id),
    ]) {
      expect(await refusal(run)).toEqual({
        code: "FORBIDDEN",
        reason: "web_session_required",
      });
    }
  });

  test("a server that takes no credential is not listed for a person", async () => {
    const { admin, member } = await world();
    const context = setup();
    await context.service.create(admin, {
      name: `wiki-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "none",
    });

    expect((await context.service.listPersonal(member)).items).toEqual([]);
  });

  test("a server that takes both kinds is signed in to, then given a token; the replaced sign-in is revoked", async () => {
    const { admin, member } = await world();
    const context = setup();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth", "bearer"],
    });

    const signedIn = await signIn(context, member, server.id);
    expect(signedIn.connection.auth_kind).toBe("oauth");
    expect([...signedIn.accepted_auth_kinds].sort()).toEqual([
      "bearer",
      "oauth",
    ]);
    const own = fresh();
    const saved = await context.service.putPersonalBearerToken(
      member,
      server.id,
      { token: own },
    );

    expect(saved.connection.auth_kind).toBe("bearer");
    expect(saved.bearer_last4).toBe(own.slice(-4));
    expect(context.remote.revoked).toHaveLength(1);
    expect((await context.service.list(admin)).items[0]?.auth_kind).toBe(
      "oauth",
    );
  });

  test("a server whose personal layer is off is not listed, refuses both ways in, and registers no client", async () => {
    const { ws, admin, member } = await world();
    const context = setup();
    const server = await context.service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth", "bearer"],
      connection_layers: ["workspace", "agent"],
    });
    const sent = context.remote.requests.length;

    expect((await context.service.listPersonal(member)).items).toEqual([]);
    for (const run of [
      () =>
        context.service.putPersonalBearerToken(member, server.id, {
          token: fresh(),
        }),
      () => context.service.startPersonalOAuth(member, server.id),
    ]) {
      expect(await refusal(run())).toEqual({
        code: "BAD_REQUEST",
        reason: "layer_off",
      });
    }
    expect(context.remote.requests).toHaveLength(sent);
    expect(
      await db
        .select({ id: schema.secretValues.id })
        .from(schema.secretValues)
        .where(eq(schema.secretValues.workspaceId, ws)),
    ).toEqual([]);
  });

  test("one connected before its personal layer was off is still listed, only to disconnect", async () => {
    const { admin, member } = await world();
    const context = setup();
    const { service } = context;
    const server = await service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth", "bearer"],
    });
    await signIn(context, member, server.id);
    // Turning the layer off through the service disconnects it.
    await db
      .update(schema.workspaceMcpServers)
      .set({ connectionLayers: ["workspace", "agent"] })
      .where(eq(schema.workspaceMcpServers.id, server.id));

    expect((await service.listPersonal(member)).items).toMatchObject([
      {
        server_id: server.id,
        unusable: "layer_off",
        connection: { state: "active" },
      },
    ]);
    expect((await service.listPersonal(admin)).items).toEqual([]);
    for (const run of [
      service.putPersonalBearerToken(member, server.id, { token: fresh() }),
      service.startPersonalOAuth(member, server.id),
    ]) {
      expect(await refusal(run)).toEqual({
        code: "BAD_REQUEST",
        reason: "layer_off",
      });
    }
    const cut = await service.disconnectPersonal(member, server.id);
    expect(cut.connection.connection.state).toBe("none");
    expect((await service.listPersonal(member)).items).toEqual([]);
  });

  test("a token the server refuses is in no answer, error or receipt", async () => {
    const { ws, admin, member } = await world();
    const shared = fresh();
    const { service } = setup([shared]);
    const server = await service.create(admin, {
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: shared,
    });
    const own = fresh();
    const saved = await service.putPersonalBearerToken(member, server.id, {
      token: own,
    });
    expect(saved.tool_count).toBeNull();
    const error = await service
      .refreshPersonalTools(member, server.id)
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(SessionServiceError);
    const { message, details, stack, cause } = error as SessionServiceError;
    const written = await db
      .select()
      .from(receipts)
      .where(eq(receipts.ownerId, ws));
    expect(written.length).toBeGreaterThan(0);
    expect(
      [saved, { message, details, stack, cause: String(cause) }, written]
        .map((said) => JSON.stringify(said))
        .join("\n"),
    ).not.toContain(own);
  });

  test("a server no agent the person may use has on is no server to them, an owner among them; one they connected before is theirs only to disconnect", async () => {
    const { ws, admin, member, agentId } = await world();
    const context = setup();
    const { service } = context;
    const server = await service.create(admin, {
      name: `docs-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["oauth", "bearer"],
    });
    await signIn(context, member, server.id);
    // A draft only its owners reach: a member's use is not counted by it.
    const draft = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: ws,
      slug: `draft-${randomUUID().slice(0, 8)}`,
      name: "draft",
      managingTeamId: await fixtureTeam(db, ws),
    });
    await turn("off", { ws, agentId, serverId: server.id });
    await turn("on", { ws, agentId: draft, serverId: server.id });

    const waysIn = (caller: Caller, id: string) => [
      service.putPersonalBearerToken(caller, id, { token: fresh() }),
      service.startPersonalOAuth(caller, id),
      service.completePersonalOAuth(caller, id, {
        code: "example-code",
        state: "example-state",
      }),
      service.refreshPersonalTools(caller, id),
    ];
    const answers = (runs: Promise<unknown>[]) =>
      Promise.all(runs.map(refusal));
    const other = await person(db, ws, "member");
    expect((await service.listPersonal(other)).items).toEqual([]);
    const missing = await answers([
      ...waysIn(other, randomUUID()),
      service.disconnectPersonal(other, randomUUID()),
    ]);
    expect(missing[0]?.code).toBe("NOT_FOUND");
    expect(
      await answers([
        ...waysIn(other, server.id),
        service.disconnectPersonal(other, server.id),
      ]),
    ).toEqual(missing);

    expect((await service.listPersonal(member)).items).toMatchObject([
      { server_id: server.id, unusable: "no_agent" },
    ]);
    expect(await answers(waysIn(member, server.id))).toEqual(
      Array(4).fill({ code: "BAD_REQUEST", reason: "no_agent" }),
    );
    const cut = await service.disconnectPersonal(member, server.id);
    expect(cut.connection.connection.state).toBe("none");
    expect((await service.listPersonal(member)).items).toEqual([]);

    // The draft has it on, and an owner may use every agent.
    expect((await service.listPersonal(admin)).items).toHaveLength(1);
    await turn("off", { ws, agentId: draft, serverId: server.id });
    expect((await service.listPersonal(admin)).items).toEqual([]);
    expect(await answers(waysIn(admin, server.id))).toEqual(
      missing.slice(0, 4),
    );
  });

  test("a person who leaves the workspace loses the connection they put in", async () => {
    const { ws, admin, member } = await world();
    const own = fresh();
    const shared = fresh();
    const context = setup([shared, own]);
    const server = await context.service.create(admin, {
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: shared,
    });
    await context.service.putPersonalBearerToken(member, server.id, {
      token: own,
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
    expect(
      await context.store.credentialOf(ws, server.id, {
        kind: "user",
        userId: idOf(member) as UserId,
      }),
    ).toBe(null);
  });
});
