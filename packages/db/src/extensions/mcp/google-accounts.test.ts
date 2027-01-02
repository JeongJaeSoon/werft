import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentId,
  DEFAULT_SURFACE_CEILING,
  GOOGLE_DRIVE_MCP,
  type UserId,
} from "@werft-ai/contracts";
import {
  type Caller,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  type OutboundRequest,
  type OutboundResponse,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { createFakeGoogle } from "@werft-ai/testkit/fakes/google-accounts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createPostgresAgentIdentityStore } from "../../access-control/agent-identities.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import { createPostgresMemberStore } from "../../index.ts";
import type { Database } from "../../queries.ts";
import { createPostgresRoutineStore } from "../../routines/routine-store.ts";
import * as schema from "../../schema.ts";
import {
  receipts,
  secretValues,
  surfaceBindings,
  workspaceMcpConnections,
  workspaces,
} from "../../schema.ts";
import { createPostgresMcpImpactStore } from "../../surface/mcp-connection-impact.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../../surface/slack-installations.ts";
import { createPostgresSurfaceBindingStore } from "../../surface/surface-bindings.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import {
  fixtureTeam,
  joinFixtureTeam,
  lowerFixtureTeam,
} from "../../testing/fixture-team.ts";
import { allowFor } from "../../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../../testing/people.ts";
import { routineInput } from "../../testing/routines.ts";
import {
  activateRelease,
  makeFixtureRelease,
} from "../../testing/spec-pins.ts";
import { createPostgresAgentWorkspaceMcpStore } from "./agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

// Google's Drive server from registering it to disconnecting, against a
// stand-in for Google and the real store.

const HOUR = 60 * 60 * 1000;
const FOLDER = "application/vnd.google-apps.folder";
const ROBOT = "werft@example.iam.gserviceaccount.com";

describe("Google Drive's accounts", () => {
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

  async function agentIn(ws: string, admin: Caller): Promise<AgentId> {
    return (await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId: await fixtureTeam(db, ws),
        slug: `agent-${randomUUID().slice(0, 8)}`,
        name: "agent",
      },
      { userId: idOf(admin) },
    )) as AgentId;
  }

  /** A workspace with Google Drive registered and its client set. */
  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "owner");
    const manager = await person(db, ws, "member");
    let clock = new Date();
    const clientId = `client-${randomUUID()}`;
    const clientSecret = randomBytes(18).toString("base64url");
    const google = createFakeGoogle({
      clientId,
      clientSecret,
      now: () => clock,
    });
    let down = false;
    let beforeNext: (() => Promise<void>) | null = null;
    const http = async ({
      url,
      method,
      headers,
      body,
    }: OutboundRequest): Promise<OutboundResponse> => {
      const first = beforeNext;
      beforeNext = null;
      await first?.();
      const answer = down
        ? new Response("", { status: 429 })
        : await google.fetch(
            new Request(url, { method, headers, body } as RequestInit),
          );
      return {
        status: answer.status,
        headers: answer.headers,
        text: await answer.text(),
      };
    };
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    });
    const connections = createPostgresWorkspaceMcpStore(db, key);
    const service = createWorkspaceMcpService({
      authorization,
      store: connections,
      impact: createPostgresMcpImpactStore(db),
      secretStoreOn: true,
      remote: { http, allowsUrl: () => true },
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: (id) =>
        `https://console.example.com/settings/workspace/mcp-servers/${id}/callback`,
      now: () => clock,
    });
    const tab = createAgentWorkspaceMcpService({
      authorization,
      store: createPostgresAgentWorkspaceMcpStore(db),
      connections,
    });
    const server = await service.create(admin, {
      name: GOOGLE_DRIVE_MCP.name,
      url: GOOGLE_DRIVE_MCP.url,
      auth_kind: "oauth",
    });
    const putClient = () =>
      service.putOAuthClient(admin, server.id, {
        client_id: clientId,
        client_secret: clientSecret,
      });
    await putClient();
    const agentId = await agentIn(ws, manager);
    return {
      ws,
      admin,
      manager,
      agentId,
      google,
      service,
      tab,
      connections,
      server,
      clientSecret,
      putClient,
      id: server.id,
      advance: (ms: number) => {
        clock = new Date(clock.getTime() + ms);
      },
      goDown: (is: boolean) => {
        down = is;
      },
      /** Runs `step` once, ahead of the next request to Google. */
      beforeNextRequest: (step: () => Promise<void>) => {
        beforeNext = step;
      },
      workspaceView: async () => {
        const [row] = (await service.list(admin)).items;
        if (row === undefined) throw new Error("no server");
        return row;
      },
      agentView: async () => {
        const [row] = (await tab.list(manager, agentId)).items;
        if (row === undefined) throw new Error("no server");
        return row;
      },
      signIn: async (account: string) => {
        const { authorization_url } = await service.startOAuth(
          admin,
          server.id,
        );
        return service.completeOAuth(
          admin,
          server.id,
          google.consent(authorization_url, account),
        );
      },
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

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

  const heldFor = async (serverId: string) =>
    (
      await db
        .select({ purpose: secretValues.purpose })
        .from(secretValues)
        .where(like(secretValues.ownerRef, `workspace_mcp:${serverId}:%`))
    )
      .map(({ purpose }) => purpose)
      .sort();

  test("an account's email goes to who manages that account, and to nobody else who reads the connection", async () => {
    const w = await world();
    const { google, service, tab, admin, manager, agentId, id } = w;
    const [DESK, TEAM, OWN] = ["desk", "team", "own"].map(
      (name) => `${name}@example.com`,
    ) as [string, string, string];
    for (const owner of [DESK, TEAM, OWN]) {
      google.put({
        title: "Notes",
        mimeType: "text/plain",
        bytes: new Uint8Array(),
        owner,
      });
    }
    const seen = async (caller: Caller) =>
      (await tab.list(caller, agentId)).items[0]?.agent_connection;
    const signAgentIn = async (by: Caller) => {
      const { authorization_url } = await service.startAgentOAuth(
        by,
        agentId,
        id,
      );
      await service.completeAgentOAuth(
        by,
        agentId,
        id,
        google.consent(authorization_url, DESK),
      );
    };
    const giveAgentKey = (by: Caller) =>
      service.putAgentServiceAccount(by, agentId, id, {
        key: google.serviceAccount(ROBOT),
      });
    const signedIn = { email: DESK, service_account: false };
    const robot = { email: ROBOT, service_account: true };

    await w.signIn(TEAM);
    const own = await service.startPersonalOAuth(manager, id);
    await service.completePersonalOAuth(
      manager,
      id,
      google.consent(own.authorization_url, OWN),
    );
    for (const [connect, account] of [
      [signAgentIn, signedIn],
      [giveAgentKey, robot],
    ] as const) {
      await connect(manager);
      for (const caller of [admin, manager]) {
        expect(await seen(caller)).toMatchObject({ state: "active", account });
      }
    }
    /** Every address the answers a person may ask for give them. */
    const told = async (caller: Caller) => {
      const text = JSON.stringify([
        await tab.list(caller, agentId),
        await service.listPersonal(caller),
        await service.list(caller).catch(() => null),
      ]);
      return [DESK, ROBOT, TEAM, OWN].filter((email) => text.includes(email));
    };
    expect(await told(manager)).toEqual([ROBOT, OWN]);
    expect(await told(admin)).toEqual([ROBOT, TEAM]);

    // A member of the managing team: inside the agent, and no manager of it.
    const reader = await person(db, w.ws, "member");
    await joinFixtureTeam(db, w.ws, idOf(reader));
    const published = { workspaceId: w.ws, agentId };
    await activateRelease(db, await makeFixtureRelease(db, published));
    await lowerFixtureTeam(db, w.ws);
    for (const connect of [signAgentIn, giveAgentKey]) {
      await connect(admin);
      expect(await seen(reader)).toMatchObject({ state: "active" });
      expect(await seen(reader)).not.toHaveProperty("account");
      expect(await told(reader)).toEqual([]);
    }
  });

  test("the sign-in is ready once the client is set, and three accounts each connect, live past the hour and disconnect", async () => {
    const w = await world();
    const { google, service, admin, manager, agentId, id } = w;
    expect(w.server.icon).toEqual({ kind: "brand", brand: "google_drive" });
    for (const account of ["team@example.com", "docs@example.com"]) {
      google.put({
        title: "Notes",
        mimeType: "text/plain",
        bytes: new Uint8Array(),
        owner: account,
      });
    }

    const connected = await w.signIn("team@example.com");
    expect(connected.connection).toMatchObject({
      state: "active",
      account: { email: "team@example.com", service_account: false },
    });
    expect(connected.tools.map(({ name }) => name)).toContain("update_values");
    const agentStart = await service.startAgentOAuth(manager, agentId, id);
    await service.completeAgentOAuth(
      manager,
      agentId,
      id,
      google.consent(agentStart.authorization_url, "docs@example.com"),
    );
    expect((await w.agentView()).agent_connection).toMatchObject({
      state: "active",
      sign_in_ready: true,
      account: { email: "docs@example.com", service_account: false },
    });
    // An account that owns no file yet connects, without an address to show.
    const ownStart = await service.startPersonalOAuth(manager, id);
    const own = await service.completePersonalOAuth(
      manager,
      id,
      google.consent(ownStart.authorization_url, "new@example.com"),
    );
    expect(own.connection.state).toBe("active");
    expect(own.connection.account).toBeUndefined();

    w.advance(2 * HOUR);
    await service.refreshTools(admin, id);
    await service.refreshAgentTools(manager, agentId, id);
    await service.refreshPersonalTools(manager, id);
    expect(await service.listFolders(admin, id)).toEqual({
      folders: [],
      more: false,
    });

    await service.disconnectAgent(manager, agentId, id);
    expect((await w.agentView()).agent_connection?.state).toBe("none");
    expect((await w.workspaceView()).connection.state).toBe("active");
    await service.disconnectPersonal(manager, id);
    await service.disconnect(admin, id);
    expect(await heldFor(id)).toEqual(["mcp_client_secret"]);
    expect((await w.signIn("team@example.com")).connection.state).toBe(
      "active",
    );
  });

  test("before the client is set, nobody's sign-in is ready", async () => {
    const w = await world();
    const bare = await w.service.create(w.admin, {
      name: "second-drive",
      url: GOOGLE_DRIVE_MCP.url,
      auth_kind: "oauth",
    });
    const [ready] = (await w.service.listPersonal(w.manager)).items.filter(
      (item) => item.server_id === bare.id,
    );
    expect(ready?.sign_in_ready).toBe(false);
    expect(await refusalOf(w.service.startOAuth(w.admin, bare.id))).toBe(
      "BAD_REQUEST:client_registration_required",
    );
  });

  test("a sign-in whose calls the server refuses is not connected, and its tokens go", async () => {
    const w = await world();
    w.google.barred.add("team@example.com");
    expect(await refusalOf(w.signIn("team@example.com"))).toMatch(
      /^BAD_REQUEST:/,
    );
    expect((await w.workspaceView()).connection.state).toBe("none");
    // The sign-in itself stays open until it runs out, as after any refusal.
    expect(await heldFor(w.id)).toEqual([
      "mcp_client_secret",
      "mcp_pkce_verifier",
    ]);
    expect(w.google.standing("team@example.com")).toBe(false);
  });

  test("a service account connects by its key, renews itself, and outlives a change of the sign-in's client", async () => {
    const w = await world();
    const { service, admin, google, id } = w;
    await w.signIn("team@example.com");
    const saved = await service.putServiceAccount(admin, id, {
      key: google.serviceAccount(ROBOT),
    });
    expect(saved.connection).toMatchObject({
      state: "active",
      account: { email: ROBOT, service_account: true },
    });
    expect(await heldFor(id)).toEqual([
      "mcp_access_token",
      "mcp_client_secret",
      "mcp_service_account_key",
    ]);

    // Nothing shared yet is an answer; a folder shared later is found.
    expect(await service.listFolders(admin, id)).toEqual({
      folders: [],
      more: false,
    });
    google.put({
      title: "Team documents",
      mimeType: FOLDER,
      bytes: new Uint8Array(),
    });
    expect((await service.listFolders(admin, id)).folders).toEqual([
      "Team documents",
    ]);

    await w.putClient();
    const asked = google.tokenRequests.length;
    w.advance(2 * HOUR);
    await service.refreshTools(admin, id);
    expect(
      google.tokenRequests.slice(asked).map((form) => form.get("grant_type")),
    ).toEqual(["urn:ietf:params:oauth:grant-type:jwt-bearer"]);
    // Google refusing for a while leaves the key to try again with.
    w.goDown(true);
    w.advance(2 * HOUR);
    expect(await refusalOf(service.refreshTools(admin, id))).not.toBe(
      "answered",
    );
    w.advance(HOUR);
    expect(await refusalOf(service.refreshTools(admin, id))).not.toBe(
      "answered",
    );
    expect((await w.workspaceView()).connection.state).toBe("active");
    w.goDown(false);
    w.advance(HOUR);
    await service.refreshTools(admin, id);

    google.revoke(ROBOT);
    w.advance(2 * HOUR);
    expect(await refusalOf(service.refreshTools(admin, id))).toMatch(
      /not_connected/,
    );
    expect((await w.workspaceView()).connection.state).toBe("needs_reauth");
    expect(await heldFor(id)).toEqual(["mcp_client_secret"]);
  });

  test("a sign-in takes the service account's place, and its key goes", async () => {
    const w = await world();
    await w.service.putServiceAccount(w.admin, w.id, {
      key: w.google.serviceAccount(ROBOT),
    });
    expect((await w.signIn("new@example.com")).connection.account).toBe(
      undefined,
    );
    expect(await heldFor(w.id)).toEqual([
      "mcp_access_token",
      "mcp_client_secret",
      "mcp_refresh_token",
    ]);
  });

  test("a key that is none, one of another server, one Google refuses and one that may call nothing connect nothing", async () => {
    const w = await world();
    const { service, admin, google, id } = w;
    const put = (text: string, serverId = id) =>
      refusalOf(service.putServiceAccount(admin, serverId, { key: text }));
    const good = google.serviceAccount(ROBOT);
    for (const text of [
      "not json",
      "{}",
      JSON.stringify({ ...JSON.parse(good), type: "authorized_user" }),
      JSON.stringify({ ...JSON.parse(good), private_key: "not a key" }),
      JSON.stringify({ ...JSON.parse(good), client_email: "no address" }),
    ]) {
      expect(await put(text)).toBe("BAD_REQUEST:service_account_key_invalid");
    }
    google.barred.add(ROBOT);
    expect(await put(good)).toMatch(/^BAD_REQUEST:/);
    google.revoke(ROBOT);
    expect(await put(good)).toMatch(/^BAD_REQUEST:/);
    const other = await service.create(admin, {
      name: "sheets-only",
      url: GOOGLE_DRIVE_MCP.parts.sheets,
      auth_kind: "oauth",
    });
    expect(await put(good, other.id)).toBe(
      "BAD_REQUEST:service_account_unsupported",
    );
    expect(await heldFor(id)).toEqual(["mcp_client_secret"]);
  });

  test("only who may connect an account may put in its key, ask for its folders or see what uses it", async () => {
    const w = await world();
    const { service, google, id, agentId, manager } = w;
    const text = google.serviceAccount(ROBOT);
    const plain = await person(db, w.ws, "member");
    const elsewhere = await world();
    for (const caller of [manager, plain]) {
      for (const run of [
        service.putServiceAccount(caller, id, { key: text }),
        service.listFolders(caller, id),
        service.getImpact(caller, id),
      ]) {
        expect(await refusalOf(run)).toMatch(/^FORBIDDEN:/);
      }
    }
    for (const caller of [plain, elsewhere.admin]) {
      for (const run of [
        service.putAgentServiceAccount(caller, agentId, id, { key: text }),
        service.listAgentFolders(caller, agentId, id),
        service.getAgentImpact(caller, agentId, id),
      ]) {
        expect(await refusalOf(run)).toMatch(/^(FORBIDDEN|NOT_FOUND):/);
      }
    }
    expect(await heldFor(id)).toEqual(["mcp_client_secret"]);

    await service.putAgentServiceAccount(manager, agentId, id, { key: text });
    expect((await w.agentView()).agent_connection).toMatchObject({
      state: "active",
      account: { email: ROBOT, service_account: true },
    });
    google.put({ title: "Desk", mimeType: FOLDER, bytes: new Uint8Array() });
    expect(await service.listAgentFolders(manager, agentId, id)).toEqual({
      folders: ["Desk"],
      more: false,
    });
    expect((await w.workspaceView()).connection.state).toBe("none");
  });

  test("a layer that is off takes no key", async () => {
    const w = await world();
    await w.service.putConnectionLayers(w.admin, w.id, {
      connection_layers: ["workspace"],
      expected_connection_layers: ["workspace", "agent", "user"],
    });
    expect(
      await refusalOf(
        w.service.putAgentServiceAccount(w.manager, w.agentId, w.id, {
          key: w.google.serviceAccount(ROBOT),
        }),
      ),
    ).toMatch(/^BAD_REQUEST:/);
  });

  test("no answer and no receipt holds the client's password, the key or a token", async () => {
    const w = await world();
    const text = w.google.serviceAccount(ROBOT);
    await w.service.putServiceAccount(w.admin, w.id, { key: text });
    await w.service.putAgentServiceAccount(w.manager, w.agentId, w.id, {
      key: text,
    });
    const said = JSON.stringify([
      await w.workspaceView(),
      await w.agentView(),
      await w.service.listPersonal(w.manager),
      await w.service.refreshTools(w.admin, w.id),
      await db
        .select({ result: receipts.result, target: receipts.targetRef })
        .from(receipts)
        .where(eq(receipts.ownerId, w.ws)),
    ]);
    expect(said).toContain(ROBOT);
    const { private_key_id, private_key } = JSON.parse(text) as Record<
      string,
      string
    >;
    const held = await w.connections.credentialOf(w.ws, w.id, {
      kind: "workspace",
    });
    if (held?.kind !== "oauth") throw new Error("not connected");
    for (const secret of [
      w.clientSecret,
      held.accessToken,
      private_key_id,
      private_key?.split("\n")[1],
    ]) {
      if (secret === undefined) throw new Error("nothing to look for");
      expect(said).not.toContain(secret);
    }
  });

  /** An agent of `w` in Slack, with what puts it in a channel. */
  async function inSlack(w: World, agentId: AgentId) {
    const app = {
      appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
      teamId: `T${randomUUID().slice(0, 8).toUpperCase()}`,
    };
    await registerSlackInstallation(db, { ...app, workspaceId: w.ws });
    await verifySlackInstallation(db, { ...app, botUserId: "B0BOT" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: w.admin,
      workspaceId: w.ws,
      agentId,
      key: app,
      credentialRef: `slack-bot-${agentId.slice(0, 8)}`,
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    const { installationId } = linked.identity;
    return {
      channel: async (channelId: string, agentAccount?: boolean) => {
        const saved = await createPostgresSurfaceBindingStore(db).set({
          principal: w.manager,
          workspaceId: w.ws,
          agentId,
          channelId,
          channelKind: "public_channel",
          mode: "on",
          ...(agentAccount === undefined ? {} : { agentAccount }),
          home: false,
          ceiling: DEFAULT_SURFACE_CEILING,
        });
        if (saved.outcome !== "set") throw new Error(saved.outcome);
        return saved.binding.id;
      },
      routine: (channelId: string) =>
        createPostgresRoutineStore(db).create(
          routineInput(
            { workspaceId: w.ws, agentId, installationId, sessionId: "" },
            { channelId, name: `routine ${randomUUID().slice(0, 8)}` },
          ),
        ),
    };
  }

  test("what a disconnect touches: a channel and its routines count with the account they use", async () => {
    const w = await world();
    const { service, admin, manager, agentId, id } = w;
    const slack = await inSlack(w, agentId);
    await slack.channel("C0PLAIN");
    await slack.routine("C0PLAIN");
    const own = await slack.channel("C0OWN", true);
    await slack.routine("C0OWN");
    await slack.routine("C0OWN");
    await db.insert(schema.agentMcpServerSettings).values({
      workspaceId: w.ws,
      agentId,
      serverId: id,
      state: "on",
      stateAt: new Date(),
    });
    // The switch does nothing until the agent has an account of its own.
    expect(await service.getImpact(admin, id)).toEqual({
      agents: 1,
      channels: 2,
      routines: 3,
    });
    expect(await service.getAgentImpact(manager, agentId, id)).toEqual({
      agents: 1,
      channels: 0,
      routines: 0,
    });

    await service.putAgentServiceAccount(manager, agentId, id, {
      key: w.google.serviceAccount(ROBOT),
    });
    expect(await service.getImpact(admin, id)).toEqual({
      agents: 1,
      channels: 1,
      routines: 1,
    });
    expect(await service.getAgentImpact(manager, agentId, id)).toEqual({
      agents: 1,
      channels: 1,
      routines: 2,
    });

    // Paused by a guest, the channel is back on the workspace's account.
    await db
      .update(surfaceBindings)
      .set({ agentAccountGuestPausedAt: new Date() })
      .where(eq(surfaceBindings.id, own));
    expect((await service.getImpact(admin, id)).channels).toBe(2);
    expect((await service.getAgentImpact(manager, agentId, id)).routines).toBe(
      0,
    );

    // Once another organization shares it, only while both switches are on.
    const counted = async (sharedTools: boolean, settings: object) => {
      await db
        .update(surfaceBindings)
        .set({ externalShared: true, sharedTools })
        .where(eq(surfaceBindings.id, own));
      await db
        .update(schema.workspaces)
        .set({ settings })
        .where(eq(schema.workspaces.id, w.ws));
      const { channels, routines } = await service.getImpact(admin, id);
      return [channels, routines];
    };
    const on = { shared_channel_tools: true };
    expect(await counted(true, on)).toEqual([2, 3]);
    expect(await counted(false, on)).toEqual([1, 1]);
    expect(await counted(true, {})).toEqual([1, 1]);
    expect(await counted(true, { ...on, shared_channel_calls: false })).toEqual(
      [1, 1],
    );
  });

  const leave = async (
    { ws, admin }: World,
    who: Caller,
    scope: "membership" | "account" = "membership",
    disabled = true,
  ) => {
    const actor = acting(admin);
    const result = await createPostgresMemberStore(db).setAccess({
      decision: allowFor(actor),
      actor: { ...actor, workspaceId: ws },
      userId: idOf(who),
      scope,
      disabled,
      reason: null,
      receiptId: randomUUID(),
    });
    expect(result.outcome).toBe("changed");
  };

  const PERSON = "person@example.com";
  const signIn = { email: PERSON, service_account: false };
  const robot = { email: ROBOT, service_account: true };

  test.each([
    ["membership", "sign-in"],
    ["membership", "service account"],
    ["account", "sign-in"],
    ["account", "service account"],
  ] as const)(
    "once their %s is disabled, what a person connected by %s for the workspace and an agent works on, and their own goes",
    async (scope, way) => {
      const w = await world();
      const { service, google, id, agentId, admin, manager } = w;
      const leaver = await person(db, w.ws, "owner");
      google.put({
        title: "Notes",
        mimeType: "text/plain",
        bytes: new Uint8Array(),
        owner: PERSON,
      });
      if (way === "sign-in") {
        const forAll = await service.startOAuth(leaver, id);
        await service.completeOAuth(
          leaver,
          id,
          google.consent(forAll.authorization_url, PERSON),
        );
        const forAgent = await service.startAgentOAuth(leaver, agentId, id);
        await service.completeAgentOAuth(
          leaver,
          agentId,
          id,
          google.consent(forAgent.authorization_url, PERSON),
        );
      } else {
        const text = google.serviceAccount(ROBOT);
        await service.putServiceAccount(leaver, id, { key: text });
        await service.putAgentServiceAccount(leaver, agentId, id, {
          key: text,
        });
      }
      const own = await service.startPersonalOAuth(leaver, id);
      await service.completePersonalOAuth(
        leaver,
        id,
        google.consent(own.authorization_url, PERSON),
      );
      const personal = `workspace_mcp:${id}:user:${idOf(leaver)}`;
      const held = async (): Promise<string[]> =>
        (
          await db
            .select({ owner: secretValues.ownerRef })
            .from(secretValues)
            .where(like(secretValues.ownerRef, `workspace_mcp:${id}:%`))
        ).map(({ owner }) => owner);
      const before = await held();
      expect(before).toContain(personal);

      await leave(w, leaver, scope);

      expect((await held()).sort()).toEqual(
        before.filter((owner) => owner !== personal).sort(),
      );
      expect(
        await w.connections.get(w.ws, id, {
          kind: "user",
          userId: idOf(leaver) as UserId,
        }),
      ).toMatchObject({ connection: { state: "none" } });
      // Past the hour, so each renews itself without the person.
      w.advance(2 * HOUR);
      await service.refreshTools(admin, id);
      await service.refreshAgentTools(manager, agentId, id);
      const connected = {
        state: "active",
        account: way === "sign-in" ? signIn : robot,
        connected_by: { user_id: idOf(leaver), display_name: "owner" },
      };
      expect((await w.workspaceView()).connection).toMatchObject(connected);
      expect((await w.agentView()).agent_connection).toMatchObject(connected);
      const written = await db
        .select({ actor: receipts.actor })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, w.ws),
            eq(receipts.operation, "connect_workspace_mcp_server"),
          ),
        );
      expect(written).toHaveLength(3);
      for (const { actor } of written) {
        expect(actor).toMatchObject({ actor_user_id: idOf(leaver) });
      }

      // The service closing the account is what stops them, as for anyone's.
      google.revoke(way === "sign-in" ? PERSON : ROBOT);
      w.advance(2 * HOUR);
      expect(await refusalOf(service.refreshTools(admin, id))).toMatch(
        /not_connected/,
      );
      expect((await w.workspaceView()).connection).toMatchObject({
        state: "needs_reauth",
        connected_by: connected.connected_by,
      });
    },
  );

  test("a sign-in under way when its person leaves cannot finish, and the account in its place stays", async () => {
    const w = await world();
    const { service, google, id, agentId, admin, manager } = w;
    const leaver = await person(db, w.ws, "owner");
    const text = google.serviceAccount(ROBOT);
    await service.putServiceAccount(leaver, id, { key: text });
    await service.putAgentServiceAccount(manager, agentId, id, { key: text });
    const forAll = await service.startOAuth(leaver, id);
    const forAgent = await service.startAgentOAuth(leaver, agentId, id);

    await leave(w, leaver);
    // Let back in, they still do not finish what they began before.
    for (const back of [false, true]) {
      if (back) await leave(w, leaver, "membership", false);
      for (const run of [
        service.completeOAuth(
          leaver,
          id,
          google.consent(forAll.authorization_url, PERSON),
        ),
        service.completeAgentOAuth(
          leaver,
          agentId,
          id,
          google.consent(forAgent.authorization_url, PERSON),
        ),
      ]) {
        expect(await refusalOf(run)).toMatch(
          back ? /oauth_state_invalid/ : /^FORBIDDEN:/,
        );
      }
    }
    // The same when they leave and come back while the sign-in is finishing.
    for (const [start, finish] of [
      [
        () => service.startOAuth(leaver, id),
        (answer: ReturnType<typeof google.consent>) =>
          service.completeOAuth(leaver, id, answer),
      ],
      [
        () => service.startAgentOAuth(leaver, agentId, id),
        (answer: ReturnType<typeof google.consent>) =>
          service.completeAgentOAuth(leaver, agentId, id, answer),
      ],
    ] as const) {
      const { authorization_url } = await start();
      let left = 0;
      w.beforeNextRequest(async () => {
        await leave(w, leaver);
        await leave(w, leaver, "membership", false);
        left += 1;
      });
      expect(
        await refusalOf(finish(google.consent(authorization_url, PERSON))),
      ).toMatch(/oauth_state_invalid/);
      expect(left).toBe(1);
    }
    expect(await heldFor(id)).not.toContain("mcp_refresh_token");
    expect(await heldFor(id)).not.toContain("mcp_pkce_verifier");
    w.advance(2 * HOUR);
    await service.refreshTools(admin, id);
    await service.refreshAgentTools(manager, agentId, id);
    expect((await w.workspaceView()).connection.account).toEqual(robot);
    expect((await w.agentView()).agent_connection?.account).toEqual(robot);
  });

  test("another's sign-in under way finishes after the one who connected the account leaves", async () => {
    const w = await world();
    const { service, google, id, admin } = w;
    const leaver = await person(db, w.ws, "owner");
    await service.putServiceAccount(leaver, id, {
      key: google.serviceAccount(ROBOT),
    });
    const { authorization_url } = await service.startOAuth(admin, id);
    await leave(w, leaver);
    const done = await service.completeOAuth(
      admin,
      id,
      google.consent(authorization_url, PERSON),
    );
    expect(done.connection).toMatchObject({
      state: "active",
      connected_by: { user_id: idOf(admin) },
    });
  });

  test("who may change or end what someone who left connected: owners the workspace's, and the agent's managers the agent's", async () => {
    const w = await world();
    const { service, google, id, agentId, admin, manager } = w;
    const leaver = await person(db, w.ws, "owner");
    const text = google.serviceAccount(ROBOT);
    const connect = async (by: Caller) => {
      await service.putServiceAccount(by, id, { key: text });
      await service.putAgentServiceAccount(by, agentId, id, { key: text });
    };
    const otherManager = await person(db, w.ws, "member");
    await agentIn(w.ws, otherManager);
    const plain = await person(db, w.ws, "member");
    await connect(leaver);
    await leave(w, leaver);

    const workspaces = [
      (by: Caller) => service.putServiceAccount(by, id, { key: text }),
      (by: Caller) => service.startOAuth(by, id),
      (by: Caller) => service.disconnect(by, id),
    ];
    const agents = [
      (by: Caller) =>
        service.putAgentServiceAccount(by, agentId, id, { key: text }),
      (by: Caller) => service.startAgentOAuth(by, agentId, id),
      (by: Caller) => service.disconnectAgent(by, agentId, id),
    ];
    // The refused first: an allowed one ends the connection.
    for (const [writes, who, by, allowed] of [
      [workspaces, "the agent's manager", manager, false],
      [workspaces, "another agent's manager", otherManager, false],
      [workspaces, "a member", plain, false],
      [workspaces, "who left", leaver, false],
      [agents, "another agent's manager", otherManager, false],
      [agents, "a member", plain, false],
      [agents, "who left", leaver, false],
      [workspaces, "an owner", admin, true],
      [agents, "an owner", admin, true],
      [agents, "the agent's manager", manager, true],
    ] as const) {
      const answers: string[] = [];
      for (const write of writes) {
        answers.push((await refusalOf(write(by))).split(":")[0] as string);
      }
      const answer = allowed ? "answered" : "FORBIDDEN";
      expect([who, ...answers]).toEqual([who, answer, answer, answer]);
    }
    expect((await w.workspaceView()).connection.state).toBe("none");
    expect((await w.agentView()).agent_connection?.state).toBe("none");
  });

  test("a person's own place takes no service account, as one or as a token", async () => {
    const w = await world();
    const { service, google, id, manager } = w;
    const text = google.serviceAccount(ROBOT);
    expect(
      await refusalOf(
        service.putPersonalBearerToken(manager, id, { token: text }),
      ),
    ).toMatch(/^BAD_REQUEST:/);
    const { private_key_id: keyId, private_key: privateKey } = JSON.parse(text);
    expect(
      await w.connections.setServiceAccount({
        principal: manager,
        actorUserId: idOf(manager),
        workspaceId: w.ws,
        serverId: id,
        subject: { kind: "user", userId: idOf(manager) as UserId },
        key: { email: ROBOT, keyId, privateKey },
        tokens: {
          accessToken: randomUUID(),
          refreshToken: null,
          expiresAt: null,
          scope: null,
        },
      }),
    ).toEqual({ outcome: "layer_off" });
    expect(await heldFor(id)).toEqual(["mcp_client_secret"]);
  });

  /** The world with both accounts connected and a folder each can see. */
  async function foldersWorld() {
    const w = await world();
    const { google, service, manager, agentId, id } = w;
    const { serviceAccount: robot } = google;
    await service.putServiceAccount(w.admin, id, { key: robot(ROBOT) });
    await service.putAgentServiceAccount(manager, agentId, id, {
      key: robot("agent@example.com"),
    });
    const folder = (title: string, more: object = {}) =>
      google.put({
        title,
        mimeType: FOLDER,
        bytes: new Uint8Array(),
        permissions: [{ type: "user", emailAddress: ROBOT }],
        ...more,
      });
    const put = (folderId: string | null, expected: string | null) =>
      service.putDefaultFolder(w.admin, id, {
        folder_id: folderId,
        expected_folder_id: expected,
      });
    const keptId = async () =>
      (await service.getDefaultFolder(w.admin, id)).folder?.id ?? null;
    return { ...w, robot, folder, put, keptId };
  }

  test("the default folder of an account is read and set by who manages that account, and by nobody else", async () => {
    const w = await foldersWorld();
    const { service, id, agentId, admin, manager } = w;
    const folderId = w.folder("Sales");
    const body = { folder_id: folderId, expected_folder_id: null };
    const teammate = await person(db, w.ws, "member");
    await joinFixtureTeam(db, w.ws, idOf(teammate));
    await activateRelease(
      db,
      await makeFixtureRelease(db, { workspaceId: w.ws, agentId }),
    );
    await lowerFixtureTeam(db, w.ws);
    const accounts = {
      workspace: {
        choices: (by: Caller) => service.folderChoices(by, id),
        read: (by: Caller) => service.getDefaultFolder(by, id),
        set: (by: Caller) => service.putDefaultFolder(by, id, body),
      },
      agent: {
        choices: (by: Caller) => service.agentFolderChoices(by, agentId, id),
        read: (by: Caller) => service.getAgentDefaultFolder(by, agentId, id),
        set: (by: Caller) =>
          service.putAgentDefaultFolder(by, agentId, id, body),
      },
    };
    const people = {
      "a workspace owner": admin,
      "the agent's manager": manager,
      "a teammate of the agent": teammate,
      "another member": await person(db, w.ws, "member"),
      "an owner of another workspace": (await world()).admin,
    };
    const may = {
      workspace: ["a workspace owner"],
      agent: ["a workspace owner", "the agent's manager"],
    };
    for (const account of ["workspace", "agent"] as const) {
      const { choices, read, set } = accounts[account];
      for (const [who, by] of Object.entries(people)) {
        const allowed = may[account].includes(who);
        for (const [what, ask] of Object.entries({ choices, read })) {
          const answer = await refusalOf(ask(by));
          expect([account, who, what, answer === "answered"]).toEqual([
            account,
            who,
            what,
            allowed,
          ]);
        }
        if (allowed) continue;
        expect(await refusalOf(set(by))).not.toBe("answered");
      }
      expect((await read(admin)).folder).toBeNull();
      expect((await set(account === "agent" ? manager : admin)).folder).toEqual(
        expect.objectContaining({ id: folderId, name: "Sales" }),
      );
      expect((await read(admin)).folder?.id).toBe(folderId);
    }
    const [receipt] = await db
      .select({ target: receipts.targetRef, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.operation, "set_mcp_default_folder"),
          eq(receipts.ownerId, w.ws),
        ),
      )
      .orderBy(receipts.createdAt);
    expect(receipt?.result).toMatchObject({
      server_id: id,
      before: null,
      after: { id: folderId, name: "Sales" },
    });
  });

  test("a manager who loses the right while Google answers sets no folder", async () => {
    const w = await foldersWorld();
    const { service, id, agentId, manager } = w;
    const folderId = w.folder("Sales");
    w.beforeNextRequest(async () => {
      await db
        .delete(schema.agentAdmins)
        .where(eq(schema.agentAdmins.userId, idOf(manager)));
    });
    expect(
      await refusalOf(
        service.putAgentDefaultFolder(manager, agentId, id, {
          folder_id: folderId,
          expected_folder_id: null,
        }),
      ),
    ).not.toBe("answered");
    expect(
      (await service.getAgentDefaultFolder(w.admin, agentId, id)).folder,
    ).toBeNull();
  });

  test("a folder tells who can open it, and says so when Google does not", async () => {
    const w = await foldersWorld();
    const { service, admin, id, google } = w;
    const open = w.folder("Sales", {
      sharedDriveId: "drive",
      permissions: [
        { type: "user", emailAddress: ROBOT },
        { type: "group", displayName: "Sales team" },
        { type: "domain", displayName: "Example" },
      ],
    });
    const quiet = w.folder("Salaries", { permissions: "refused" });
    w.folder("Read only sales", { canAddChildren: false });
    w.folder("Design");
    const readers = {
      anyone: false,
      domains: ["Example"],
      groups: ["Sales team"],
      people: 1,
    };
    expect(await service.folderChoices(admin, id, "sal")).toEqual({
      folders: [
        {
          id: open,
          name: "Sales",
          shared_drive: true,
          writable: true,
          readers,
        },
        {
          id: quiet,
          name: "Salaries",
          shared_drive: false,
          writable: true,
          readers: null,
        },
      ],
      more: false,
    });
    expect((await w.put(quiet, null)).folder?.readers).toBeNull();
    await w.put(open, quiet);
    expect((await service.getDefaultFolder(admin, id)).folder?.readers).toEqual(
      readers,
    );
    // Its name is the one it was chosen by; the rest is not known.
    google.files.delete(open);
    expect((await service.getDefaultFolder(admin, id)).folder).toEqual({
      id: open,
      name: "Sales",
      shared_drive: null,
      writable: null,
      readers: null,
    });
    w.goDown(true);
    expect((await service.getDefaultFolder(admin, id)).folder?.name).toBe(
      "Sales",
    );
  });

  test("only a folder the account can write to is set, over the one last read", async () => {
    const w = await foldersWorld();
    const [first, second] = [w.folder("One"), w.folder("Two")];
    const file = w.google.put({
      title: "Notes",
      mimeType: "text/plain",
      bytes: new Uint8Array(),
    });
    for (const [folderId, answer] of [
      [randomUUID(), "BAD_REQUEST:folder_unread"],
      [file, "BAD_REQUEST:folder_unread"],
      [
        w.folder("Theirs", { canAddChildren: false }),
        "BAD_REQUEST:folder_unusable",
      ],
      [w.folder("Gone", { trashed: true }), "BAD_REQUEST:folder_unusable"],
    ] as const) {
      expect(await refusalOf(w.put(folderId, null))).toBe(answer);
    }
    expect(await w.keptId()).toBeNull();
    expect((await w.put(first, null)).receipt_id).not.toBeNull();
    expect((await w.put(first, first)).receipt_id).toBeNull();
    expect(await refusalOf(w.put(second, null))).toBe("VERSION_MISMATCH:");
    expect(await w.keptId()).toBe(first);
    expect((await w.put(null, first)).folder).toBeNull();
    expect(await w.keptId()).toBeNull();
  });

  test("the folder stays with its account: another account or a disconnect takes it out, the same account again does not", async () => {
    const w = await foldersWorld();
    const { service, admin, google, id } = w;
    for (const owner of ["team@example.com", "other@example.com"]) {
      google.put({
        title: "Notes",
        mimeType: "text/plain",
        bytes: new Uint8Array(),
        owner,
      });
    }
    const folderId = w.folder("Sales");
    await w.put(folderId, null);
    await service.putServiceAccount(admin, id, { key: w.robot(ROBOT) });
    expect(await w.keptId()).toBe(folderId);
    await w.signIn("team@example.com");
    expect(await w.keptId()).toBeNull();
    await w.put(folderId, null);
    await w.signIn("team@example.com");
    expect(await w.keptId()).toBe(folderId);
    await w.signIn("other@example.com");
    expect(await w.keptId()).toBeNull();
    await w.put(folderId, null);
    await service.disconnect(admin, id);
    expect(await w.keptId()).toBeNull();
    // Read with the account before, so not set on the one after.
    await w.signIn("team@example.com");
    w.beforeNextRequest(async () => {
      await w.signIn("other@example.com");
    });
    expect(await refusalOf(w.put(folderId, null))).toBe(
      "BAD_REQUEST:connection_changed",
    );
    expect(await w.keptId()).toBeNull();
  });

  test("the folder stays only where the account is known to be the same", async () => {
    const [bot, other] = ["bot@example.com", "other@example.com"];
    for (const [owners, after, kept] of [
      [[], other, false],
      [[bot], other, false],
      [[other], other, false],
      [[bot, other], other, false],
      // It owns no file, so Google does not say whose it is.
      [[], bot, false],
      [[bot], bot, true],
    ] as const) {
      const w = await foldersWorld();
      for (const owner of owners) {
        w.google.put({
          title: "Notes",
          mimeType: "text/plain",
          bytes: new Uint8Array(),
          owner,
        });
      }
      await w.signIn(bot);
      const folderId = w.folder("Sales");
      await w.put(folderId, null);
      await w.signIn(after);
      expect([owners, after, (await w.keptId()) === folderId]).toEqual([
        owners,
        after,
        kept,
      ]);
    }
  });

  test("an account kept for a connection since replaced says nothing", async () => {
    const w = await world();
    await w.service.putServiceAccount(w.admin, w.id, {
      key: w.google.serviceAccount(ROBOT),
    });
    // As a release before the column connects again: it moves the generation
    // and leaves the column.
    const [row] = await db
      .select({ generation: workspaceMcpConnections.generation })
      .from(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, w.id));
    await db
      .update(workspaceMcpConnections)
      .set({ generation: (row?.generation ?? 0) + 1 })
      .where(eq(workspaceMcpConnections.serverId, w.id));
    expect((await w.workspaceView()).connection.account).toBeUndefined();
  });
});
