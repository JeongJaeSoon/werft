import { describe, expect, test } from "bun:test";
import {
  scopesForRole,
  type WorkspaceRole,
  workspaceMcpServerListSchema,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import { SessionServiceError } from "../../access-control/service-errors.ts";
import {
  FAKE_ISSUER,
  FAKE_MCP_URL,
  type FakeRemoteOptions,
  fakeRemote,
  memoryWorkspaceMcpStore,
} from "../../testing/workspace-mcp-fakes.ts";
import {
  WORKSPACE_MCP_WORKSPACE,
  workspaceMcpAcceptedAuthKinds,
} from "../ports/workspace-mcp-store.ts";
import { createWorkspaceMcpService } from "./service.ts";

const WORKSPACE = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const fakeToken = () => `fake-static-${crypto.randomUUID()}`;

function user(id: string, role: WorkspaceRole): Caller {
  return callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
}
const admin = user(ADMIN, "owner");
const member = user(MEMBER, "member");
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: ADMIN },
);

function setup(remoteOptions: FakeRemoteOptions = {}) {
  const remote = fakeRemote(remoteOptions);
  const memory = memoryWorkspaceMcpStore({ [ADMIN]: "Owner" });
  const warnings: { message: string; fields: unknown }[] = [];
  const service = createWorkspaceMcpService({
    authorization: createAuthorizationPolicy(),
    store: memory.store,
    tokenRevocations: memory.tokenRevocations,
    secretStoreOn: true,
    remote: { http: remote.http, allowsUrl: remote.allowsUrl },
    serverUrlProblem: () => null,
    serverNetwork: async () => ({ network: "public" }),
    redirectUriFor: (id) => `https://console.example.com/mcp/${id}/callback`,
    logger: { warn: (message, fields) => warnings.push({ message, fields }) },
  });
  const credential = (serverId: string) =>
    service.credentialFor(WORKSPACE, serverId, WORKSPACE_MCP_WORKSPACE);
  /** Signs the workspace in with OAuth: start, then the callback. */
  const signIn = async (serverId: string) => {
    const started = await service.startOAuth(admin, serverId);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    return service.completeOAuth(admin, serverId, {
      code: "example-code",
      state,
      iss: FAKE_ISSUER,
    });
  };
  return { service, remote, memory, warnings, credential, signIn };
}

/** The refusal's code, reason and details, or a throw when it answered. */
async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      const details = error.details as Record<string, unknown> | null;
      return { code: error.code, reason: details?.reason_code, details };
    }
    throw error;
  }
  throw new Error("answered normally");
}

/** A server that takes a token and an OAuth sign-in, the workspace on the token. */
async function both(context: ReturnType<typeof setup>, token: string) {
  return context.service.create(admin, {
    name: "tracker",
    url: FAKE_MCP_URL,
    auth_kind: "bearer",
    token,
    accepted_auth_kinds: ["bearer", "oauth"],
  });
}

describe("the kinds of sign-in a workspace MCP server takes", () => {
  test("a token server registered to take OAuth too keeps the metadata, and its answer passes the response schema", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await both(context, token);
    expect(created).toMatchObject({
      auth_kind: "bearer",
      accepted_auth_kinds: ["bearer", "oauth"],
      oauth: { issuer: FAKE_ISSUER },
      bearer: { last4: token.slice(-4) },
      connection: { state: "active" },
    });
    // Where a client registered by hand sends the browser back.
    expect(created.redirect_uri).toContain(created.id);
    expect(created.tools.map((tool) => tool.name)).toEqual(["search_issues"]);
    expect(await context.credential(created.id)).toEqual({
      kind: "bearer",
      token,
    });
    const listed = await context.service.list(admin);
    expect(workspaceMcpServerListSchema.parse(listed)).toEqual(listed);
    expect(JSON.stringify(listed)).not.toContain(token);
  });

  test("a server left to its own kind answers that kind alone", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const tokenServer = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token,
    });
    const signInServer = await context.service.create(admin, {
      name: "issues",
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    const open = await context.service.create(admin, {
      name: "wiki",
      url: FAKE_MCP_URL,
      auth_kind: "none",
    });
    expect(tokenServer).toMatchObject({
      accepted_auth_kinds: ["bearer"],
      oauth: null,
      redirect_uri: null,
    });
    expect(signInServer.accepted_auth_kinds).toEqual(["oauth"]);
    expect(signInServer.redirect_uri).not.toBeNull();
    expect(open).toMatchObject({ accepted_auth_kinds: [], redirect_uri: null });
  });

  test("kinds that leave out the server's own, or OAuth on a server that publishes none, register nothing", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    expect(
      await refusal(
        context.service.create(admin, {
          name: "tracker",
          url: FAKE_MCP_URL,
          auth_kind: "bearer",
          token,
          accepted_auth_kinds: ["oauth"],
        }),
      ),
    ).toMatchObject({
      code: "BAD_REQUEST",
      reason: "accepted_auth_kinds_invalid",
    });
    const plain = setup({ oauth: false, accepted: [token] });
    expect(
      await refusal(
        plain.service.create(admin, {
          name: "tracker",
          url: FAKE_MCP_URL,
          auth_kind: "bearer",
          token,
          accepted_auth_kinds: ["bearer", "oauth"],
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "oauth_unavailable" });
    for (const each of [context, plain]) {
      expect((await each.service.list(admin)).items).toEqual([]);
    }
  });

  test("signing the workspace in where it had a token moves the server to OAuth and drops the token", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await both(context, token);
    const server = await context.signIn(created.id);
    expect(server).toMatchObject({
      auth_kind: "oauth",
      accepted_auth_kinds: ["bearer", "oauth"],
      bearer: null,
      connection: { state: "active", granted_scope: "read:issues" },
    });
    expect(context.memory.stored(created.id)?.bearer).toBeNull();
    expect(await context.credential(created.id)).toMatchObject({
      kind: "oauth",
      accessToken: "fake-access-1",
    });
  });

  test("a token put in where the workspace signed in moves the server to the token and revokes the sign-in", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["bearer", "oauth"],
    });
    await context.signIn(created.id);
    const server = await context.service.putBearerToken(admin, created.id, {
      token,
    });
    expect(server).toMatchObject({
      auth_kind: "bearer",
      bearer: { last4: token.slice(-4) },
      connection: { state: "active", granted_scope: null },
    });
    expect(context.remote.revoked).toEqual(["fake-refresh-1"]);
    expect(context.warnings).toEqual([]);
    expect(context.memory.stored(created.id)).toMatchObject({
      access: null,
      refresh: null,
    });
    expect(await context.credential(created.id)).toEqual({
      kind: "bearer",
      token,
    });
  });

  test("a revocation the authorization server does not take is logged, and the new token stands", async () => {
    const token = fakeToken();
    const context = setup({
      accepted: [token],
      // No such route: the revocation answers 404.
      metadata: { revocation_endpoint: `${FAKE_ISSUER}/gone` },
    });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      accepted_auth_kinds: ["bearer", "oauth"],
    });
    await context.signIn(created.id);
    const server = await context.service.putBearerToken(admin, created.id, {
      token,
    });
    expect(server).toMatchObject({
      auth_kind: "bearer",
      connection: { state: "active" },
    });
    expect(context.remote.revoked).toEqual([]);
    expect(context.warnings).toEqual([
      {
        message: "A workspace MCP token was not revoked",
        fields: { server_id: created.id },
      },
    ]);
    expect(await context.credential(created.id)).toEqual({
      kind: "bearer",
      token,
    });
  });

  test("a kind the server does not take is refused: a token on a sign-in server, a sign-in or a client on a token server", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const signInOnly = await context.service.create(admin, {
      name: "issues",
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
    });
    expect(
      await refusal(
        context.service.putBearerToken(admin, signInOnly.id, { token }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "not_bearer" });
    expect(context.memory.stored(signInOnly.id)?.bearer).toBeNull();

    // Took both once, so it still holds the metadata a sign-in would use.
    const created = await both(context, token);
    await context.service.putAcceptedAuthKinds(admin, created.id, {
      accepted_auth_kinds: ["bearer"],
      expected_accepted_auth_kinds: ["bearer", "oauth"],
    });
    expect(
      await refusal(context.service.startOAuth(admin, created.id)),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "not_oauth" });
    expect(
      await refusal(
        context.service.putOAuthClient(admin, created.id, {
          client_id: "console-client",
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "not_oauth" });
    expect(context.memory.stored(created.id)?.flow).toBeNull();
    expect(await context.credential(created.id)).toEqual({
      kind: "bearer",
      token,
    });
  });

  test("a token server starts to take OAuth with the metadata read then; when none can be read it takes what it took", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token,
    });
    const saved = await context.service.putAcceptedAuthKinds(
      admin,
      created.id,
      {
        accepted_auth_kinds: ["oauth", "bearer"],
        expected_accepted_auth_kinds: ["bearer"],
      },
    );
    expect(saved.receipt_id).not.toBeNull();
    expect(saved.disconnected).toBe(0);
    expect(saved.server).toMatchObject({
      auth_kind: "bearer",
      accepted_auth_kinds: ["bearer", "oauth"],
      oauth: { issuer: FAKE_ISSUER },
      connection: { state: "active" },
    });
    const again = await context.service.putAcceptedAuthKinds(
      admin,
      created.id,
      {
        accepted_auth_kinds: ["bearer", "oauth"],
        expected_accepted_auth_kinds: ["oauth", "bearer"],
      },
    );
    expect(again.receipt_id).toBeNull();

    const plain = setup({ oauth: false, accepted: [token] });
    const other = await plain.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token,
    });
    expect(
      await refusal(
        plain.service.putAcceptedAuthKinds(admin, other.id, {
          accepted_auth_kinds: ["bearer", "oauth"],
          expected_accepted_auth_kinds: ["bearer"],
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "oauth_unavailable" });
    const [kept] = (await plain.service.list(admin)).items;
    expect(kept).toMatchObject({
      accepted_auth_kinds: ["bearer"],
      oauth: null,
      connection: { state: "active" },
    });
  });

  test("taking out the kind the workspace is connected with asks first, then disconnects it, moves the server and revokes a sign-in", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await both(context, token);
    await context.signIn(created.id);

    expect(
      await refusal(
        context.service.putAcceptedAuthKinds(admin, created.id, {
          accepted_auth_kinds: ["bearer"],
          expected_accepted_auth_kinds: ["bearer", "oauth"],
        }),
      ),
    ).toMatchObject({
      code: "BAD_REQUEST",
      reason: "connections_would_disconnect",
      details: { connections: 1 },
    });
    // Asked only: still signed in.
    expect(await context.credential(created.id)).toMatchObject({
      kind: "oauth",
    });
    expect(context.remote.revoked).toEqual([]);

    const saved = await context.service.putAcceptedAuthKinds(
      admin,
      created.id,
      {
        accepted_auth_kinds: ["bearer"],
        expected_accepted_auth_kinds: ["bearer", "oauth"],
        acknowledge_disconnects: true,
      },
    );
    expect(saved.disconnected).toBe(1);
    expect(saved.server).toMatchObject({
      auth_kind: "bearer",
      accepted_auth_kinds: ["bearer"],
      redirect_uri: null,
      connection: { state: "none" },
    });
    expect(context.remote.revoked).toEqual(["fake-refresh-1"]);
    expect(await context.credential(created.id)).toBeNull();
  });

  test("only a manager signed in to the console sets the kinds, and a server that takes no credential has none to set", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await both(context, token);
    const body = {
      accepted_auth_kinds: ["bearer" as const],
      expected_accepted_auth_kinds: ["bearer" as const, "oauth" as const],
    };
    for (const caller of [member, adminKey]) {
      expect(
        await refusal(
          context.service.putAcceptedAuthKinds(caller, created.id, body),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await context.service.list(admin)).items[0]).toMatchObject({
      accepted_auth_kinds: ["bearer", "oauth"],
    });
    const open = await context.service.create(admin, {
      name: "wiki",
      url: FAKE_MCP_URL,
      auth_kind: "none",
    });
    expect(
      await refusal(context.service.putAcceptedAuthKinds(admin, open.id, body)),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "no_credential" });
    expect(
      await refusal(
        context.service.putConnectionLayers(admin, open.id, {
          connection_layers: ["user"],
          expected_connection_layers: ["workspace", "agent", "user"],
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "no_credential" });
  });

  test("a manager turns layers off once the disconnection is acknowledged, on a token-only server too; no one else does", async () => {
    const token = fakeToken();
    const context = setup({ oauth: false, accepted: [token] });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token,
    });
    expect(created.connection_layers).toEqual(["workspace", "agent", "user"]);
    const body = {
      connection_layers: ["agent" as const, "user" as const],
      expected_connection_layers: created.connection_layers ?? [],
    };
    for (const caller of [member, adminKey]) {
      expect(
        await refusal(
          context.service.putConnectionLayers(caller, created.id, body),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(
      await refusal(
        context.service.putConnectionLayers(admin, created.id, body),
      ),
    ).toMatchObject({
      reason: "connections_would_disconnect",
      details: { connections: 1 },
    });
    expect(await context.credential(created.id)).not.toBeNull();
    const saved = await context.service.putConnectionLayers(admin, created.id, {
      ...body,
      acknowledge_disconnects: true,
    });
    expect(saved).toMatchObject({
      disconnected: 1,
      server: {
        connection_layers: ["agent", "user"],
        connection: { state: "none" },
      },
    });
    expect(await context.credential(created.id)).toBeNull();
    expect(
      await refusal(
        context.service.putBearerToken(admin, created.id, { token }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "layer_off" });
  });

  test("a server with the workspace layer off registers with no workspace token, on either kind", async () => {
    const context = setup({ accepted: [fakeToken()] });
    const layers = { connection_layers: ["agent" as const] };
    const tokenServer = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      ...layers,
    });
    const oauthServer = await context.service.create(admin, {
      name: "wiki",
      url: FAKE_MCP_URL,
      auth_kind: "oauth",
      ...layers,
    });
    for (const created of [tokenServer, oauthServer]) {
      expect(created).toMatchObject({
        connection_layers: ["agent"],
        connection: { state: "none" },
      });
    }
    expect(
      await refusal(context.service.startOAuth(admin, oauthServer.id)),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "layer_off" });
  });

  test("the kinds a row takes: as stored, its own kind when none is stored, and none when its own kind is a later release's", () => {
    expect(workspaceMcpAcceptedAuthKinds("oauth", null)).toEqual(["oauth"]);
    expect(workspaceMcpAcceptedAuthKinds("bearer", null)).toEqual(["bearer"]);
    expect(workspaceMcpAcceptedAuthKinds("none", null)).toEqual([]);
    expect(
      workspaceMcpAcceptedAuthKinds("bearer", ["bearer", "oauth"]),
    ).toEqual(["bearer", "oauth"]);
    // A kind this release does not know beside one it does.
    expect(workspaceMcpAcceptedAuthKinds("bearer", ["bearer", "mtls"])).toEqual(
      ["bearer"],
    );
    expect(workspaceMcpAcceptedAuthKinds("mtls", ["bearer", "mtls"])).toEqual(
      [],
    );
  });

  test("a server whose own kind a later release stored takes no token, sign-in or change of kinds here, whatever kinds it names", async () => {
    const token = fakeToken();
    const context = setup({ accepted: [token] });
    const created = await both(context, token);
    const stored = context.memory.stored(created.id);
    if (!stored) throw new Error("the server is not stored");
    stored.record.authKind = "mtls";

    const [listed] = (await context.service.list(admin)).items;
    expect(listed).toMatchObject({
      auth_kind: "mtls",
      accepted_auth_kinds: [],
      redirect_uri: null,
    });
    expect(
      await refusal(
        context.service.putBearerToken(admin, created.id, {
          token: fakeToken(),
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "not_bearer" });
    expect(
      await refusal(context.service.startOAuth(admin, created.id)),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "not_oauth" });
    expect(
      await refusal(
        context.service.putAcceptedAuthKinds(admin, created.id, {
          accepted_auth_kinds: ["bearer"],
          expected_accepted_auth_kinds: [],
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST", reason: "auth_kind_unsupported" });
    // As the later release left it.
    expect(stored.record.authKind).toBe("mtls");
    expect(stored.accepted).toEqual(["bearer", "oauth"]);
    expect(stored.bearer).toBe(token);
    expect(await context.credential(created.id)).toBeNull();
  });
});
