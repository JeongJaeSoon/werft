import { timingSafeEqual } from "node:crypto";
import {
  type AgentId,
  type CompleteWorkspaceMcpOAuthRequest,
  type ConnectWorkspaceMcpServerRequest,
  type CreateWorkspaceMcpServerRequest,
  type DeleteWorkspaceMcpServerResponse,
  type DisconnectPersonalMcpConnectionResponse,
  type DisconnectWorkspaceMcpServerResponse,
  type DiscoverWorkspaceMcpServerResponse,
  isGoogleDriveMcp,
  type McpAccountFolders,
  type McpConnectionImpact,
  type PersonalMcpConnection,
  type PersonalMcpConnectionList,
  type PutMcpServiceAccountRequest,
  type PutWorkspaceMcpAcceptedAuthKindsRequest,
  type PutWorkspaceMcpAcceptedAuthKindsResponse,
  type PutWorkspaceMcpBearerTokenRequest,
  type PutWorkspaceMcpConnectionLayersRequest,
  type PutWorkspaceMcpDefaultInstallRequest,
  type PutWorkspaceMcpDefaultInstallResponse,
  type PutWorkspaceMcpOAuthClientRequest,
  type PutWorkspaceMcpToolsRequest,
  type PutWorkspaceMcpToolsResponse,
  type StartWorkspaceMcpOAuthResponse,
  type TurnOnPersonalMcpToolsRequest,
  type UserId,
  WORKSPACE_MCP_OAUTH_FLOW_TTL_SECONDS,
  WORKSPACE_MCP_RESERVED_NAMES,
  WORKSPACE_MCP_URL_MAX,
  type WorkspaceMcpServer,
  type WorkspaceMcpServerList,
} from "@werft-ai/contracts";
import { mint } from "@werft-ai/system";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  requirePermitted,
  requirePermittedOnceConfirmed,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../../access-control/index.ts";
import { hashToken } from "../../token-hash.ts";
import type { McpTokenRevocationStore } from "../ports/mcp-token-revocations.ts";
import {
  type ManagerCheck,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpCredential,
  type WorkspaceMcpImpactStore,
  type WorkspaceMcpListedTools,
  type WorkspaceMcpNetwork,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpRecordNetwork,
  type WorkspaceMcpRevocation,
  type WorkspaceMcpServerNetwork,
  type WorkspaceMcpServerRecord,
  type WorkspaceMcpStore,
  type WorkspaceMcpSubject,
} from "../ports/workspace-mcp-store.ts";
import { createMcpAccountSteps, tokenOf } from "./account-steps.ts";
import { createWorkspaceMcpCredentials } from "./credentials.ts";
import { googleDriveAccount } from "./google-drive.ts";
import { createWorkspaceMcpNetwork } from "./network.ts";
import {
  CONNECTION_CHANGED,
  LAYER_OFF,
  NO_CREDENTIAL,
  notDone,
  refused,
  remoteCall,
  SAVED_SINCE,
  toolRefused,
  UNCHECKED,
  WOULD_DISCONNECT,
} from "./refusals.ts";
import {
  authorizationUrl,
  discover,
  exchangeCode,
  manualAuthMethod,
  pkcePair,
  registerClient,
  revokeToken,
  sameIssuer,
  scopeWidens,
  type WorkspaceMcpRemoteDeps,
  WorkspaceMcpRemoteError,
} from "./remote.ts";
import { mcpAddressUnfinished, mcpAddressWithQuery } from "./server-shape.ts";
import {
  personalMcpConnectionViewOf,
  toolChangesView,
  workspaceMcpServerViewOf,
} from "./server-view.ts";
import { createTokenRevoker } from "./token-revoker.ts";

// Workspace MCP servers: owners
// register, connect and disconnect them from a console session; any member
// reads them. No message or detail below carries a credential or an
// upstream body.

export type WorkspaceMcpServiceDeps = {
  authorization: AuthorizationPolicy;
  store: WorkspaceMcpStore;
  /** Tokens set aside to be revoked; none without a secret store. */
  tokenRevocations?: McpTokenRevocationStore | null;
  /** Absent where nothing asks what uses a connection. */
  impact?: WorkspaceMcpImpactStore;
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
  /** Hears a revocation that failed after the change it follows was stored. */
  logger?: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
  now?: () => Date;
  newId?: () => string;
};

/** Where a server's requests go: the check under way for an unchecked one. */
const reached = (server: WorkspaceMcpServerRecord) => ({
  url: server.url,
  network:
    server.network === "unchecked"
      ? (server.oauth?.checked?.network ?? null)
      : server.network,
});

/**
 * Who writes which connection: an owner the workspace's, an agent's manager
 * the agent's, a person their own.
 */
type Writer = { check: ManagerCheck; subject: WorkspaceMcpSubject };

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
    return changedBy(caller);
  }

  /** `manager`, for a change whose `checks` may ask about a private address. */
  function managerOnceConfirmed<T>(
    caller: Caller,
    checks: () => Promise<T>,
  ): Promise<T & { check: ManagerCheck }> {
    return requirePermittedOnceConfirmed(
      authorization,
      caller,
      "workspace.manage",
      { kind: "workspace", id: caller.ownerId },
      async () => {
        const check = changedBy(caller);
        return { ...(await checks()), check };
      },
    );
  }

  function changedBy(caller: Caller): ManagerCheck {
    const userId = caller.actor?.userId;
    if (consoleUserOf(caller) === null || !userId) {
      throw consoleSessionRequired(
        "Workspace MCP servers are changed from a signed-in console session, not with an API key",
      );
    }
    if (!deps.secretStoreOn) throw SECRET_STORE_OFF();
    return { principal: caller, actorUserId: userId };
  }

  async function existing(
    caller: Caller,
    serverId: string,
    subject?: WorkspaceMcpSubject,
  ) {
    const record = await store.get(caller.ownerId, serverId, subject);
    if (record === null) throw NOT_FOUND();
    return record;
  }

  async function existingChecked(...of: Parameters<typeof existing>) {
    const record = await existing(...of);
    if (record.network === "unchecked") throw UNCHECKED();
    return record;
  }

  // For a write whose store judges who may see the server: a missing one is
  // left to it.
  async function refuseUnchecked(caller: Caller, serverId: string) {
    const record = await store.get(caller.ownerId, serverId);
    if (record?.network === "unchecked") throw UNCHECKED();
  }

  function oauthOf(record: WorkspaceMcpServerRecord): WorkspaceMcpOAuthPin {
    if (record.authKind === "none") throw NO_CREDENTIAL();
    if (record.oauth === null || !record.acceptedAuthKinds.includes("oauth")) {
      throw refused("not_oauth", "This server takes a static token, not OAuth");
    }
    return record.oauth;
  }

  /** The server's OAuth metadata as discovery reads it now, to pin. */
  async function discoveredPin(
    server: { url: string; network: WorkspaceMcpRecordNetwork },
    scope?: string,
  ): Promise<WorkspaceMcpOAuthPin> {
    const found = await remoteCall(() =>
      discover(remoteFor(server), server.url),
    );
    if (found.oauth === null) {
      throw refused(
        "oauth_unavailable",
        "The server publishes no OAuth metadata; register it with a token",
      );
    }
    const pin = found.oauth.pin;
    if (scope !== undefined && scopeWidens(scope, pin.scope)) {
      throw refused(
        "scope_widened",
        "The scope asks for more than the server offers",
      );
    }
    return { ...pin, scope: scope ?? pin.scope };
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

  /** What a change to what the server takes answers, once stored. */
  async function answerTaken(
    saved: Awaited<ReturnType<typeof store.setAcceptedAuthKinds>>,
  ): Promise<PutWorkspaceMcpAcceptedAuthKindsResponse> {
    if (saved.outcome === "stale") throw SAVED_SINCE();
    if (saved.outcome === "would_disconnect") {
      throw WOULD_DISCONNECT(saved.connections);
    }
    if (saved.outcome === "unsupported_kind") {
      throw refused(
        "auth_kind_unsupported",
        "This release does not support the server's authentication; delete the server, or upgrade",
      );
    }
    if (saved.outcome === "oauth_unknown") throw CONNECTION_CHANGED();
    if (saved.outcome !== "saved") throw notDone(saved.outcome);
    await revokeDropped(saved.revocations, saved.record);
    return {
      server: view(saved.record),
      receipt_id: saved.receiptId,
      disconnected: saved.disconnected,
    };
  }

  /** Best effort, after the commit that took the token out. */
  async function revoke(
    revocation: WorkspaceMcpRevocation | null,
    server: { url: string; network: WorkspaceMcpRecordNetwork } | null,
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

  const { revokeBooked, revokeDue } = createTokenRevoker(deps, remoteFor);

  /**
   * Asks the authorization server to revoke what a stored change took out.
   * Best effort: a failure is logged and the change stands.
   */
  async function revokeDropped(
    revocations: readonly (WorkspaceMcpRevocation | null)[],
    server: WorkspaceMcpServerRecord,
  ): Promise<void> {
    for (const revocation of revocations) {
      const revoked = await revoke(revocation, server).catch(() => false);
      if (revoked === false) {
        deps.logger?.warn("A workspace MCP token was not revoked", {
          server_id: server.id,
        });
      }
    }
  }

  const { connectedToken, listedNow, saveServiceAccount, foldersOf, impactOf } =
    createMcpAccountSteps({
      store,
      impact: deps.impact,
      remoteFor,
      credentialFor,
      existingChecked,
      oauthOf,
      revokeDropped,
      now,
    });

  /**
   * Reads the tool list with the subject's stored credential, for that
   * subject's list; a failure, or a connection that changed meanwhile,
   * leaves the list as it was.
   */
  async function readTools(
    record: WorkspaceMcpServerRecord,
    { check, subject }: { check: ManagerCheck | null } & Omit<Writer, "check">,
  ): Promise<WorkspaceMcpServerRecord> {
    let credential: WorkspaceMcpCredential | null;
    try {
      credential = await credentialFor(record.workspaceId, record.id, subject);
    } catch (error) {
      if (error instanceof WorkspaceMcpRemoteError) return record;
      throw error;
    }
    if (credential === null) return record;
    const token = tokenOf(credential);
    try {
      const listed = await listedNow(record, { token });
      const saved = await store.saveTools({
        check,
        subject,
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
      return await readTools(record, {
        check,
        subject: WORKSPACE_MCP_WORKSPACE,
      });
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
      await requirePermitted(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const reader = consoleUserOf(caller);
      const [records, using] = await Promise.all([
        store.list(caller.ownerId),
        reader && store.agentsUsing(caller.ownerId, reader.id),
      ]);
      return {
        items: records.map((record) => ({
          ...view(record),
          agents: using?.get(record.id) ?? [],
        })),
      };
    },

    async discover(
      caller: Caller,
      url: string,
      acknowledgePrivate = false,
    ): Promise<DiscoverWorkspaceMcpServerResponse> {
      const { network } = await managerOnceConfirmed(caller, async () => {
        checkUrl(url);
        // Discovery sends the server a request, so it is judged as
        // registration is.
        return { network: await judgedNetwork(url, acknowledgePrivate) };
      });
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
      const { check, network } = await managerOnceConfirmed(
        caller,
        async () => {
          if (
            (WORKSPACE_MCP_RESERVED_NAMES as readonly string[]).includes(
              body.name,
            )
          ) {
            throw refused(
              "name_reserved",
              "The platform uses that server name itself",
            );
          }
          checkUrl(body.url);
          // Before anything is sent to it, whatever it signs in with.
          return {
            network: await judgedNetwork(
              body.url,
              body.acknowledge_private === true,
            ),
          };
        },
      );
      let oauth: WorkspaceMcpOAuthPin | null = null;
      if (body.auth_kind === "oauth") {
        oauth = await discoveredPin({ url: body.url, network }, body.scope);
      }
      const accepted =
        "accepted_auth_kinds" in body
          ? (body.accepted_auth_kinds ?? null)
          : null;
      if (accepted?.some((kind) => kind === body.auth_kind) === false) {
        throw refused(
          "accepted_auth_kinds_invalid",
          "accepted_auth_kinds must name the server's own auth_kind",
        );
      }
      // A token server others may sign in to with OAuth keeps its metadata.
      if (oauth === null && accepted?.includes("oauth")) {
        oauth = await discoveredPin({ url: body.url, network });
      }
      const result = await store.create({
        ...check,
        acceptedAuthKinds: accepted,
        connectionLayers:
          "connection_layers" in body ? body.connection_layers : undefined,
        workspaceId: caller.ownerId,
        id: newId(),
        name: body.name,
        url: body.url,
        authKind: body.auth_kind,
        oauth,
        bearerToken: body.auth_kind === "bearer" ? (body.token ?? null) : null,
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

    /**
     * Connects an imported server to this installation by the steps
     * registering takes. It stays unchecked, and unused, until the last one:
     * a sign-in finishes it through the OAuth routes.
     */
    async connect(
      caller: Caller,
      serverId: string,
      body: ConnectWorkspaceMcpServerRequest,
    ): Promise<WorkspaceMcpServer> {
      const { check, record, url, network } = await managerOnceConfirmed(
        caller,
        async () => {
          const record = await existing(caller, serverId);
          if (record.network !== "unchecked") {
            throw refused("already_checked", "The server is connected already");
          }
          const { url_query } = body;
          if (url_query === undefined && mcpAddressUnfinished(record.url)) {
            throw refused(
              "address_unfinished",
              "The settings file did not carry what follows the ? of this server's address; send it as url_query, empty when there is none",
            );
          }
          const url =
            url_query === undefined
              ? record.url
              : mcpAddressWithQuery(record.url, url_query);
          if (url.length > WORKSPACE_MCP_URL_MAX) {
            throw refused("url_invalid", "The URL is too long");
          }
          if (
            record.authKind !== "none" &&
            record.acceptedAuthKinds.length === 0
          ) {
            throw refused(
              "auth_kind_unsupported",
              "This release does not support the server's authentication; delete the server, or upgrade",
            );
          }
          checkUrl(url);
          const network = await judgedNetwork(
            url,
            body.acknowledge_private === true,
          );
          return { record, url, network };
        },
      );
      const { acceptedAuthKinds: kinds } = record;
      const open = record.authKind === "none";
      const server = { url, network };
      let oauth: WorkspaceMcpOAuthPin | null = null;
      if (kinds.includes("oauth")) {
        const found = await discoveredPin(server);
        const held = record.oauth;
        oauth = {
          ...found,
          client: held?.issuer === found.issuer ? held.client : null,
        };
      }
      const asWorkspace = open || record.connectionLayers.includes("workspace");
      const given = open ? null : (body.token ?? null);
      if (given !== null) {
        if (!asWorkspace) throw LAYER_OFF(WORKSPACE_MCP_WORKSPACE);
        if (!kinds.includes("bearer")) {
          throw refused(
            "not_bearer",
            "This server signs in with OAuth and takes nothing typed in",
          );
        }
      } else if (asWorkspace && !open) {
        if (oauth === null) {
          throw refused(
            "token_required",
            "Connecting this server needs its key",
          );
        }
        const pinned = await store.pinCheck({
          ...check,
          workspaceId: record.workspaceId,
          serverId: record.id,
          url,
          oauth: { ...oauth, checked: { network } },
        });
        if (pinned.outcome !== "pinned") {
          if (pinned.outcome === "already_checked") throw CONNECTION_CHANGED();
          throw notDone(pinned.outcome);
        }
        return view(pinned.record);
      }
      const listed = asWorkspace
        ? await remoteCall(() =>
            listedNow(record, {
              at: server,
              token: given,
            }),
          )
        : null;
      const saved = await store.finishCheck({
        ...check,
        workspaceId: record.workspaceId,
        serverId: record.id,
        url,
        network,
        oauth,
        bearerToken: given,
        listed: listed === null ? null : { ...listed, readAt: now() },
      });
      if (saved.outcome !== "checked") {
        if (saved.outcome === "already_checked") throw CONNECTION_CHANGED();
        throw notDone(saved.outcome);
      }
      return view(saved.record);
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
      await refuseUnchecked(caller, serverId);
      const result = await store.setBearerToken({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
        token: body.token,
      });
      if (result.outcome === "no_credential") throw NO_CREDENTIAL();
      if (result.outcome === "layer_off") {
        throw LAYER_OFF(WORKSPACE_MCP_WORKSPACE);
      }
      if (result.outcome === "not_bearer") {
        throw refused(
          "not_bearer",
          "This server signs in with OAuth, not a static token",
        );
      }
      if (result.outcome !== "saved") throw notDone(result.outcome);
      // The OAuth sign-in the token replaced, after the commit.
      await revokeDropped([result.revocation], result.record);
      return view(
        await readTools(result.record, {
          check,
          subject: WORKSPACE_MCP_WORKSPACE,
        }),
      );
    },

    async putOAuthClient(
      caller: Caller,
      serverId: string,
      body: PutWorkspaceMcpOAuthClientRequest,
    ): Promise<WorkspaceMcpServer> {
      const check = await manager(caller);
      const record = await existing(caller, serverId);
      if (record.network === "unchecked" && !record.oauth?.checked) {
        throw UNCHECKED();
      }
      const pin = oauthOf(record);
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
      await refuseUnchecked(caller, serverId);
      const result = await store.setBearerToken({
        ...check,
        subject,
        workspaceId: caller.ownerId,
        serverId,
        token: body.token,
      });
      if (result.outcome === "no_credential") throw NO_CREDENTIAL();
      if (result.outcome === "layer_off") throw LAYER_OFF(subject);
      if (result.outcome === "not_bearer") {
        throw refused(
          "not_bearer",
          "This server signs in with OAuth, not a static token",
        );
      }
      if (result.outcome !== "saved") throw notDone(result.outcome);
      // The OAuth sign-in the token replaced, after the commit.
      await revokeDropped([result.revocation], result.record);
      return result.record;
    },

    async startSignIn(
      caller: Caller,
      serverId: string,
      { check, subject }: Writer,
    ): Promise<StartWorkspaceMcpOAuthResponse> {
      const server = await existing(caller, serverId);
      if (
        server.network === "unchecked" &&
        (subject.kind !== "workspace" || !server.oauth?.checked)
      ) {
        throw UNCHECKED();
      }
      const pin = oauthOf(server);
      // Before a client is registered at the authorization server for it.
      if (!server.connectionLayers.includes(subject.kind)) {
        throw LAYER_OFF(subject);
      }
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
          registerClient(remoteFor(reached(server)), pin, callback),
        );
        client = registered.client;
      }
      const state = mint("connectCheck");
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
      if (result.outcome === "layer_off") throw LAYER_OFF(subject);
      if (result.outcome === "not_oauth") {
        throw refused(
          "not_oauth",
          "This server takes a static token, not OAuth",
        );
      }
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
    ): Promise<{ record: WorkspaceMcpServerRecord; toolsRead: boolean }> {
      const flowGone = () =>
        refused(
          "oauth_state_invalid",
          "This sign-in is not the one in progress; start it again",
        );
      const flow = await store.readFlow(caller.ownerId, serverId, subject);
      if (flow === null) throw flowGone();
      const server = await store.get(caller.ownerId, serverId);
      if (server === null) throw flowGone();
      const unchecked = server.network === "unchecked";
      // Judged again: the name may resolve elsewhere than when asked.
      let network: WorkspaceMcpNetwork | null = null;
      if (unchecked) {
        const asked = server.oauth?.checked;
        if (subject.kind !== "workspace" || !asked) throw UNCHECKED();
        checkUrl(server.url);
        network = await judgedNetwork(server.url, asked.network === "private");
      }
      const target =
        network === null ? reached(server) : { url: server.url, network };
      const serverRemote = remoteFor(target);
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
          ? !sameIssuer(body.iss, oauth.issuer)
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
      let checked:
        | { network: WorkspaceMcpNetwork; listed: WorkspaceMcpListedTools }
        | undefined;
      if (network !== null) {
        try {
          const listed = await remoteCall(() =>
            listedNow(server, {
              at: { url: server.url, network },
              token: tokens.accessToken,
            }),
          );
          checked = { network, listed: { ...listed, readAt: now() } };
        } catch (error) {
          await revokeReceived();
          throw error;
        }
      }
      // Connected is said only of an account that carried out a call.
      let email: string | null = null;
      if (isGoogleDriveMcp(server.url)) {
        try {
          const { accessToken: token } = tokens;
          email = await remoteCall(() =>
            googleDriveAccount(serverRemote, { url: server.url, token }),
          );
        } catch (error) {
          await revokeReceived();
          throw error;
        }
      }
      const result = await store.completeFlow({
        ...(checked === undefined ? {} : { checked }),
        email,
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
      return { record: result.record, toolsRead: unchecked };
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
        revoked: await revokeBooked(result.revocationId),
      };
    },

    revokeDue,

    /**
     * Sets what the server's tools a tool no owner chose for gets, and the
     * owner's word by tool. Every named tool must be in the list last read.
     */
    async putTools(
      caller: Caller,
      serverId: string,
      request: PutWorkspaceMcpToolsRequest,
    ): Promise<PutWorkspaceMcpToolsResponse> {
      const check = await manager(caller);
      // A save before the first read would drop the choices imported with it.
      await refuseUnchecked(caller, serverId);
      const saved = await store.setToolRules({
        ...check,
        workspaceId: caller.ownerId,
        serverId,
        toolDefault: request.tool_default,
        choices: request.tool_choices,
        expected: {
          toolDefault: request.expected_tool_default,
          choices: request.expected_tool_choices,
        },
      });
      if (saved.outcome === "stale") throw SAVED_SINCE();
      if ("tool" in saved) throw toolRefused("tool_choices", saved);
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

    /**
     * Sets the kinds of sign-in the server takes. One taken out disconnects
     * every connection made with it, once the caller acknowledged that.
     */
    async putAcceptedAuthKinds(
      caller: Caller,
      serverId: string,
      request: PutWorkspaceMcpAcceptedAuthKindsRequest,
    ): Promise<PutWorkspaceMcpAcceptedAuthKindsResponse> {
      const check = await manager(caller);
      const record = await existingChecked(caller, serverId);
      if (record.authKind === "none") throw NO_CREDENTIAL();
      // Read before anything is stored: a server whose metadata cannot be
      // read keeps the kinds it takes now.
      const oauth =
        record.oauth === null && request.accepted_auth_kinds.includes("oauth")
          ? await discoveredPin(record)
          : null;
      return answerTaken(
        await store.setAcceptedAuthKinds({
          ...check,
          workspaceId: caller.ownerId,
          serverId,
          accepted: request.accepted_auth_kinds,
          expectedAccepted: request.expected_accepted_auth_kinds,
          oauth,
          acknowledgeDisconnects: request.acknowledge_disconnects === true,
        }),
      );
    },

    /** Whose connections the server takes: a layer turned off loses its own. */
    async putConnectionLayers(
      caller: Caller,
      serverId: string,
      request: PutWorkspaceMcpConnectionLayersRequest,
    ): Promise<PutWorkspaceMcpAcceptedAuthKindsResponse> {
      const check = await manager(caller);
      const record = await existing(caller, serverId);
      if (record.authKind === "none") throw NO_CREDENTIAL();
      return answerTaken(
        await store.setAcceptedAuthKinds({
          ...check,
          workspaceId: caller.ownerId,
          serverId,
          layers: request.connection_layers,
          expectedLayers: request.expected_connection_layers,
          oauth: null,
          acknowledgeDisconnects: request.acknowledge_disconnects === true,
        }),
      );
    },

    async readAgain(
      caller: Caller,
      serverId: string,
      { check, subject }: Writer,
    ): Promise<{
      record: WorkspaceMcpServerRecord;
      changes: ReturnType<typeof toolChangesView>;
    }> {
      const record = await existingChecked(caller, serverId, subject);
      const token = await connectedToken(record, subject);
      const listed = await remoteCall(() => listedNow(record, { token }));
      const saved = await store.saveTools({
        check,
        subject,
        workspaceId: record.workspaceId,
        serverId: record.id,
        generation: record.connection.generation,
        ...listed,
        readAt: now(),
      });
      if (saved.outcome === "stale") throw CONNECTION_CHANGED();
      if (saved.outcome !== "saved") throw notDone(saved.outcome);
      return { record: saved.record, changes: toolChangesView(saved.changes) };
    },
  };
  // Saving a token, signing in, reading the tools and disconnecting are the
  // same steps for every subject; only who may take them differs (the
  // Writer), so they are not called from outside.
  const { saveToken, startSignIn, finishSignIn, readAgain, cut, ...service } =
    all;
  const personal = personalMcpConnectionViewOf;
  const takesPersonal = (record: WorkspaceMcpServerRecord) =>
    record.network !== "unchecked" &&
    record.acceptedAuthKinds.length > 0 &&
    record.connectionLayers.includes("user");

  /**
   * The caller, for a server some agent they may use has on: without one it
   * is no server to them, unless they connected it while there was one, and
   * then theirs is only to disconnect.
   */
  async function personalWriter(
    caller: Caller,
    serverId: string,
    disconnects = false,
  ): Promise<Writer> {
    const writer = await selfWriter(caller);
    const { ownerId } = caller;
    const { actorUserId } = writer.check;
    if ((await store.serversOnForPerson(ownerId, actorUserId)).has(serverId)) {
      return writer;
    }
    const record = await store.get(ownerId, serverId, writer.subject);
    if (record === null || record.connection.state === "none") {
      throw NOT_FOUND();
    }
    if (disconnects) return writer;
    throw refused(
      "no_agent",
      "No agent you can use has this server on: your connection can only be disconnected",
    );
  }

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
      const { record, toolsRead } = await finishSignIn(
        caller,
        serverId,
        body,
        writer,
      );
      return view(toolsRead ? record : await readTools(record, writer));
    },

    async disconnect(
      caller: Caller,
      serverId: string,
    ): Promise<DisconnectWorkspaceMcpServerResponse> {
      const cutOff = await cut(caller, serverId, await workspaceWriter(caller));
      return { server: view(cutOff.record), revoked: cutOff.revoked };
    },

    async putServiceAccount(
      caller: Caller,
      serverId: string,
      body: PutMcpServiceAccountRequest,
    ): Promise<WorkspaceMcpServer> {
      const writer = await workspaceWriter(caller);
      const saved = await saveServiceAccount(caller, serverId, body, writer);
      return view(await readTools(saved, writer));
    },

    async listFolders(
      caller: Caller,
      serverId: string,
    ): Promise<McpAccountFolders> {
      const { subject } = await workspaceWriter(caller);
      return foldersOf(caller, serverId, subject);
    },

    async getImpact(
      caller: Caller,
      serverId: string,
    ): Promise<McpConnectionImpact> {
      await workspaceWriter(caller);
      return impactOf(caller, serverId, { kind: "workspace" });
    },

    /**
     * The server's own icon, for anyone signed in to the workspace: they see
     * the server where they connect their own account.
     */
    async readIcon(caller: Caller, serverId: string) {
      await selfWriter(caller, false);
      const icon = await store.readIcon(caller.ownerId, serverId);
      if (icon === null) throw NOT_FOUND();
      return icon;
    },

    async refreshTools(
      caller: Caller,
      serverId: string,
    ): Promise<WorkspaceMcpServer> {
      const writer = await workspaceWriter(caller);
      const { record, changes } = await readAgain(caller, serverId, writer);
      return { ...view(record), ...changes };
    },

    /**
     * The servers the caller may connect their own account to, and each they
     * connected already, whether or not it can be used now.
     */
    async listPersonal(caller: Caller): Promise<PersonalMcpConnectionList> {
      const { check, subject } = await selfWriter(caller, false);
      const { ownerId } = caller;
      const records = await store.list(ownerId, subject);
      const on = await store.serversOnForPerson(ownerId, check.actorUserId);
      return {
        items: records.flatMap((record) => {
          const unusable = !takesPersonal(record)
            ? "layer_off"
            : on.has(record.id)
              ? null
              : "no_agent";
          return unusable === null || record.connection.state !== "none"
            ? [personal(record, unusable)]
            : [];
        }),
      };
    },

    /** The caller's own static token for a server that takes one. */
    async putPersonalBearerToken(
      caller: Caller,
      serverId: string,
      body: PutWorkspaceMcpBearerTokenRequest,
    ): Promise<PersonalMcpConnection> {
      const writer = await personalWriter(caller, serverId);
      const saved = await saveToken(caller, serverId, body, writer);
      return personal(await readTools(saved, writer));
    },

    /** Reads the server's tools again with the caller's own connection. */
    async refreshPersonalTools(
      caller: Caller,
      serverId: string,
    ): Promise<PersonalMcpConnection> {
      const writer = await personalWriter(caller, serverId);
      const { record, changes } = await readAgain(caller, serverId, writer);
      return { ...personal(record), ...changes };
    },

    /** Turns on tools that are off in the caller's own list. */
    async turnOnPersonalTools(
      caller: Caller,
      serverId: string,
      { tools }: TurnOnPersonalMcpToolsRequest,
    ): Promise<PersonalMcpConnection> {
      const { check } = await personalWriter(caller, serverId);
      const saved = await store.turnOnOwnTools({
        ...check,
        subject: { kind: "user", userId: check.actorUserId as UserId },
        workspaceId: caller.ownerId,
        serverId,
        tools,
      });
      if ("tool" in saved) throw toolRefused("tools", saved);
      if (saved.outcome !== "saved") throw notDone(saved.outcome);
      return personal(saved.record);
    },

    async startPersonalOAuth(
      caller: Caller,
      serverId: string,
    ): Promise<StartWorkspaceMcpOAuthResponse> {
      const writer = await personalWriter(caller, serverId);
      return startSignIn(caller, serverId, writer);
    },

    async completePersonalOAuth(
      caller: Caller,
      serverId: string,
      body: CompleteWorkspaceMcpOAuthRequest,
    ): Promise<PersonalMcpConnection> {
      const writer = await personalWriter(caller, serverId);
      const { record } = await finishSignIn(caller, serverId, body, writer);
      return personal(await readTools(record, writer));
    },

    async disconnectPersonal(
      caller: Caller,
      serverId: string,
    ): Promise<DisconnectPersonalMcpConnectionResponse> {
      const writer = await personalWriter(caller, serverId, true);
      const cutOff = await cut(caller, serverId, writer);
      return { connection: personal(cutOff.record), revoked: cutOff.revoked };
    },

    /** The agent's own static token for a `bearer` server. */
    async putAgentBearerToken(
      caller: Caller,
      agentId: string,
      serverId: string,
      body: PutWorkspaceMcpBearerTokenRequest,
    ): Promise<void> {
      const writer = await agentWriter(caller, agentId);
      await readTools(await saveToken(caller, serverId, body, writer), writer);
    },

    async putAgentServiceAccount(
      caller: Caller,
      agentId: string,
      serverId: string,
      body: PutMcpServiceAccountRequest,
    ): Promise<void> {
      const writer = await agentWriter(caller, agentId);
      await readTools(
        await saveServiceAccount(caller, serverId, body, writer),
        writer,
      );
    },

    async listAgentFolders(
      caller: Caller,
      agentId: string,
      serverId: string,
    ): Promise<McpAccountFolders> {
      const { subject } = await agentWriter(caller, agentId);
      return foldersOf(caller, serverId, subject);
    },

    async getAgentImpact(
      caller: Caller,
      agentId: string,
      serverId: string,
    ): Promise<McpConnectionImpact> {
      await agentWriter(caller, agentId);
      return impactOf(caller, serverId, {
        kind: "agent",
        agentId: agentId as AgentId,
      });
    },

    /**
     * Reads the server's tools again with the agent's own connection, and
     * answers what changed: `agent_connection` of the agent's tab says it.
     */
    async refreshAgentTools(
      caller: Caller,
      agentId: string,
      serverId: string,
    ): Promise<ReturnType<typeof toolChangesView>> {
      const writer = await agentWriter(caller, agentId);
      return (await readAgain(caller, serverId, writer)).changes;
    },

    /**
     * Reads the tools of every agent's connection that has no list since it
     * was made: one from before lists were kept, or whose read then failed.
     * One that fails again is left for its manager to read. Until its list is
     * read an agent's account offers no tools, so a start need not wait for
     * this: it never rejects.
     */
    async readUnreadAgentTools(): Promise<void> {
      try {
        for (const {
          workspaceId,
          serverId,
          agentId,
        } of await store.agentListsUnread()) {
          const subject = { kind: "agent", agentId } as const;
          const record = await store.get(workspaceId, serverId, subject);
          if (record !== null)
            await readTools(record, { check: null, subject });
        }
      } catch (error) {
        deps.logger?.warn("Agents' MCP tool lists could not be read", {
          error_name: error instanceof Error ? error.name : typeof error,
        });
      }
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
      const { record } = await finishSignIn(caller, serverId, body, writer);
      await readTools(record, writer);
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
