import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  type AgentId,
  type CompleteWorkspaceMcpOAuthRequest,
  type CreateWorkspaceMcpServerRequest,
  type DeleteWorkspaceMcpServerResponse,
  type DisconnectPersonalMcpConnectionResponse,
  type DisconnectWorkspaceMcpServerResponse,
  type DiscoverWorkspaceMcpServerResponse,
  type PersonalMcpConnection,
  type PersonalMcpConnectionList,
  type PutWorkspaceMcpBearerTokenRequest,
  type PutWorkspaceMcpDefaultInstallRequest,
  type PutWorkspaceMcpDefaultInstallResponse,
  type PutWorkspaceMcpOAuthClientRequest,
  type PutWorkspaceMcpToolsRequest,
  type PutWorkspaceMcpToolsResponse,
  type StartWorkspaceMcpOAuthResponse,
  type UserId,
  WORKSPACE_MCP_OAUTH_FLOW_TTL_SECONDS,
  WORKSPACE_MCP_RESERVED_NAMES,
  type WorkspaceMcpServer,
  type WorkspaceMcpServerList,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  requirePermitted,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../../access-control/index.ts";
import { hashToken } from "../../token-hash.ts";
import {
  type ManagerCheck,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpCredential,
  type WorkspaceMcpNetwork,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpRevocation,
  type WorkspaceMcpServerNetwork,
  type WorkspaceMcpServerRecord,
  type WorkspaceMcpStore,
  type WorkspaceMcpSubject,
} from "../ports/workspace-mcp-store.ts";
import { createWorkspaceMcpCredentials } from "./credentials.ts";
import { createWorkspaceMcpNetwork } from "./network.ts";
import {
  CONNECTION_CHANGED,
  NO_CREDENTIAL,
  notDone,
  refused,
  remoteCall,
} from "./refusals.ts";
import {
  authorizationUrl,
  discover,
  exchangeCode,
  listTools,
  manualAuthMethod,
  pkcePair,
  registerClient,
  revokeToken,
  scopeWidens,
  type WorkspaceMcpRemoteDeps,
  WorkspaceMcpRemoteError,
} from "./remote.ts";
import {
  personalMcpConnectionViewOf,
  workspaceMcpServerViewOf,
} from "./server-view.ts";

// Workspace MCP servers: admins
// register, connect and disconnect them from a console session; any member
// reads them. No message or detail below carries a credential or an
// upstream body.

export type WorkspaceMcpServiceDeps = {
  authorization: AuthorizationPolicy;
  store: WorkspaceMcpStore;
  /** False when the API runs without PLATFORM_SECRET_KEY: nothing can be connected. */
  secretStoreOn: boolean;
  remote: WorkspaceMcpRemoteDeps;
  /**
   * Why a server URL may not be registered before anything is resolved
   * (a scheme other than http or https, an https host named rather than an
   * address), or null when it may.
   */
  serverUrlProblem: (url: string) => string | null;
  /**
   * Resolves the server's name and judges every address with the one
   * judgment a model connection's endpoint has too: public, private, or a
   * problem. Asked before anything is sent to a URL being discovered or
   * registered.
   */
  serverNetwork: (url: string) => Promise<WorkspaceMcpServerNetwork>;
  /**
   * What control-host reaches a server registered as private with, for
   * requests to that server's own origin only: plain http allowed, every
   * address private and none the installation's own. Absent, a private
   * server is reached under `remote`, which refuses it unless the
   * operator's private list names it.
   */
  privateRemote?: WorkspaceMcpRemoteDeps;
  /**
   * The same for a server registered as public: https, every address
   * public, whatever the operator's lists name. Absent, `remote`.
   */
  publicRemote?: WorkspaceMcpRemoteDeps;
  /** The console callback for a server; null when the console origin is unset. */
  redirectUriFor: (serverId: string) => string | null;
  now?: () => Date;
  newId?: () => string;
};

/**
 * Who writes which connection: an admin the workspace's, an agent's manager
 * the agent's, a person their own.
 */
type Writer = { check: ManagerCheck; subject: WorkspaceMcpSubject };

/** What a call goes with; null for a server that takes no credential. */
const tokenOf = (credential: WorkspaceMcpCredential): string | null =>
  credential.kind === "none"
    ? null
    : credential.kind === "bearer"
      ? credential.token
      : credential.accessToken;

export function createWorkspaceMcpService(deps: WorkspaceMcpServiceDeps) {
  const { authorization, store, remote } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const { checkUrl, judgedNetwork, remoteFor } =
    createWorkspaceMcpNetwork(deps);
  const { credentialFor } = createWorkspaceMcpCredentials({
    store,
    remoteFor,
    now,
  });

  const view = (record: WorkspaceMcpServerRecord) =>
    workspaceMcpServerViewOf(record, deps.redirectUriFor(record.id));

  async function manager(caller: Caller): Promise<ManagerCheck> {
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    const userId = caller.actor?.userId;
    if (consoleUserOf(caller) === null || !userId) {
      throw consoleSessionRequired(
        "Workspace MCP servers are changed from a signed-in console session, not with an API key",
      );
    }
    if (!deps.secretStoreOn) throw SECRET_STORE_OFF();
    return { principal: caller, actorUserId: userId };
  }

  async function existing(caller: Caller, serverId: string) {
    const record = await store.get(caller.ownerId, serverId);
    if (record === null) throw NOT_FOUND();
    return record;
  }

  function oauthOf(record: WorkspaceMcpServerRecord): WorkspaceMcpOAuthPin {
    if (record.authKind === "none") throw NO_CREDENTIAL();
    if (record.oauth === null) {
      throw refused("not_oauth", "This server takes a static token, not OAuth");
    }
    return record.oauth;
  }

  function redirectUri(serverId: string): string {
    const uri = deps.redirectUriFor(serverId);
    if (uri === null) {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "CONSOLE_ORIGIN is not set, so no OAuth callback can be named",
        undefined,
        { reason_code: "console_origin_unset" },
      );
    }
    return uri;
  }

  /** Best effort, after the commit that took the token out. */
  async function revoke(
    revocation: WorkspaceMcpRevocation | null,
    server: { url: string; network: WorkspaceMcpNetwork | null } | null,
  ): Promise<boolean | null> {
    if (revocation === null || revocation.oauth.revocationEndpoint === null)
      return null;
    const client = revocation.oauth.client;
    if (client === null) return null;
    return revokeToken(server === null ? remote : remoteFor(server), {
      pin: revocation.oauth,
      client,
      clientSecret: revocation.clientSecret,
      token: revocation.token,
      hint: revocation.hint,
    });
  }

  /**
   * Reads the tool list with the stored credential; a failure, or a
   * connection that changed meanwhile, leaves the list as it was.
   */
  async function readTools(
    record: WorkspaceMcpServerRecord,
    check: ManagerCheck,
  ): Promise<WorkspaceMcpServerRecord> {
    let credential: WorkspaceMcpCredential | null;
    try {
      credential = await credentialFor(
        record.workspaceId,
        record.id,
        WORKSPACE_MCP_WORKSPACE,
      );
    } catch (error) {
      if (error instanceof WorkspaceMcpRemoteError) return record;
      throw error;
    }
    if (credential === null) return record;
    const token = tokenOf(credential);
    try {
      const listed = await listTools(remoteFor(record), {
        url: record.url,
        serverName: record.name,
        token,
        now,
      });
      const saved = await store.saveTools({
        ...check,
        workspaceId: record.workspaceId,
        serverId: record.id,
        generation: record.connection.generation,
        ...listed,
        readAt: now(),
      });
      return saved.outcome === "saved" ? saved.record : record;
    } catch (error) {
      if (error instanceof WorkspaceMcpRemoteError) return record;
      throw error;
    }
  }

  /**
   * The first read of a new server's tools. A failure that is not the
   * server's own would leave it connected and never read, so the
   * registration is undone before the failure goes on.
   */
  async function readNewServer(
    record: WorkspaceMcpServerRecord,
    check: ManagerCheck,
  ): Promise<WorkspaceMcpServerRecord> {
    try {
      return await readTools(record, check);
    } catch (error) {
      await store
        .delete({
          ...check,
          workspaceId: record.workspaceId,
          serverId: record.id,
        })
        .catch(() => undefined);
      throw error;
    }
  }

  const workspaceWriter = async (caller: Caller): Promise<Writer> => ({
    check: await manager(caller),
    subject: WORKSPACE_MCP_WORKSPACE,
  });

  /**
   * The signed-in person, for their own connection only: the subject is
   * always the caller, so no request can name another person's.
   */
  async function selfWriter(caller: Caller, writes = true): Promise<Writer> {
    const userId = caller.actor?.userId;
    if (consoleUserOf(caller) === null || !userId) {
      throw consoleSessionRequired(
        "Your own MCP connections are read and changed from a signed-in console session, not with an API key",
      );
    }
    await requirePermitted(authorization, caller, "workspace.read", {
      kind: "workspace",
      id: caller.ownerId,
    });
    if (writes && !deps.secretStoreOn) throw SECRET_STORE_OFF();
    return {
      check: { principal: caller, actorUserId: userId },
      subject: { kind: "user", userId: userId as UserId },
    };
  }

  /** An agent's manager, for that agent's own connection. */
  async function agentWriter(caller: Caller, agentId: string): Promise<Writer> {
    await requirePermitted(authorization, caller, "agent.manage", {
      kind: "agent",
      id: agentId,
    });
    const userId = caller.actor?.userId;
    if (consoleUserOf(caller) === null || !userId) {
      throw consoleSessionRequired(
        "An agent's MCP connections are changed from a signed-in console session, not with an API key",
      );
    }
    if (!deps.secretStoreOn) throw SECRET_STORE_OFF();
    return {
      check: { principal: caller, actorUserId: userId },
      subject: { kind: "agent", agentId: agentId.toLowerCase() as AgentId },
    };
  }

  const all = {
    credentialFor,

    async list(caller: Caller): Promise<WorkspaceMcpServerList> {
      await requirePermitted(authorization, caller, "workspace.read", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const records = await store.list(caller.ownerId);
      return { items: records.map(view) };
    },

    async discover(
      caller: Caller,
      url: string,
      acknowledgePrivate = false,
    ): Promise<DiscoverWorkspaceMcpServerResponse> {
      await manager(caller);
      checkUrl(url);
      // Discovery sends the server a request, so it is judged as
      // registration is.
      const network = await judgedNetwork(url, acknowledgePrivate);
      const found = await remoteCall(() =>
        discover(remoteFor({ url, network }), url),
      );
      return {
        url: found.url,
        oauth:
          found.oauth === null
            ? null
            : {
                issuer: found.oauth.pin.issuer,
                scopes_supported: found.oauth.scopesSupported,
                default_scope: found.oauth.defaultScope,
                dcr_supported: found.oauth.pin.registrationEndpoint !== null,
              },
      };
    },

    async create(
      caller: Caller,
      body: CreateWorkspaceMcpServerRequest,
    ): Promise<WorkspaceMcpServer> {
      const check = await manager(caller);
      if (
        (WORKSPACE_MCP_RESERVED_NAMES as readonly string[]).includes(body.name)
      ) {
        throw refused(
          "name_reserved",
          "The platform uses that server name itself",
        );
      }
      checkUrl(body.url);
      // Before anything is sent to it, whatever it signs in with.
      const network = await judgedNetwork(
        body.url,
        body.acknowledge_private === true,
      );
      let oauth: WorkspaceMcpOAuthPin | null = null;
      if (body.auth_kind === "oauth") {
        const found = await remoteCall(() =>
          discover(remoteFor({ url: body.url, network }), body.url),
        );
        if (found.oauth === null) {
          throw refused(
            "oauth_unavailable",
            "The server publishes no OAuth metadata; register it with a token",
          );
        }
        const pin = found.oauth.pin;
        if (body.scope !== undefined && scopeWidens(body.scope, pin.scope)) {
          throw refused(
            "scope_widened",
            "The scope asks for more than the server offers",
          );
        }
        oauth = { ...pin, scope: body.scope ?? pin.scope };
      }
      const result = await store.create({
        ...check,
        workspaceId: caller.ownerId,
        id: newId(),
        name: body.name,
        url: body.url,
        authKind: body.auth_kind,
        oauth,
        bearerToken: body.auth_kind === "bearer" ? body.token : null,
        network,
      });
      switch (result.outcome) {
        case "created":
          return view(
            body.auth_kind !== "oauth"
              ? await readNewServer(result.record, check)
              : result.record,
          );
        case "name_taken":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            "Another MCP server already has that name",
            undefined,
            { reason_code: "name_taken" },
          );
        default:
          throw ACTOR_INACTIVE();
      }
    },

    async delete(
      caller: Caller,
      serverId: string,
    ): Promise<DeleteWorkspaceMcpServerResponse> {
      const check = await manager(caller);
      // Read first: once deleted, the URL its token is revoked at is gone.
      const server = await store.get(caller.ownerId, serverId);
      const result = await store.delete({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
      });
      if (result.outcome !== "deleted") throw notDone(result.outcome);
      await revoke(result.revocation, server);
      return { id: serverId };
    },

    async putBearerToken(
      caller: Caller,
      serverId: string,
      body: PutWorkspaceMcpBearerTokenRequest,
    ): Promise<WorkspaceMcpServer> {
      const check = await manager(caller);
      const result = await store.setBearerToken({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
        token: body.token,
      });
      if (result.outcome === "no_credential") throw NO_CREDENTIAL();
      if (result.outcome === "not_bearer") {
        throw refused(
          "not_bearer",
          "This server signs in with OAuth, not a static token",
        );
      }
      if (result.outcome !== "saved") throw notDone(result.outcome);
      return view(await readTools(result.record, check));
    },

    async putOAuthClient(
      caller: Caller,
      serverId: string,
      body: PutWorkspaceMcpOAuthClientRequest,
    ): Promise<WorkspaceMcpServer> {
      const check = await manager(caller);
      const pin = oauthOf(await existing(caller, serverId));
      const clientSecret = body.client_secret ?? null;
      const result = await store.setOAuthClient({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
        client: {
          registration: "manual",
          clientId: body.client_id,
          authMethod: manualAuthMethod(pin, clientSecret !== null),
        },
        clientSecret,
      });
      if (result.outcome === "not_oauth") {
        throw refused(
          "not_oauth",
          "This server takes a static token, not OAuth",
        );
      }
      if (result.outcome !== "saved") throw notDone(result.outcome);
      return view(result.record);
    },

    async saveToken(
      caller: Caller,
      serverId: string,
      body: PutWorkspaceMcpBearerTokenRequest,
      { check, subject }: Writer,
    ): Promise<WorkspaceMcpServerRecord> {
      const result = await store.setBearerToken({
        ...check,
        subject,
        workspaceId: caller.ownerId,
        serverId,
        token: body.token,
      });
      if (result.outcome === "no_credential") throw NO_CREDENTIAL();
      if (result.outcome === "not_bearer") {
        throw refused(
          "not_bearer",
          "This server signs in with OAuth, not a static token",
        );
      }
      if (result.outcome !== "saved") throw notDone(result.outcome);
      return result.record;
    },

    async startSignIn(
      caller: Caller,
      serverId: string,
      { check, subject }: Writer,
    ): Promise<StartWorkspaceMcpOAuthResponse> {
      const server = await existing(caller, serverId);
      const pin = oauthOf(server);
      const callback = redirectUri(serverId);
      let client = pin.client;
      let registered: {
        client: NonNullable<typeof client>;
        clientSecret: string | null;
      } | null = null;
      if (client === null) {
        if (pin.registrationEndpoint === null) {
          throw refused(
            "client_registration_required",
            "This server needs a client registered by hand; enter its client id first",
          );
        }
        registered = await remoteCall(() =>
          registerClient(remoteFor(server), pin, callback),
        );
        client = registered.client;
      }
      const state = randomBytes(32).toString("base64url");
      const { verifier, challenge } = pkcePair();
      const expiresAt = new Date(
        now().getTime() + WORKSPACE_MCP_OAUTH_FLOW_TTL_SECONDS * 1000,
      );
      const result = await store.beginFlow({
        ...check,
        subject,
        workspaceId: caller.ownerId,
        serverId,
        flowId: newId(),
        stateSha256: hashToken(state),
        expiresAt,
        verifier,
        expectedClientId: pin.client?.clientId ?? null,
        registered,
      });
      if (result.outcome === "client_changed") throw CONNECTION_CHANGED();
      if (result.outcome !== "started") throw notDone(result.outcome);
      return {
        authorization_url: authorizationUrl({
          pin,
          client,
          redirectUri: callback,
          state,
          challenge,
        }),
        expires_at: expiresAt.toISOString(),
      };
    },

    async finishSignIn(
      caller: Caller,
      serverId: string,
      body: CompleteWorkspaceMcpOAuthRequest,
      { check, subject }: Writer,
    ): Promise<WorkspaceMcpServerRecord> {
      const flowGone = () =>
        refused(
          "oauth_state_invalid",
          "This sign-in is not the one in progress; start it again",
        );
      const flow = await store.readFlow(caller.ownerId, serverId, subject);
      if (flow === null) throw flowGone();
      const server = await store.get(caller.ownerId, serverId);
      if (server === null) throw flowGone();
      const serverRemote = remoteFor(server);
      const sent = hashToken(body.state);
      if (
        sent.length !== flow.stateSha256.length ||
        !timingSafeEqual(sent, flow.stateSha256)
      ) {
        throw flowGone();
      }
      const at = now();
      if (flow.expiresAt <= at) {
        throw refused(
          "oauth_flow_expired",
          "The sign-in took too long; start it again",
        );
      }
      if (flow.startedByUserId !== check.actorUserId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Another person started this sign-in",
          undefined,
          { reason_code: "oauth_flow_other_user" },
        );
      }
      const { oauth } = flow;
      if (
        body.iss !== undefined
          ? body.iss !== oauth.issuer
          : oauth.issParameterSupported
      ) {
        throw refused(
          "issuer_mismatch",
          "The sign-in came back from another authorization server",
        );
      }
      const client = oauth.client;
      if (client === null) throw flowGone();
      const tokens = await remoteCall(() =>
        exchangeCode(serverRemote, {
          pin: oauth,
          client,
          clientSecret: flow.clientSecret,
          code: body.code,
          verifier: flow.verifier,
          redirectUri: redirectUri(serverId),
          now: at,
        }),
      );
      const revokeReceived = () =>
        revokeToken(serverRemote, {
          pin: oauth,
          client,
          clientSecret: flow.clientSecret,
          token: tokens.refreshToken ?? tokens.accessToken,
          hint: tokens.refreshToken === null ? "access_token" : "refresh_token",
        });
      if (tokens.scope !== null && scopeWidens(tokens.scope, oauth.scope)) {
        await revokeReceived();
        throw refused(
          "scope_widened",
          "The server granted more than was asked for",
        );
      }
      const result = await store.completeFlow({
        ...check,
        subject,
        workspaceId: caller.ownerId,
        serverId,
        flowId: flow.flowId,
        tokens: { ...tokens, scope: tokens.scope ?? oauth.scope },
        // After the exchange: one that ran past the expiry does not count.
        now: now(),
      });
      if (result.outcome !== "connected") {
        await revokeReceived();
        if (result.outcome === "actor_inactive") throw ACTOR_INACTIVE();
        throw flowGone();
      }
      return result.record;
    },

    async cut(
      caller: Caller,
      serverId: string,
      { check, subject }: Writer,
    ): Promise<{ record: WorkspaceMcpServerRecord; revoked: boolean | null }> {
      const result = await store.disconnect({
        ...check,
        subject,
        workspaceId: caller.ownerId,
        serverId,
      });
      if (result.outcome === "no_credential") throw NO_CREDENTIAL();
      if (result.outcome === "unsupported_kind") {
        throw refused(
          "auth_kind_unsupported",
          "This release does not support the server's authentication; delete the server, or upgrade",
        );
      }
      if (result.outcome !== "disconnected") throw notDone(result.outcome);
      return {
        record: result.record,
        revoked: await revoke(result.revocation, result.record),
      };
    },

    /**
     * Sets what the server's tools a tool no admin chose for gets, and the
     * admin's word by tool. Every named tool must be in the list last read.
     */
    async putTools(
      caller: Caller,
      serverId: string,
      request: PutWorkspaceMcpToolsRequest,
    ): Promise<PutWorkspaceMcpToolsResponse> {
      const check = await manager(caller);
      const saved = await store.setToolRules({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
        toolDefault: request.tool_default,
        choices: request.tool_choices,
      });
      if (saved.outcome === "tool_unknown") {
        throw new SessionServiceError(
          "BAD_REQUEST",
          `tool_choices.${saved.tool}: tool_unknown`,
          undefined,
          { field: `tool_choices.${saved.tool}`, reason_code: "tool_unknown" },
        );
      }
      if (saved.outcome !== "saved") throw notDone(saved.outcome);
      return { server: view(saved.record), receipt_id: saved.receiptId };
    },

    /** Whether an agent created from now on starts with the server on. */
    async putDefaultInstall(
      caller: Caller,
      serverId: string,
      request: PutWorkspaceMcpDefaultInstallRequest,
    ): Promise<PutWorkspaceMcpDefaultInstallResponse> {
      const check = await manager(caller);
      const saved = await store.setDefaultInstall({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
        defaultInstall: request.default_install,
      });
      if (saved.outcome !== "saved") throw notDone(saved.outcome);
      return { server: view(saved.record), receipt_id: saved.receiptId };
    },

    async refreshTools(
      caller: Caller,
      serverId: string,
    ): Promise<WorkspaceMcpServer> {
      const check = await manager(caller);
      const record = await existing(caller, serverId);
      const credential = await remoteCall(() =>
        credentialFor(record.workspaceId, record.id, WORKSPACE_MCP_WORKSPACE),
      );
      if (credential === null) {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "The server is not connected",
          undefined,
          { reason_code: "not_connected" },
        );
      }
      const token = tokenOf(credential);
      const listed = await remoteCall(() =>
        listTools(remoteFor(record), {
          url: record.url,
          serverName: record.name,
          token,
          now,
        }),
      );
      const saved = await store.saveTools({
        ...check,
        workspaceId: record.workspaceId,
        serverId: record.id,
        generation: record.connection.generation,
        ...listed,
        readAt: now(),
      });
      if (saved.outcome === "stale") throw CONNECTION_CHANGED();
      if (saved.outcome !== "saved") throw notDone(saved.outcome);
      return view(saved.record);
    },
  };
  // Saving a token, signing in and disconnecting are the same steps for
  // every subject; only who may take them differs (the Writer), so they are
  // not called from outside.
  const { saveToken, startSignIn, finishSignIn, cut, ...service } = all;
  const personal = personalMcpConnectionViewOf;
  const takesCredential = (record: WorkspaceMcpServerRecord) =>
    record.authKind === "oauth" || record.authKind === "bearer";

  return {
    ...service,

    async startOAuth(
      caller: Caller,
      serverId: string,
    ): Promise<StartWorkspaceMcpOAuthResponse> {
      return startSignIn(caller, serverId, await workspaceWriter(caller));
    },

    async completeOAuth(
      caller: Caller,
      serverId: string,
      body: CompleteWorkspaceMcpOAuthRequest,
    ): Promise<WorkspaceMcpServer> {
      const writer = await workspaceWriter(caller);
      const record = await finishSignIn(caller, serverId, body, writer);
      return view(await readTools(record, writer.check));
    },

    async disconnect(
      caller: Caller,
      serverId: string,
    ): Promise<DisconnectWorkspaceMcpServerResponse> {
      const cutOff = await cut(caller, serverId, await workspaceWriter(caller));
      return { server: view(cutOff.record), revoked: cutOff.revoked };
    },

    /** The workspace's servers that take a credential, with the caller's own connection. */
    async listPersonal(caller: Caller): Promise<PersonalMcpConnectionList> {
      const { subject } = await selfWriter(caller, false);
      const records = await store.list(caller.ownerId, subject);
      return { items: records.filter(takesCredential).map(personal) };
    },

    /** The caller's own static token for a `bearer` server; the server's tools are not read. */
    async putPersonalBearerToken(
      caller: Caller,
      serverId: string,
      body: PutWorkspaceMcpBearerTokenRequest,
    ): Promise<PersonalMcpConnection> {
      const writer = await selfWriter(caller);
      return personal(await saveToken(caller, serverId, body, writer));
    },

    async startPersonalOAuth(
      caller: Caller,
      serverId: string,
    ): Promise<StartWorkspaceMcpOAuthResponse> {
      return startSignIn(caller, serverId, await selfWriter(caller));
    },

    async completePersonalOAuth(
      caller: Caller,
      serverId: string,
      body: CompleteWorkspaceMcpOAuthRequest,
    ): Promise<PersonalMcpConnection> {
      const writer = await selfWriter(caller);
      return personal(await finishSignIn(caller, serverId, body, writer));
    },

    async disconnectPersonal(
      caller: Caller,
      serverId: string,
    ): Promise<DisconnectPersonalMcpConnectionResponse> {
      const cutOff = await cut(caller, serverId, await selfWriter(caller));
      return { connection: personal(cutOff.record), revoked: cutOff.revoked };
    },

    /** The agent's own static token for a `bearer` server; the server's tools are not read. */
    async putAgentBearerToken(
      caller: Caller,
      agentId: string,
      serverId: string,
      body: PutWorkspaceMcpBearerTokenRequest,
    ): Promise<void> {
      const writer = await agentWriter(caller, agentId);
      await saveToken(caller, serverId, body, writer);
    },

    async startAgentOAuth(
      caller: Caller,
      agentId: string,
      serverId: string,
    ): Promise<StartWorkspaceMcpOAuthResponse> {
      return startSignIn(caller, serverId, await agentWriter(caller, agentId));
    },

    async completeAgentOAuth(
      caller: Caller,
      agentId: string,
      serverId: string,
      body: CompleteWorkspaceMcpOAuthRequest,
    ): Promise<void> {
      const writer = await agentWriter(caller, agentId);
      await finishSignIn(caller, serverId, body, writer);
    },

    /** Whether the token was revoked at the server, as `disconnect` answers it. */
    async disconnectAgent(
      caller: Caller,
      agentId: string,
      serverId: string,
    ): Promise<boolean | null> {
      const writer = await agentWriter(caller, agentId);
      return (await cut(caller, serverId, writer)).revoked;
    },
  };
}

export type WorkspaceMcpService = ReturnType<typeof createWorkspaceMcpService>;
