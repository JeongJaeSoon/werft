import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentId,
  DEFAULT_SURFACE_CEILING,
  GOOGLE_DRIVE_MCP,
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
import { eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createPostgresAgentIdentityStore } from "../../access-control/agent-identities.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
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
import { idOf, person } from "../../testing/people.ts";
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
    const http = async ({
      url,
      method,
      headers,
      body,
    }: OutboundRequest): Promise<OutboundResponse> => {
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
