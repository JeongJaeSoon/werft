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
import { OutboundRefusedError } from "../../ports/outbound-http.ts";
import {
  FAKE_ISSUER,
  FAKE_MCP_URL,
  type FakeRemoteOptions,
  fakeRemote,
  memoryWorkspaceMcpStore,
} from "../../testing/workspace-mcp-fakes.ts";
import {
  type OutboundRequest,
  WORKSPACE_MCP_WORKSPACE,
} from "../ports/workspace-mcp-store.ts";
import type { WorkspaceMcpRemoteDeps } from "./remote.ts";
import { createWorkspaceMcpService } from "./service.ts";
import { orderSessionExtensions } from "./session-extension-order.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const OWNER = "019a0000-0000-7000-8000-0000000000a1";
const ADMIN = "019a0000-0000-7000-8000-0000000000a2";
const MEMBER = "019a0000-0000-7000-8000-0000000000a3";
const KEY = "019a0000-0000-7000-8000-0000000000e1";
const FAKE_TOKEN = "example-token-not-real";

function user(id: string, role: WorkspaceRole): Caller {
  return callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
}
const owner = user(OWNER, "owner");
const admin = user(ADMIN, "owner");
const member = user(MEMBER, "member");
const keyOf = (creatorId: string, role: WorkspaceRole) =>
  callerFor(
    {
      kind: "api_key",
      id: KEY,
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: [...scopesForRole(role)],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId },
  );
const ownerKey = keyOf(OWNER, "owner");
const memberKey = keyOf(MEMBER, "member");

function setup(
  options: {
    remote?: FakeRemoteOptions;
    secretStoreOn?: boolean;
    redirect?: boolean;
    urlProblem?: string | null;
    addressProblem?:
      | "address_not_allowed"
      | "unreachable"
      | "installation_hosts_unavailable"
      | "installation_hosts_pending"
      | null;
    /** Why the hosts cannot be told, beside that problem. */
    addressCause?:
      | "database_function_refused"
      | "database_addresses_unreadable";
    /** What a URL that resolves is judged; public unless set. */
    network?: "public" | "private";
    /** Requests a private server's own origin is sent under. */
    privateRemote?: WorkspaceMcpRemoteDeps;
    publicRemote?: WorkspaceMcpRemoteDeps;
    /** Runs before each outbound request reaches the fake, to change things mid-call. */
    beforeSend?: (request: OutboundRequest) => Promise<void> | void;
  } = {},
) {
  let clock = new Date("2026-11-15T00:00:00.000Z");
  let ids = 0;
  const remote = fakeRemote(options.remote);
  const addressAsked: string[] = [];
  const memory = memoryWorkspaceMcpStore(
    { [ADMIN]: "Owner", [OWNER]: "Owner" },
    () => clock,
  );
  const decided: string[] = [];
  const service = createWorkspaceMcpService({
    authorization: createAuthorizationPolicy({
      decisions: {
        record: async ({ decision }) => void decided.push(decision.outcome),
      },
    }),
    store: memory.store,
    tokenRevocations: memory.tokenRevocations,
    secretStoreOn: options.secretStoreOn ?? true,
    remote: {
      http: async (request) => {
        await options.beforeSend?.(request);
        return remote.http(request);
      },
      allowsUrl: remote.allowsUrl,
    },
    serverUrlProblem: () => options.urlProblem ?? null,
    serverNetwork: async (url) => {
      addressAsked.push(url);
      const problem = options.addressProblem ?? null;
      if (problem === null) return { network: options.network ?? "public" };
      return options.addressCause === undefined
        ? { problem }
        : { problem, cause: options.addressCause };
    },
    ...(options.privateRemote === undefined
      ? {}
      : { privateRemote: options.privateRemote }),
    ...(options.publicRemote === undefined
      ? {}
      : { publicRemote: options.publicRemote }),
    redirectUriFor: (id) =>
      options.redirect === false
        ? null
        : `https://console.example.com/settings/workspace/mcp-servers/${id}/callback`,
    now: () => clock,
    newId: () => {
      ids += 1;
      return `019a0000-0000-7000-8000-${String(ids).padStart(12, "0")}`;
    },
  });
  return {
    service,
    remote,
    memory,
    addressAsked,
    /** The outcomes the audit log keeps, one for each row. */
    decided,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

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

const oauthBody = {
  name: "tracker",
  url: FAKE_MCP_URL,
  auth_kind: "oauth" as const,
};

/** Registers an OAuth server and runs start → callback; returns the start answer's URL. */
async function connected(context: ReturnType<typeof setup>, caller = admin) {
  const created = await context.service.create(caller, oauthBody);
  const started = await context.service.startOAuth(caller, created.id);
  const url = new URL(started.authorization_url);
  const state = url.searchParams.get("state") ?? "";
  const server = await context.service.completeOAuth(caller, created.id, {
    code: "example-code",
    state,
    iss: FAKE_ISSUER,
  });
  return { created, url, state, server };
}

describe("who may change workspace MCP servers", () => {
  test("a member and a member's key neither list nor register; a key never registers", async () => {
    const { service } = setup();
    expect((await service.list(admin)).items).toEqual([]);
    for (const caller of [member, memberKey]) {
      expect(await refusal(service.list(caller))).toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(await refusal(service.discover(member, FAKE_MCP_URL))).toMatchObject(
      {
        code: "FORBIDDEN",
      },
    );
    expect(await refusal(service.create(ownerKey, oauthBody))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  test("a manager sets a server's default install; a member, a key and a closed secret store are refused and change nothing", async () => {
    const { service, memory } = setup();
    const created = await service.create(admin, oauthBody);
    expect(
      await service.putDefaultInstall(admin, created.id, {
        default_install: false,
      }),
    ).toMatchObject({
      server: { id: created.id, default_install: false },
      receipt_id: expect.any(String),
    });
    for (const caller of [member, ownerKey]) {
      expect(
        await refusal(
          service.putDefaultInstall(caller, created.id, {
            default_install: true,
          }),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(memory.stored(created.id)?.record.defaultInstall).toBe(false);
    const closed = setup({ secretStoreOn: false });
    expect(
      await refusal(
        closed.service.putDefaultInstall(admin, created.id, {
          default_install: true,
        }),
      ),
    ).toMatchObject({ code: "BACKEND_UNAVAILABLE" });
  });

  test("an agent's connection is changed from a console session only, and not without the secret store", async () => {
    const agent = crypto.randomUUID();
    const runs = (context: ReturnType<typeof setup>, caller: Caller) => [
      context.service.putAgentBearerToken(caller, agent, KEY, {
        token: crypto.randomUUID(),
      }),
      context.service.startAgentOAuth(caller, agent, KEY),
      context.service.completeAgentOAuth(caller, agent, KEY, {
        code: "example-code",
        state: crypto.randomUUID(),
      }),
      context.service.disconnectAgent(caller, agent, KEY),
    ];
    const ownerOverApi = callerFor(
      userPrincipal(OWNER, WORKSPACE, "owner"),
      { kind: "api" },
      crypto.randomUUID(),
    );
    for (const run of runs(setup(), ownerOverApi)) {
      expect(await refusal(run)).toEqual({
        code: "FORBIDDEN",
        reason: "web_session_required",
      });
    }
    for (const run of runs(setup({ secretStoreOn: false }), owner)) {
      expect(await refusal(run)).toEqual({
        code: "BACKEND_UNAVAILABLE",
        reason: "secret_store_off",
      });
    }
  });

  test("without the secret store nothing can be registered", async () => {
    const { service } = setup({ secretStoreOn: false });
    expect(await refusal(service.create(admin, oauthBody))).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
    });
  });

  test("a URL the installation refuses, one with a user name and a reserved name", async () => {
    expect(
      await refusal(
        setup({ urlProblem: "host_not_allowed" }).service.create(
          admin,
          oauthBody,
        ),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "host_not_allowed" });
    const { service, remote } = setup();
    expect(
      await refusal(
        service.create(admin, {
          ...oauthBody,
          url: "https://u:p@mcp.example.com/v1/mcp",
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "url_invalid" });
    for (const name of ["github", "browser", "memory", "werft"]) {
      expect(
        await refusal(service.create(admin, { ...oauthBody, name })),
      ).toEqual({
        code: "BAD_REQUEST",
        reason: "name_reserved",
      });
    }
    expect(remote.requests).toHaveLength(0);
    for (const name of ["github_", "werft_"]) {
      const created = await service.create(admin, { ...oauthBody, name });
      expect(created.name).toBe(name);
    }
  });
});

describe("OAuth", () => {
  test("discovery reads the challenge, the resource and the authorization server", async () => {
    const { service } = setup();
    expect(await service.discover(admin, FAKE_MCP_URL)).toEqual({
      url: FAKE_MCP_URL,
      oauth: {
        issuer: FAKE_ISSUER,
        scopes_supported: ["read:issues", "write:issues"],
        default_scope: "read:issues",
        dcr_supported: true,
      },
    });
  });

  test("start registers a client by DCR and sends the browser with PKCE and the resource", async () => {
    const context = setup();
    const created = await context.service.create(admin, oauthBody);
    expect(created.connection.state).toBe("none");
    const started = await context.service.startOAuth(admin, created.id);
    const url = new URL(started.authorization_url);
    expect(url.origin + url.pathname).toBe(`${FAKE_ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "fake-dcr-client",
      redirect_uri: `https://console.example.com/settings/workspace/mcp-servers/${created.id}/callback`,
      code_challenge_method: "S256",
      resource: FAKE_MCP_URL,
      scope: "read:issues",
    });
    expect(started.expires_at).toBe("2026-11-15T00:10:00.000Z");
    const registration = context.remote.requests.find((r) =>
      r.url.endsWith("/register"),
    );
    expect(JSON.parse(registration?.body ?? "{}")).toMatchObject({
      redirect_uris: [url.searchParams.get("redirect_uri")],
      token_endpoint_auth_method: "none",
    });
  });

  test("the callback stores the tokens under the person who signed in and reads the tools", async () => {
    const context = setup();
    const { server, url } = await connected(context);
    expect(server.connection).toMatchObject({
      state: "active",
      connected_by: { user_id: ADMIN, display_name: "Owner" },
      granted_scope: "read:issues",
    });
    expect(server.tools).toEqual([
      {
        name: "search_issues",
        description: "Find issues",
        read_only: false,
        choice: null,
        allowed: false,
      },
    ]);
    expect(server.tool_default).toBe("read_only");
    const exchange = context.remote.requests.find(
      (r) => r.url.endsWith("/token") && r.body?.includes("authorization_code"),
    );
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(form.get("resource")).toBe(FAKE_MCP_URL);
    expect(form.get("redirect_uri")).toBe(url.searchParams.get("redirect_uri"));
    expect(JSON.stringify(server)).not.toContain("fake-access-");
    expect(JSON.stringify(server)).not.toContain("fake-refresh-");
  });

  test("a callback that is not the flow in progress stores nothing", async () => {
    const context = setup();
    const created = await context.service.create(admin, oauthBody);
    const started = await context.service.startOAuth(admin, created.id);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    const complete = (caller: Caller, body: { state: string; iss?: string }) =>
      refusal(
        context.service.completeOAuth(caller, created.id, {
          code: "example-code",
          ...body,
        }),
      );
    expect(
      await complete(admin, { state: "not-the-state", iss: FAKE_ISSUER }),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "oauth_state_invalid",
    });
    expect(await complete(owner, { state, iss: FAKE_ISSUER })).toEqual({
      code: "FORBIDDEN",
      reason: "oauth_flow_other_user",
    });
    expect(
      await complete(admin, { state, iss: "https://other.example.com" }),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "issuer_mismatch",
    });
    // The server says it sends `iss`, so a callback without one is refused.
    expect(await complete(admin, { state })).toEqual({
      code: "BAD_REQUEST",
      reason: "issuer_mismatch",
    });
    context.advance(10 * 60 * 1000);
    expect(await complete(admin, { state, iss: FAKE_ISSUER })).toEqual({
      code: "BAD_REQUEST",
      reason: "oauth_flow_expired",
    });
    expect(context.remote.requests.some((r) => r.url.endsWith("/token"))).toBe(
      false,
    );
    expect((await context.service.list(admin)).items[0]?.connection.state).toBe(
      "none",
    );
  });

  test("a callback whose issuer differs by the trailing slash alone connects", async () => {
    const context = setup();
    const created = await context.service.create(admin, oauthBody);
    const started = await context.service.startOAuth(admin, created.id);
    const server = await context.service.completeOAuth(admin, created.id, {
      code: "example-code",
      state: new URL(started.authorization_url).searchParams.get("state") ?? "",
      iss: `${FAKE_ISSUER}/`,
    });
    expect(server.connection.state).toBe("active");
  });

  test("a grant wider than asked for is revoked and not stored", async () => {
    const context = setup({
      remote: {
        token: () => ({
          status: 200,
          json: {
            access_token: "fake-wide",
            token_type: "Bearer",
            refresh_token: "fake-wide-refresh",
            scope: "read:issues owner",
          },
        }),
      },
    });
    expect(await refusal(connected(context))).toEqual({
      code: "BAD_REQUEST",
      reason: "scope_widened",
    });
    expect(context.remote.revoked).toEqual(["fake-wide-refresh"]);
    expect(
      context.memory.stored(`019a0000-0000-7000-8000-000000000001`)?.access,
    ).toBeNull();
  });

  test("a token endpoint that sends the code back is refused without its body", async () => {
    const context = setup({
      remote: {
        token: (form) => ({
          status: 400,
          json: { error: "invalid_grant", echo: form.get("code") },
        }),
      },
    });
    expect(await refusal(connected(context))).toEqual({
      code: "BAD_REQUEST",
      reason: "credential_reflected",
    });
  });

  test("a refused code keeps the OAuth error code only", async () => {
    const context = setup({
      remote: {
        token: () => ({ status: 400, json: { error: "invalid_grant" } }),
      },
    });
    const created = await context.service.create(admin, oauthBody);
    const started = await context.service.startOAuth(admin, created.id);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    try {
      await context.service.completeOAuth(admin, created.id, {
        code: "example-code",
        state,
        iss: FAKE_ISSUER,
      });
      throw new Error("answered normally");
    } catch (error) {
      expect(error).toBeInstanceOf(SessionServiceError);
      expect((error as SessionServiceError).details).toEqual({
        reason_code: "token_rejected",
        oauth_error: "invalid_grant",
      });
    }
  });

  test("start needs the console origin, and a client when the server has no DCR", async () => {
    const noOrigin = setup({ redirect: false });
    const created = await noOrigin.service.create(admin, oauthBody);
    expect(
      await refusal(noOrigin.service.startOAuth(admin, created.id)),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      reason: "console_origin_unset",
    });
    const noDcr = setup({
      remote: { metadata: { registration_endpoint: undefined } },
    });
    const manual = await noDcr.service.create(admin, oauthBody);
    expect(manual.oauth?.dcr_supported).toBe(false);
    expect(await refusal(noDcr.service.startOAuth(admin, manual.id))).toEqual({
      code: "BAD_REQUEST",
      reason: "client_registration_required",
    });
    const set = await noDcr.service.putOAuthClient(admin, manual.id, {
      client_id: "hand-made",
    });
    expect(set.oauth).toMatchObject({
      client_registration: "manual",
      client_id: "hand-made",
    });
    const started = await noDcr.service.startOAuth(admin, manual.id);
    expect(
      new URL(started.authorization_url).searchParams.get("client_id"),
    ).toBe("hand-made");
  });

  test("a client that lands while DCR runs is kept, and the start asks again", async () => {
    let serverId = "";
    const context = setup({
      beforeSend: async (request) => {
        if (!request.url.endsWith("/register")) return;
        await context.service.putOAuthClient(owner, serverId, {
          client_id: "hand-made",
        });
      },
    });
    const created = await context.service.create(admin, oauthBody);
    serverId = created.id;
    expect(
      await refusal(context.service.startOAuth(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "connection_changed" });
    expect((await context.service.list(admin)).items[0]?.oauth).toMatchObject({
      client_registration: "manual",
      client_id: "hand-made",
    });
  });

  test("an exchange that runs past the sign-in's expiry stores nothing and revokes what came", async () => {
    const context = setup({
      beforeSend: (request) => {
        if (
          request.url.endsWith("/token") &&
          request.body?.includes("authorization_code")
        ) {
          context.advance(10 * 60 * 1000);
        }
      },
    });
    expect(await refusal(connected(context))).toEqual({
      code: "BAD_REQUEST",
      reason: "oauth_state_invalid",
    });
    expect(context.remote.revoked).toHaveLength(1);
    expect((await context.service.list(admin)).items[0]?.connection.state).toBe(
      "none",
    );
  });

  test("disconnect deletes the tokens and revokes the refresh token", async () => {
    const context = setup();
    const { created } = await connected(context);
    const result = await context.service.disconnect(admin, created.id);
    expect(result.revoked).toBe(true);
    expect(result.server.connection.state).toBe("none");
    expect(context.remote.revoked).toEqual(["fake-refresh-1"]);
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toBeNull();
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "not_connected",
    });
  });
});

describe("text PostgreSQL cannot keep", () => {
  const NUL = String.fromCharCode(0);
  const LONE = "😀".charAt(0);

  test("a url with a NUL or a lone surrogate is refused as url_invalid before anything is sent", async () => {
    const context = setup();
    for (const url of [
      `${FAKE_MCP_URL}?a=${NUL}`,
      `${FAKE_MCP_URL}?a=${LONE}`,
    ]) {
      const expected = { code: "BAD_REQUEST", reason: "url_invalid" } as const;
      expect(
        await refusal(context.service.create(admin, { ...oauthBody, url })),
      ).toEqual(expected);
      expect(await refusal(context.service.discover(admin, url))).toEqual(
        expected,
      );
    }
    expect(context.remote.requests).toHaveLength(0);
    expect((await context.service.list(admin)).items).toEqual([]);
  });

  test("metadata that cannot be stored fails the registration as mcp_failed and leaves no server", async () => {
    for (const resource of [
      { scopes_supported: [`read${NUL}`] },
      { scopes_supported: [`read${LONE}`] },
    ]) {
      const context = setup({ remote: { resource } });
      expect(await refusal(context.service.create(admin, oauthBody))).toEqual({
        code: "BACKEND_UNAVAILABLE",
        reason: "mcp_failed",
      });
      expect((await context.service.list(admin)).items).toEqual([]);
    }
  });

  test("a granted scope that cannot be stored fails the callback as mcp_failed and connects nothing", async () => {
    const context = setup({
      remote: {
        token: () => ({
          status: 200,
          json: {
            access_token: "a1",
            token_type: "Bearer",
            scope: `read${NUL}`,
          },
        }),
      },
    });
    const created = await context.service.create(admin, oauthBody);
    const started = await context.service.startOAuth(admin, created.id);
    const state =
      new URL(started.authorization_url).searchParams.get("state") ?? "";
    expect(
      await refusal(
        context.service.completeOAuth(admin, created.id, {
          code: "example-code",
          state,
          iss: FAKE_ISSUER,
        }),
      ),
    ).toEqual({ code: "BACKEND_UNAVAILABLE", reason: "mcp_failed" });
    expect((await context.service.list(admin)).items[0]?.connection.state).toBe(
      "none",
    );
    expect(context.remote.revoked).toEqual(["a1"]);
  });
});

describe("refresh", () => {
  test("an access token about to expire is refreshed once under the lock", async () => {
    const context = setup();
    const { created } = await connected(context);
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toMatchObject({
      accessToken: "fake-access-1",
    });
    context.advance(3600 * 1000 - 30_000);
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toMatchObject({
      accessToken: "fake-access-2",
    });
    const refreshes = context.remote.requests.filter((r) =>
      r.body?.includes("grant_type=refresh_token"),
    );
    expect(refreshes).toHaveLength(1);
    expect(new URLSearchParams(refreshes[0]?.body).get("refresh_token")).toBe(
      "fake-refresh-1",
    );
  });

  test("invalid_grant asks for a new sign-in; a network failure backs off", async () => {
    let answer = { status: 400, json: { error: "invalid_grant" } as unknown };
    let first = true;
    const context = setup({
      remote: {
        token: () => {
          if (first) {
            first = false;
            return {
              status: 200,
              json: {
                access_token: "fake-access-1",
                token_type: "Bearer",
                refresh_token: "fake-refresh-1",
                expires_in: 3600,
              },
            };
          }
          return answer;
        },
      },
    });
    const { created } = await connected(context);
    context.advance(3600 * 1000 - 30_000);
    answer = { status: 400, json: { error: "temporarily_unavailable" } };
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toMatchObject({
      accessToken: "fake-access-1",
    });
    expect(
      context.memory.stored(created.id)?.record.connection.refreshFailedAt,
    ).not.toBeNull();
    answer = { status: 400, json: { error: "invalid_grant" } };
    context.advance(31_000);
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toBeNull();
    expect(
      (await context.service.list(admin)).items[0]?.connection,
    ).toMatchObject({
      state: "needs_reauth",
      reauth_reason: "invalid_grant",
    });
  });

  test("waiting out a failed refresh does not push the retry back", async () => {
    let first = true;
    const context = setup({
      remote: {
        token: () => {
          if (!first) {
            return { status: 400, json: { error: "temporarily_unavailable" } };
          }
          first = false;
          return {
            status: 200,
            json: {
              access_token: "example-access-1",
              token_type: "Bearer",
              refresh_token: "example-refresh-1",
              expires_in: 3600,
            },
          };
        },
      },
    });
    const { created } = await connected(context);
    const refreshes = () =>
      context.remote.requests.filter((r) =>
        r.body?.includes("grant_type=refresh_token"),
      ).length;
    context.advance(3600 * 1000 - 40_000);
    await context.service.credentialFor(
      WORKSPACE,
      created.id,
      WORKSPACE_MCP_WORKSPACE,
    );
    expect(refreshes()).toBe(1);
    context.advance(20_000);
    await context.service.credentialFor(
      WORKSPACE,
      created.id,
      WORKSPACE_MCP_WORKSPACE,
    );
    expect(refreshes()).toBe(1);
    context.advance(10_000);
    await context.service.credentialFor(
      WORKSPACE,
      created.id,
      WORKSPACE_MCP_WORKSPACE,
    );
    expect(refreshes()).toBe(2);
  });

  test("a refusal that outlasts the access token asks for a new sign-in", async () => {
    let first = true;
    const context = setup({
      remote: {
        token: () => {
          if (first) {
            first = false;
            return {
              status: 200,
              json: {
                access_token: "a1",
                token_type: "Bearer",
                refresh_token: "r1",
                expires_in: 3600,
              },
            };
          }
          return {
            status: 200,
            json: {
              access_token: "a2",
              token_type: "Bearer",
              scope: `read${String.fromCharCode(0)}`,
            },
          };
        },
      },
    });
    const { created } = await connected(context);
    const connection = async () =>
      (await context.service.list(admin)).items[0]?.connection;
    context.advance(3600 * 1000 - 30_000);
    await context.service.credentialFor(
      WORKSPACE,
      created.id,
      WORKSPACE_MCP_WORKSPACE,
    );
    expect(await connection()).toMatchObject({
      state: "active",
      reauth_reason: null,
    });
    context.advance(31_000);
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toBeNull();
    expect(await connection()).toMatchObject({
      state: "needs_reauth",
      reauth_reason: "expired",
    });
  });
});

describe("static token", () => {
  test("registers under the caller, reads tools, and answers only the last four", async () => {
    const context = setup({
      remote: {
        oauth: false,
        accepted: [FAKE_TOKEN],
        sse: true,
        toolPages: [
          [{ name: "search_issues" }, { name: "bad name!" }],
          [{ name: "create_issue", description: "x".repeat(2000) }],
        ],
      },
    });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    expect(created.bearer).toEqual({ last4: "real" });
    expect(created.connection.connected_by?.user_id).toBe(ADMIN);
    expect(created.tools.map((tool) => tool.name)).toEqual([
      "search_issues",
      "create_issue",
    ]);
    expect(created.tools[1]?.description).toHaveLength(1024);
    expect(created.tools_skipped).toBe(1);
    expect(JSON.stringify(created)).not.toContain(FAKE_TOKEN);
    const listCall = context.remote.requests.find((r) =>
      r.body?.includes("tools/list"),
    );
    expect(listCall?.headers).toMatchObject({
      Authorization: `Bearer ${FAKE_TOKEN}`,
      "Mcp-Session-Id": "fake-session",
      "MCP-Protocol-Version": "2025-06-18",
    });
  });

  test("a server that rejects the token leaves the tools empty; refreshTools says so", async () => {
    const context = setup({ remote: { oauth: false } });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    expect(created.tools).toEqual([]);
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({
      code: "BAD_REQUEST",
      reason: "unauthorized",
    });
  });

  test("a registration whose tools cannot be stored leaves no server behind", async () => {
    const context = setup({
      remote: {
        oauth: false,
        accepted: [FAKE_TOKEN],
        toolPages: [[{ name: "search" }]],
      },
    });
    context.memory.store.saveTools = async () => {
      throw new Error("storage went away");
    };
    await expect(
      context.service.create(admin, {
        name: "tracker",
        url: FAKE_MCP_URL,
        auth_kind: "bearer",
        token: FAKE_TOKEN,
      }),
    ).rejects.toThrow("storage went away");
    expect(await context.memory.store.list(WORKSPACE)).toEqual([]);
  });

  test("a list whose only tool is left out by its name still says sessions cannot read it", async () => {
    const context = setup({
      remote: {
        oauth: false,
        accepted: [FAKE_TOKEN],
        toolPages: [
          [{ name: "bad name!", annotations: { readOnlyHint: "true" } }],
        ],
      },
    });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    expect(created.tools).toEqual([]);
    expect(created.tools_skipped).toBe(1);
    expect(created.tools_unlistable).toEqual({
      tool: "bad name!",
      hint: "readOnlyHint",
      value: '"true"',
    });
    const [listed] = (await context.service.list(admin)).items;
    expect(listed?.tools_unlistable).toEqual(created.tools_unlistable);
  });

  test("annotations that are not an object reach the registration and a read again as the annotations hint", async () => {
    const cases: [unknown, string][] = [
      [null, "null"],
      ["x", '"x"'],
      [[], "[]"],
      [5, "5"],
    ];
    for (const [annotations, value] of cases) {
      const context = setup({
        remote: {
          oauth: false,
          accepted: [FAKE_TOKEN],
          toolPages: [[{ name: "ann_t", annotations }]],
        },
      });
      const created = await context.service.create(admin, {
        name: "tracker",
        url: FAKE_MCP_URL,
        auth_kind: "bearer",
        token: FAKE_TOKEN,
      });
      const expected = {
        tool: "ann_t",
        hint: "annotations" as const,
        value,
      };
      expect(created.tools_unlistable).toEqual(expected);
      const again = await context.service.refreshTools(admin, created.id);
      expect(again.tools_unlistable).toEqual(expected);
      const [listed] = (await context.service.list(admin)).items;
      expect(listed?.tools_unlistable).toEqual(expected);
    }
  });

  test("a new token whose tools cannot be stored leaves the existing server in place", async () => {
    const context = setup({
      remote: {
        oauth: false,
        accepted: [FAKE_TOKEN],
        toolPages: [[{ name: "search" }]],
      },
    });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    context.memory.store.saveTools = async () => {
      throw new Error("storage went away");
    };
    await expect(
      context.service.putBearerToken(admin, created.id, { token: FAKE_TOKEN }),
    ).rejects.toThrow("storage went away");
    expect(
      (await context.memory.store.list(WORKSPACE)).map((server) => server.id),
    ).toEqual([created.id]);
  });

  test("a hint value and a tool name that end in an emoji at the cut register and read again", async () => {
    const grin = "😀";
    const context = setup({
      remote: {
        oauth: false,
        accepted: [FAKE_TOKEN],
        toolPages: [
          [
            {
              name: "a".repeat(199) + grin,
              annotations: { readOnlyHint: "a".repeat(198) + grin },
            },
            { name: "search", description: "d".repeat(1023) + grin },
          ],
        ],
      },
    });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    const expected = {
      tool: "a".repeat(199),
      hint: "readOnlyHint" as const,
      value: `"${"a".repeat(198)}`,
    };
    expect(created.tools_unlistable).toEqual(expected);
    expect(created.tools).toEqual([
      expect.objectContaining({
        name: "search",
        description: "d".repeat(1023),
      }),
    ]);
    const again = await context.service.refreshTools(admin, created.id);
    expect(again.tools_unlistable).toEqual(expected);
  });

  test("a tool list read while the token was replaced, or by someone no longer managing, is not stored", async () => {
    let serverId = "";
    let swap = false;
    let drop = false;
    const context = setup({
      remote: { oauth: false, accepted: [FAKE_TOKEN] },
      beforeSend: async (request) => {
        if (!request.body?.includes("tools/list")) return;
        if (swap) {
          swap = false;
          await context.service.putBearerToken(owner, serverId, {
            token: FAKE_TOKEN,
          });
        }
        if (drop) {
          drop = false;
          context.memory.inactive.add(ADMIN);
        }
      },
    });
    const created = await context.service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    serverId = created.id;
    swap = true;
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "connection_changed" });
    drop = true;
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toMatchObject({ code: "FORBIDDEN" });
  });

  test("a second server of the same name, and a member no longer managing", async () => {
    const context = setup({ remote: { oauth: false } });
    const body = {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer" as const,
      token: FAKE_TOKEN,
    };
    await context.service.create(admin, body);
    expect(await refusal(context.service.create(admin, body))).toEqual({
      code: "ALREADY_EXISTS",
      reason: "name_taken",
    });
    context.memory.inactive.add(ADMIN);
    expect(
      await refusal(context.service.create(admin, { ...body, name: "other" })),
    ).toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("the address check before a server is stored", () => {
  const bearerBody = {
    name: "tracker",
    url: FAKE_MCP_URL,
    auth_kind: "bearer" as const,
    token: FAKE_TOKEN,
  };

  test("a bearer server whose name resolves to a refused address is not stored or called", async () => {
    const context = setup({
      remote: { oauth: false, accepted: [FAKE_TOKEN] },
      addressProblem: "address_not_allowed",
    });
    expect(await refusal(context.service.create(admin, bearerBody))).toEqual({
      code: "BAD_REQUEST",
      reason: "address_not_allowed",
    });
    expect(context.addressAsked).toEqual([FAKE_MCP_URL]);
    expect(context.remote.requests).toEqual([]);
    expect((await context.service.list(admin)).items).toEqual([]);
  });

  test("a bearer server whose name does not resolve is 503, not stored", async () => {
    const context = setup({
      remote: { oauth: false, accepted: [FAKE_TOKEN] },
      addressProblem: "unreachable",
    });
    expect(await refusal(context.service.create(admin, bearerBody))).toEqual({
      code: "BACKEND_UNAVAILABLE",
      reason: "mcp_unreachable",
    });
    expect(context.remote.requests).toEqual([]);
    expect((await context.service.list(admin)).items).toEqual([]);
  });

  test("an OAuth server is judged before discovery sends it anything, and so is discovery alone", async () => {
    const context = setup({ addressProblem: "address_not_allowed" });
    expect(
      await refusal(context.service.discover(admin, FAKE_MCP_URL)),
    ).toEqual({ code: "BAD_REQUEST", reason: "address_not_allowed" });
    expect(await refusal(context.service.create(admin, oauthBody))).toEqual({
      code: "BAD_REQUEST",
      reason: "address_not_allowed",
    });
    expect(context.addressAsked).toEqual([FAKE_MCP_URL, FAKE_MCP_URL]);
    expect(context.remote.requests).toEqual([]);
  });

  test("an empty fragment is refused as discovery refuses it", async () => {
    const context = setup();
    expect(
      await refusal(
        context.service.create(admin, {
          ...bearerBody,
          url: `${FAKE_MCP_URL}#`,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "url_invalid" });
    expect(context.addressAsked).toEqual([]);
  });

  test("a malformed URL, account information and a fragment all answer url_invalid", async () => {
    const causes = [
      "mcp.example.com/mcp",
      "https://user@mcp.example.com/mcp",
      "https://mcp.example.com/mcp#section",
    ];
    for (const url of causes) {
      const context = setup();
      expect(
        await refusal(context.service.create(admin, { ...bearerBody, url })),
      ).toEqual({ code: "BAD_REQUEST", reason: "url_invalid" });
      expect(context.addressAsked).toEqual([]);
    }
  });

  // This check is injected. The real HTTPS IP-literal cases live in
  // apps/control-host/src/api/routes/extensions/mcp/workspace-mcp.test.ts.
  test("a URL refused before the lookup is never looked up", async () => {
    const context = setup({ urlProblem: "url_invalid" });
    expect(await refusal(context.service.create(admin, bearerBody))).toEqual({
      code: "BAD_REQUEST",
      reason: "url_invalid",
    });
    expect(context.addressAsked).toEqual([]);
  });

  test("a server of a kind a later release stored lists as stored and takes no credential change", async () => {
    const context = setup({ remote: { oauth: false, accepted: [FAKE_TOKEN] } });
    const created = await context.service.create(admin, {
      name: "wiki",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: FAKE_TOKEN,
    });
    const stored = context.memory.stored(created.id);
    if (!stored) throw new Error("the server is not stored");
    stored.record.authKind = "mtls";
    stored.bearer = null;
    // A value in the OAuth slot is not sent for a kind this release does not know.
    stored.access = "x".repeat(12);

    const listed = workspaceMcpServerListSchema.parse(
      await context.service.list(admin),
    );
    expect(listed.items).toMatchObject([
      {
        id: created.id,
        auth_kind: "mtls",
        redirect_uri: null,
        oauth: null,
        bearer: null,
      },
    ]);
    expect(
      await refusal(
        context.service.putBearerToken(admin, created.id, {
          token: FAKE_TOKEN,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_bearer" });
    expect(
      await refusal(
        context.service.putOAuthClient(admin, created.id, { client_id: "c1" }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_oauth" });
    expect(
      await refusal(context.service.startOAuth(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_oauth" });
    // Nothing to send its calls with: the grant is refused, not filled.
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toBeNull();
    // Left as it is: a later release connects it, not this one.
    const before = structuredClone(stored.record.connection);
    expect(
      await refusal(context.service.disconnect(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "auth_kind_unsupported" });
    expect(context.memory.stored(created.id)?.record.connection).toEqual(
      before,
    );
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_connected" });
  });

  test("a server that takes no credential stores nothing, reads its tools with no Authorization and takes no credential change", async () => {
    const context = setup({ remote: { oauth: false, anonymous: true } });
    const created = await context.service.create(admin, {
      name: "deepwiki",
      url: FAKE_MCP_URL,
      auth_kind: "none",
    });
    expect(context.addressAsked).toEqual([FAKE_MCP_URL]);
    expect(created).toMatchObject({
      auth_kind: "none",
      redirect_uri: null,
      oauth: null,
      bearer: null,
      connection: { state: "active", connected_by: null },
    });
    expect(created.tools.length).toBeGreaterThan(0);
    const sent = context.remote.requests.filter((r) => r.url === FAKE_MCP_URL);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((r) => r.headers?.Authorization ?? null)).toEqual(
      sent.map(() => null),
    );
    expect(context.memory.stored(created.id)?.bearer).toBeNull();
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toEqual({
      kind: "none",
    });
    const asks = [
      () =>
        context.service.putBearerToken(admin, created.id, {
          token: FAKE_TOKEN,
        }),
      () =>
        context.service.putOAuthClient(admin, created.id, { client_id: "c1" }),
      () => context.service.startOAuth(admin, created.id),
      () => context.service.disconnect(admin, created.id),
    ];
    for (const ask of asks) {
      expect(await refusal(ask())).toEqual({
        code: "BAD_REQUEST",
        reason: "no_credential",
      });
    }
    // Still nothing stored, still connected.
    expect(context.memory.stored(created.id)?.bearer).toBeNull();
    const refreshed = await context.service.refreshTools(admin, created.id);
    expect(refreshed.tools).toEqual(created.tools);
    expect(refreshed.connection.state).toBe("active");
    await context.service.delete(admin, created.id);
    expect(context.memory.stored(created.id)).toBeUndefined();
  });

  test("a workspace's servers are not counted: the 65th registers, and the list names no limit", async () => {
    const context = setup({ remote: { oauth: false, anonymous: true } });
    const register = (n: number) =>
      context.service.create(admin, {
        name: `server${n}`,
        url: FAKE_MCP_URL,
        auth_kind: "none",
      });
    for (let n = 0; n < 64; n += 1) await register(n);
    const past = await register(64);
    expect(past.name).toBe("server64");
    const listed = await context.service.list(admin);
    expect(listed.items).toHaveLength(65);
    expect(Object.keys(listed)).toEqual(["items"]);
  });

  describe("a server whose tool list is more than a session carries", () => {
    // 2,100 tools of 1,024-byte descriptions: past 2 MiB on descriptions alone.
    async function registered() {
      const remote: FakeRemoteOptions = {
        oauth: false,
        anonymous: true,
        toolPages: [
          Array.from({ length: 2_100 }, (_, n) => ({
            name: `t${n}`,
            description: "d".repeat(1_024),
          })),
        ],
      };
      const context = setup({ remote });
      const create = (name: string) =>
        context.service.create(admin, {
          name,
          url: FAKE_MCP_URL,
          auth_kind: "none",
        });
      const big = await create("big");
      remote.toolPages = [[{ name: "search", description: "Search." }]];
      const small = await create("small");
      const candidate = (id: string, agentLevel: boolean) => {
        const record = context.memory.stored(id)?.record;
        if (!record) throw new Error("the server is not stored");
        return {
          entry: {
            id: record.id,
            name: record.name,
            url: record.url,
            tools: record.tools.map(
              (tool) => `mcp__${record.name}__${tool.name}`,
            ),
          },
          agentLevel,
          lastCalledAt: null,
          createdAt: record.createdAt,
          toolsIncomplete: record.toolsIncomplete,
        };
      };
      // The big one first in order: the agent's own.
      const others = candidate(small.id, false);
      const candidates = [candidate(big.id, true), others];
      return {
        big,
        small,
        others,
        ride: orderSessionExtensions(candidates),
      };
    }

    test("a server past it registers, gets none of its tools into a session, and carries the state and the notice", async () => {
      const { big, ride } = await registered();
      expect(big.tools).toHaveLength(2_100);
      expect(
        big.tools.every((tool) => tool.description?.length === 1_024),
      ).toBe(true);
      expect(big.session_left_out).toBe("server_too_large");
      expect(ride.carried.map((entry) => entry.name)).toEqual(["small"]);
      expect(ride.leftOut).toEqual([
        { id: big.id, name: "big", tools: 2_100, reason: "server_too_large" },
      ]);
    });

    test("the other servers still ride as they are", async () => {
      const { small, others, ride } = await registered();
      expect(small).not.toHaveProperty("session_left_out");
      expect(ride.carried).toEqual([others.entry]);
      expect(ride.carried[0]?.tools).toEqual(["mcp__small__search"]);
    });
  });

  test("a server whose tool list does not end by the read's deadline registers, and no session gets it", async () => {
    // Every request takes a second; every page is empty with a new cursor.
    const context: ReturnType<typeof setup> = setup({
      remote: {
        oauth: false,
        anonymous: true,
        toolPages: [[{ name: "search" }]],
        toolCursor: (at) => String(at + 1),
      },
      beforeSend: () => context.advance(1_000),
    });
    const slow = await context.service.create(admin, {
      name: "slow",
      url: FAKE_MCP_URL,
      auth_kind: "none",
    });
    expect(slow.tools.map((tool) => tool.name)).toEqual(["search"]);
    expect(slow.session_left_out).toBe("tools_unfinished");
    const record = context.memory.stored(slow.id)?.record;
    if (!record) throw new Error("the server is not stored");
    expect(record.toolsIncomplete).toBe("unfinished");
    const ride = orderSessionExtensions([
      {
        entry: {
          id: record.id,
          name: record.name,
          url: record.url,
          tools: ["mcp__slow__search"],
        },
        agentLevel: true,
        lastCalledAt: null,
        createdAt: record.createdAt,
        toolsIncomplete: record.toolsIncomplete,
      },
    ]);
    expect(ride).toEqual({
      carried: [],
      leftOut: [
        { id: slow.id, name: "slow", tools: 1, reason: "tools_unfinished" },
      ],
    });
  });

  test("a credential left on a server that takes none, or of a kind this release does not know, is never sent", async () => {
    // A row a migration did not clean: the kind says none, the slots still hold values.
    const context = setup({ remote: { oauth: false, anonymous: true } });
    const leftover = async (name: string, kind: string) => {
      const created = await context.service.create(admin, {
        ...bearerBody,
        name,
      });
      const stored = context.memory.stored(created.id);
      if (!stored) throw new Error("the server is not stored");
      stored.record.authKind = kind as "none";
      stored.access = "y".repeat(12);
      expect(stored.bearer).not.toBeNull();
      return created.id;
    };
    const none = await leftover("deepwiki", "none");
    const unknown = await leftover("later", "mtls");
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        none,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toEqual({
      kind: "none",
    });
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        unknown,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toBeNull();
    const before = context.remote.requests.length;
    const refreshed = await context.service.refreshTools(admin, none);
    expect(refreshed.tools.length).toBeGreaterThan(0);
    const sent = context.remote.requests.slice(before);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((r) => r.headers?.Authorization ?? null)).toEqual(
      sent.map(() => null),
    );
  });

  test("a bearer server still stores its token and sends it", async () => {
    const context = setup({ remote: { oauth: false, accepted: [FAKE_TOKEN] } });
    const created = await context.service.create(admin, bearerBody);
    expect(created.connection).toMatchObject({
      state: "active",
      connected_by: { user_id: ADMIN },
    });
    expect(
      await context.service.credentialFor(
        WORKSPACE,
        created.id,
        WORKSPACE_MCP_WORKSPACE,
      ),
    ).toEqual({
      kind: "bearer",
      token: FAKE_TOKEN,
    });
    const sent = context.remote.requests.filter((r) => r.url === FAKE_MCP_URL);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((r) => r.headers?.Authorization)).toEqual(
      sent.map(() => `Bearer ${FAKE_TOKEN}`),
    );
    expect(
      await refusal(
        context.service.putOAuthClient(admin, created.id, { client_id: "c1" }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "not_oauth" });
  });

  test("a bearer server that passes is stored and its tools read", async () => {
    const context = setup({ remote: { oauth: false, accepted: [FAKE_TOKEN] } });
    const created = await context.service.create(admin, bearerBody);
    expect(created.name).toBe("tracker");
    expect(context.addressAsked).toEqual([FAKE_MCP_URL]);
  });
});

describe("a stored public server, judged again whenever control-host sends to it", () => {
  const stored = {
    name: "tracker",
    url: FAKE_MCP_URL,
    auth_kind: "bearer" as const,
    token: FAKE_TOKEN,
  };
  // The public rules as control-host holds them: what the installation's
  // own hosts say now, asked on every request.
  function publicRules() {
    let now: "public" | "address_not_allowed" | "installation_hosts_pending" =
      "public";
    const outside = fakeRemote({ oauth: false, accepted: [FAKE_TOKEN] });
    const sent: string[] = [];
    const publicRemote: WorkspaceMcpRemoteDeps = {
      http: async (request) => {
        if (now !== "public") {
          throw new OutboundRefusedError(now, "held");
        }
        sent.push(request.url);
        return outside.http(request);
      },
      allowsUrl: outside.allowsUrl,
    };
    return {
      publicRemote,
      sent,
      set: (to: typeof now) => {
        now = to;
      },
    };
  }

  test("tools refresh is refused, nothing sent, once the name answers with an installation's own address (400) or while those cannot be told (503)", async () => {
    const rules = publicRules();
    const context = setup({
      network: "public",
      publicRemote: rules.publicRemote,
    });
    const created = await context.service.create(admin, stored);
    expect(rules.sent.length).toBeGreaterThan(0);
    const before = rules.sent.length;

    rules.set("address_not_allowed");
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "address_not_allowed" });
    rules.set("installation_hosts_pending");
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      reason: "installation_hosts_pending",
    });
    expect(rules.sent.length).toBe(before);
    // The row stays as it was: connected, its tools from the last read.
    const [row] = (await context.service.list(admin)).items;
    expect(row?.connection.state).toBe("active");

    rules.set("public");
    await context.service.refreshTools(admin, created.id);
    expect(rules.sent.length).toBeGreaterThan(before);
  });

  test("a new token is stored but not sent while it is held: its tools are not read", async () => {
    const rules = publicRules();
    const context = setup({
      network: "public",
      publicRemote: rules.publicRemote,
    });
    const created = await context.service.create(admin, stored);
    const before = rules.sent.length;
    for (const [held, last4] of [
      ["address_not_allowed", "addr"],
      ["installation_hosts_pending", "pend"],
    ] as const) {
      rules.set(held);
      await context.service.putBearerToken(admin, created.id, {
        token: `${FAKE_TOKEN}-${last4}`,
      });
      const [row] = (await context.service.list(admin)).items;
      expect(row?.bearer).toEqual({ last4 });
    }
    expect(rules.sent.length).toBe(before);
  });

  test("an expired sign-in whose refresh is held answers 503 to ask again, or 400 for an installation's address, sends nothing, and waits out no back-off", async () => {
    const outside = fakeRemote();
    let held: false | "installation_hosts_pending" | "address_not_allowed" =
      false;
    const sent: string[] = [];
    const context = setup({
      network: "public",
      publicRemote: {
        http: async (request) => {
          if (held) throw new OutboundRefusedError(held, "held");
          sent.push(request.url);
          return outside.http(request);
        },
        allowsUrl: outside.allowsUrl,
      },
    });
    const { created } = await connected(context);
    context.advance(3600 * 1000);
    held = "address_not_allowed";
    const before = sent.length;
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({ code: "BAD_REQUEST", reason: "address_not_allowed" });
    held = "installation_hosts_pending";
    expect(
      await refusal(context.service.refreshTools(admin, created.id)),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      reason: "installation_hosts_pending",
    });
    const pending = await context.service
      .refreshTools(admin, created.id)
      .catch((error: unknown) => error);
    expect((pending as SessionServiceError).retry).toEqual({ afterSeconds: 1 });
    expect(sent.length).toBe(before);
    expect(
      context.memory.stored(created.id)?.record.connection.refreshFailedAt,
    ).toBeNull();
    // Once the hosts are told, the very next ask refreshes and reads.
    held = false;
    await context.service.refreshTools(admin, created.id);
    expect(
      outside.requests.some((r) =>
        r.body?.includes("grant_type=refresh_token"),
      ),
    ).toBe(true);
  });
});

describe("a server on the internal network", () => {
  const none = {
    name: "lan",
    url: "http://mcp.lan:8080/mcp",
    auth_kind: "none" as const,
  };
  const bearer = {
    name: "tracker",
    url: FAKE_MCP_URL,
    auth_kind: "bearer" as const,
    token: FAKE_TOKEN,
  };

  test("is neither discovered nor registered, by any sign-in, without the acknowledgement; nothing is sent", async () => {
    const context = setup({
      network: "private",
      remote: { oauth: false, accepted: [FAKE_TOKEN] },
    });
    for (const run of [
      context.service.discover(admin, FAKE_MCP_URL),
      context.service.create(admin, none),
      context.service.create(admin, bearer),
      context.service.create(admin, oauthBody),
      context.service.create(owner, { ...none, acknowledge_private: false }),
    ]) {
      expect(await refusal(run)).toEqual({
        code: "BAD_REQUEST",
        reason: "private_address_unacknowledged",
      });
    }
    expect(context.remote.requests).toEqual([]);
    // Only asked: the audit log has no allow to read as a change.
    expect(context.decided).toEqual([]);
    expect((await context.service.list(admin)).items).toEqual([]);
  });

  test("an owner who acknowledges it registers it as private; a member never does", async () => {
    const context = setup({ network: "private" });
    for (const body of [none, { ...none, acknowledge_private: true }]) {
      expect(await refusal(context.service.create(member, body))).toMatchObject(
        { code: "FORBIDDEN" },
      );
    }
    expect(context.decided).toEqual(["deny", "deny"]);
    expect(context.addressAsked).toEqual([]);
    await context.service.create(admin, { ...none, acknowledge_private: true });
    expect(context.decided).toEqual(["deny", "deny", "allow"]);
    await context.service.create(owner, {
      ...none,
      name: "lan2",
      acknowledge_private: true,
    });
    const stored = await context.memory.store.list(WORKSPACE);
    expect(stored.map((record) => [record.name, record.network])).toEqual([
      ["lan", "private"],
      ["lan2", "private"],
    ]);
  });

  test("plain http is refused for a public server, and a refused address stays refused with the acknowledgement", async () => {
    const context = setup({ network: "public" });
    expect(
      await refusal(
        context.service.create(admin, { ...none, acknowledge_private: true }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "url_insecure" });
    const refusedAddress = setup({ addressProblem: "address_not_allowed" });
    expect(
      await refusal(
        refusedAddress.service.create(admin, {
          ...none,
          acknowledge_private: true,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "address_not_allowed" });
    expect((await context.service.list(admin)).items).toEqual([]);
  });

  test("is not registered while the installation's own addresses cannot be told", async () => {
    const context = setup({ addressProblem: "installation_hosts_unavailable" });
    expect(
      await refusal(
        context.service.create(admin, { ...none, acknowledge_private: true }),
      ),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      reason: "installation_hosts_unavailable",
    });
    expect((await context.service.list(admin)).items).toEqual([]);
  });

  test("a public server waits too while the installation's own addresses cannot be told, under its own reason code, and nothing is saved", async () => {
    for (const cause of [undefined, "database_function_refused"] as const) {
      const context = setup({
        addressProblem: "installation_hosts_pending",
        ...(cause === undefined ? {} : { addressCause: cause }),
      });
      for (const run of [
        context.service.create(admin, none),
        context.service.discover(admin, FAKE_MCP_URL, false),
      ]) {
        const error = await run.catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(SessionServiceError);
        const refused = error as SessionServiceError;
        expect(refused.code).toBe("BACKEND_UNAVAILABLE");
        expect(refused.details).toEqual({
          reason_code: "installation_hosts_pending",
        });
        // Asked again in a second where nothing names a cause: a component
        // starting says its addresses within that. A cause is a person's to
        // fix, and the refusal does not say to try again.
        expect(
          refused.message.endsWith(
            `and until they can a public address waits too, as it may be one of them; nothing was sent or saved${cause === undefined ? ", try again" : ""}`,
          ),
        ).toBe(true);
        expect(refused.retry).toEqual(
          cause === undefined ? { afterSeconds: 1 } : undefined,
        );
      }
      expect((await context.service.list(admin)).items).toEqual([]);
    }
  });

  test("the refusal says why the addresses cannot be told, where the database is what could not tell them; the reason code is the same, and only one with no such cause is to be tried again", async () => {
    for (const [cause, said] of [
      [undefined, "could not be told just now; nothing"],
      [
        "database_function_refused",
        "cannot be told: the database function that reads the database server's addresses was refused, as its owner may not read server files or this role may not run it; nothing",
      ],
      [
        "database_addresses_unreadable",
        "cannot be told: the database server's addresses could not be read; nothing",
      ],
    ] as const) {
      const context = setup({
        addressProblem: "installation_hosts_unavailable",
        ...(cause === undefined ? {} : { addressCause: cause }),
      });
      for (const run of [
        context.service.create(admin, { ...none, acknowledge_private: true }),
        context.service.discover(admin, FAKE_MCP_URL, true),
      ]) {
        const error = await run.catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(SessionServiceError);
        const refused = error as SessionServiceError;
        expect(refused.code).toBe("BACKEND_UNAVAILABLE");
        expect(refused.details).toEqual({
          reason_code: "installation_hosts_unavailable",
        });
        expect(refused.message).toBe(
          `This installation's own addresses ${said} was sent or saved${cause === undefined ? ", try again" : ""}`,
        );
        expect(refused.retry).toEqual(
          cause === undefined ? { afterSeconds: 1 } : undefined,
        );
      }
      expect((await context.service.list(admin)).items).toEqual([]);
    }
  });

  test("only its own origin goes under the private rules; an authorization server elsewhere stays under the others", async () => {
    const inside = fakeRemote({});
    const context = setup({
      network: "private",
      privateRemote: inside,
    });
    await context.service.create(admin, {
      ...oauthBody,
      acknowledge_private: true,
    });
    const origin = new URL(FAKE_MCP_URL).origin;
    expect(inside.requests.length).toBeGreaterThan(0);
    expect(
      inside.requests.every(
        (request) => new URL(request.url).origin === origin,
      ),
    ).toBe(true);
    expect(context.remote.requests.length).toBeGreaterThan(0);
    expect(
      context.remote.requests.every(
        (request) =>
          new URL(request.url).origin === new URL(FAKE_ISSUER).origin,
      ),
    ).toBe(true);
  });

  test("a public server never uses the private rules", async () => {
    const inside = fakeRemote({ oauth: false, accepted: [FAKE_TOKEN] });
    const context = setup({
      network: "public",
      privateRemote: inside,
      remote: { oauth: false, accepted: [FAKE_TOKEN] },
    });
    await context.service.create(admin, bearer);
    expect(inside.requests).toEqual([]);
    expect(context.remote.requests.length).toBeGreaterThan(0);
  });

  test("a public server goes under the public rules, its own origin and every URL it names, not the operator's lists", async () => {
    const outside = fakeRemote({});
    const context = setup({ network: "public", publicRemote: outside });
    await context.service.create(admin, oauthBody);
    const origins = new Set(
      outside.requests.map((request) => new URL(request.url).origin),
    );
    expect(origins).toEqual(
      new Set([new URL(FAKE_MCP_URL).origin, new URL(FAKE_ISSUER).origin]),
    );
    expect(context.remote.requests).toEqual([]);
  });

  test("what a private server names elsewhere stays under the operator's lists, as a carried server's authorization server may", async () => {
    const inside = fakeRemote({});
    const outside = fakeRemote({});
    const context = setup({
      network: "private",
      privateRemote: inside,
      publicRemote: outside,
    });
    await context.service.create(admin, {
      ...oauthBody,
      acknowledge_private: true,
    });
    expect(
      inside.requests.every(
        (request) =>
          new URL(request.url).origin === new URL(FAKE_MCP_URL).origin,
      ),
    ).toBe(true);
    expect(outside.requests).toEqual([]);
    expect(context.remote.requests.length).toBeGreaterThan(0);
    expect(
      context.remote.requests.every(
        (request) =>
          new URL(request.url).origin === new URL(FAKE_ISSUER).origin,
      ),
    ).toBe(true);
  });
});

describe("tool rules", () => {
  const listing = {
    remote: {
      toolPages: [
        [
          {
            name: "search_issues",
            description: "Find issues",
            annotations: { readOnlyHint: true },
          },
          { name: "close_issue", description: "Close an issue" },
        ],
      ],
    },
  };

  /** What a client reads of a server no owner set rules for. */
  const asRegistered = {
    expected_tool_default: "read_only" as const,
    expected_tool_choices: {},
  };

  test("a new server lets its read tools only; an owner's word wins and is saved with a receipt", async () => {
    const context = setup(listing);
    const { server } = await connected(context);
    expect(server.tool_default).toBe("read_only");
    expect(
      server.tools.map((tool) => [tool.name, tool.read_only, tool.allowed]),
    ).toEqual([
      ["search_issues", true, true],
      ["close_issue", false, false],
    ]);
    const saved = await context.service.putTools(admin, server.id, {
      tool_default: "read_only",
      tool_choices: { close_issue: "allow", search_issues: "block" },
      ...asRegistered,
    });
    expect(saved.receipt_id).toEqual(expect.any(String));
    expect(
      saved.server.tools.map((tool) => [tool.name, tool.choice, tool.allowed]),
    ).toEqual([
      ["search_issues", "block", false],
      ["close_issue", "allow", true],
    ]);
    const again = await context.service.putTools(admin, server.id, {
      tool_default: "read_only",
      tool_choices: { close_issue: "allow", search_issues: "block" },
      expected_tool_default: "read_only",
      expected_tool_choices: { close_issue: "allow", search_issues: "block" },
    });
    expect(again.receipt_id).toBe(null);
  });

  test("allow_all lets every tool no owner chose for", async () => {
    const context = setup(listing);
    const { server } = await connected(context);
    const saved = await context.service.putTools(admin, server.id, {
      tool_default: "allow_all",
      tool_choices: {},
      ...asRegistered,
    });
    expect(saved.server.tool_default).toBe("allow_all");
    expect(saved.server.tools.map((tool) => tool.allowed)).toEqual([
      true,
      true,
    ]);
  });

  test("a tool not in the list last read is refused; a member and a key may not set rules", async () => {
    const context = setup(listing);
    const { server } = await connected(context);
    expect(
      await refusal(
        context.service.putTools(admin, server.id, {
          tool_default: "read_only",
          tool_choices: { not_listed: "allow" },
          ...asRegistered,
        }),
      ),
    ).toEqual({ code: "BAD_REQUEST", reason: "tool_unknown" });
    expect(
      await refusal(
        context.service.putTools(member, server.id, {
          tool_default: "allow_all",
          tool_choices: {},
          ...asRegistered,
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await refusal(
        context.service.putTools(ownerKey, server.id, {
          tool_default: "allow_all",
          tool_choices: {},
          ...asRegistered,
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});
