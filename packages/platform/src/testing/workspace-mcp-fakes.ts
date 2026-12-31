import {
  WORKSPACE_MCP_CONNECTION_LAYERS,
  type WorkspaceMcpConnectionLayer,
} from "@werft-ai/contracts";
import type { Photo } from "../access-control/ports/profile-store.ts";
import type {
  McpTokenRevocationStore,
  McpTokenRevocationTry,
} from "../extensions/ports/mcp-token-revocations.ts";
import {
  type OutboundHttp,
  type OutboundRequest,
  type OutboundResponse,
  type ServiceAccountKey,
  savedToolWords,
  toolListIsWhole,
  type WorkspaceMcpConnectionAuthKind,
  type WorkspaceMcpCredential,
  type WorkspaceMcpFlow,
  type WorkspaceMcpPerson,
  type WorkspaceMcpRevocation,
  type WorkspaceMcpServerRecord,
  type WorkspaceMcpStore,
  type WorkspaceMcpSubject,
  workspaceMcpAcceptedAuthKinds,
} from "../extensions/ports/workspace-mcp-store.ts";

export const FAKE_MCP_URL = "https://mcp.example.com/v1/mcp";
export const FAKE_ISSUER = "https://auth.example.com";
const RESOURCE_METADATA =
  "https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp";

type Answer = {
  status: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  bytes?: Uint8Array;
};

export type FakeRemoteOptions = {
  /** The icons `serverInfo` names now. */
  icons?: () => unknown[];
  /** What the server's own `/icon.png` answers. */
  iconFile?: () => Answer;
  /** False: the server asks for no OAuth and takes the static tokens in `accepted`. */
  oauth?: boolean;
  resource?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  token?: (form: URLSearchParams) => Answer;
  registration?: () => Answer;
  toolPages?: unknown[][];
  /** The one page of tools an accepted credential is shown; undefined shows `toolPages`. */
  toolsOf?: (credential: string) => unknown[] | undefined;
  /** The cursor after page `at`; by default the next page's, none after the last. */
  toolCursor?: (at: number) => string | undefined;
  /** Answer MCP requests as an event stream. */
  sse?: boolean;
  accepted?: string[];
  /**
   * A public server, as DeepWiki is: a request with no Authorization is
   * answered, and one with any is refused.
   */
  anonymous?: boolean;
};

function answer({
  status,
  json,
  text,
  headers,
  bytes,
}: Answer): OutboundResponse {
  const body = json === undefined ? (text ?? "") : JSON.stringify(json);
  return {
    status,
    text: body,
    ...(bytes === undefined ? {} : { bytes }),
    headers: new Headers({
      ...(json === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    }),
  };
}

/**
 * A remote MCP server and its authorization server, as control-host's
 * outbound client sees them. Every request is kept in `requests`.
 */
export function fakeRemote(options: FakeRemoteOptions = {}) {
  const oauth = options.oauth ?? true;
  const requests: OutboundRequest[] = [];
  const accepted = new Set(options.accepted ?? []);
  const revoked: string[] = [];
  let issued = 0;

  const issue = (scope: string | null): Answer => {
    issued += 1;
    const access = `fake-access-${issued}`;
    accepted.add(access);
    return {
      status: 200,
      json: {
        access_token: access,
        token_type: "Bearer",
        refresh_token: `fake-refresh-${issued}`,
        expires_in: 3600,
        ...(scope === null ? {} : { scope }),
      },
    };
  };
  const tokenAnswer =
    options.token ??
    ((form: URLSearchParams) =>
      form.get("grant_type") === "authorization_code" ||
      form.get("grant_type") === "refresh_token"
        ? issue("read:issues")
        : { status: 400, json: { error: "unsupported_grant_type" } });

  const mcp = (request: OutboundRequest): Answer => {
    const bearer = request.headers?.Authorization?.replace(/^Bearer /, "");
    const open = options.anonymous === true && bearer === undefined;
    if (
      !open &&
      (options.anonymous === true ||
        bearer === undefined ||
        !accepted.has(bearer))
    ) {
      return {
        status: 401,
        text: "",
        headers: oauth
          ? {
              "WWW-Authenticate": `Bearer resource_metadata="${RESOURCE_METADATA}", scope="read:issues"`,
            }
          : {},
      };
    }
    const message = JSON.parse(request.body ?? "{}") as {
      id?: number;
      method: string;
      params?: { cursor?: string };
    };
    const reply = (
      result: unknown,
      headers: Record<string, string> = {},
    ): Answer => {
      const payload = { jsonrpc: "2.0", id: message.id, result };
      return options.sse
        ? {
            status: 200,
            text: `event: message\ndata: ${JSON.stringify(payload)}\n\n`,
            headers: { "Content-Type": "text/event-stream", ...headers },
          }
        : { status: 200, json: payload, headers };
    };
    if (message.method === "initialize") {
      return reply(
        {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: {
            name: "fake",
            ...(options.icons === undefined ? {} : { icons: options.icons() }),
          },
        },
        { "Mcp-Session-Id": "fake-session" },
      );
    }
    if (message.method === "notifications/initialized")
      return { status: 202, text: "" };
    if (message.method === "tools/list") {
      const own = options.toolsOf?.(bearer ?? "");
      if (own !== undefined) return reply({ tools: own });
      const pages = options.toolPages ?? [
        [{ name: "search_issues", description: "Find issues" }],
      ];
      const at = Number(message.params?.cursor ?? "0");
      const next = options.toolCursor
        ? options.toolCursor(at)
        : at + 1 < pages.length
          ? String(at + 1)
          : undefined;
      return reply({
        tools: pages[at] ?? [],
        ...(next === undefined ? {} : { nextCursor: next }),
      });
    }
    return {
      status: 400,
      json: { jsonrpc: "2.0", id: message.id, error: { code: -32601 } },
    };
  };

  const routes: Record<string, (request: OutboundRequest) => Answer> = {
    [`POST ${FAKE_MCP_URL}`]: mcp,
    [`GET ${new URL("/icon.png", FAKE_MCP_URL).href}`]:
      options.iconFile ?? (() => ({ status: 404, text: "" })),
    [`GET ${RESOURCE_METADATA}`]: () =>
      oauth
        ? {
            status: 200,
            json: {
              resource: FAKE_MCP_URL,
              authorization_servers: [FAKE_ISSUER],
              scopes_supported: ["read:issues", "write:issues"],
              ...options.resource,
            },
          }
        : { status: 404, text: "" },
    [`GET ${FAKE_ISSUER}/.well-known/oauth-authorization-server`]: () => ({
      status: 200,
      json: {
        issuer: FAKE_ISSUER,
        authorization_endpoint: `${FAKE_ISSUER}/authorize`,
        token_endpoint: `${FAKE_ISSUER}/token`,
        registration_endpoint: `${FAKE_ISSUER}/register`,
        revocation_endpoint: `${FAKE_ISSUER}/revoke`,
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
        ...options.metadata,
      },
    }),
    [`POST ${FAKE_ISSUER}/register`]:
      options.registration ??
      (() => ({ status: 201, json: { client_id: "fake-dcr-client" } })),
    [`POST ${FAKE_ISSUER}/token`]: (request) =>
      tokenAnswer(new URLSearchParams(request.body ?? "")),
    [`POST ${FAKE_ISSUER}/revoke`]: (request) => {
      const token = new URLSearchParams(request.body ?? "").get("token");
      if (token !== null) {
        revoked.push(token);
        accepted.delete(token);
      }
      return { status: 200, text: "" };
    },
  };

  const http: OutboundHttp = async (request) => {
    requests.push(request);
    const route = routes[`${request.method} ${request.url.split("?", 1)[0]}`];
    return answer(route ? route(request) : { status: 404, text: "" });
  };
  return {
    http,
    allowsUrl: (url: string) => url.startsWith("https://"),
    requests,
    revoked,
    accepted,
  };
}

type Stored = {
  record: WorkspaceMcpServerRecord;
  /** As the column holds it; `record.acceptedAuthKinds` is read from it. */
  accepted: WorkspaceMcpConnectionAuthKind[] | null;
  layers: WorkspaceMcpConnectionLayer[] | null;
  access: string | null;
  refresh: string | null;
  bearer: string | null;
  clientSecret: string | null;
  flow: WorkspaceMcpFlow | null;
};

const NO_CONNECTION: WorkspaceMcpServerRecord["connection"] = {
  state: "none",
  authKind: null,
  reauthReason: null,
  generation: 0,
  connectedBy: null,
  connectedAt: null,
  accessExpiresAt: null,
  grantedScope: null,
  refreshFailedAt: null,
  toolList: null,
  toolsUnread: null,
  account: null,
  defaultFolder: null,
};

/**
 * A WorkspaceMcpStore in memory. It does not re-read roles: a user in
 * `inactive` stands for one whose role was taken away under the lock.
 */
export function memoryWorkspaceMcpStore(
  people: Record<string, string> = {},
  now: () => Date = () => new Date(),
) {
  const rows = new Map<string, Stored>();
  const inactive = new Set<string>();
  const icons = new Map<string, Photo>();
  const booked = new Map<string, McpTokenRevocationTry>();
  const serviceKeys = new Map<string, ServiceAccountKey>();
  const personOf = (userId: string): WorkspaceMcpPerson => ({
    userId,
    displayName: people[userId] ?? userId,
  });
  // Read from the row each time, as the database store does: a kind set on
  // the record afterwards changes what the server takes.
  const acceptedOf = (stored: Stored) =>
    workspaceMcpAcceptedAuthKinds(stored.record.authKind, stored.accepted);
  const copy = (stored: Stored): WorkspaceMcpServerRecord => ({
    ...stored.record,
    acceptedAuthKinds: acceptedOf(stored),
    connectionLayers: stored.layers ?? [...WORKSPACE_MCP_CONNECTION_LAYERS],
    bearerLast4: stored.bearer?.slice(-4) ?? null,
    hasClientSecret: stored.clientSecret !== null,
  });
  const held = (workspaceId: string, serverId: string) => {
    const stored = rows.get(serverId);
    return stored?.record.workspaceId === workspaceId ? stored : null;
  };
  // Only the workspace's connection is kept here; the Postgres store's
  // tests cover another subject's.
  const workspaceOnly = (subject?: WorkspaceMcpSubject) => {
    if (subject !== undefined && subject.kind !== "workspace") {
      throw new Error("the memory store keeps the workspace's connection only");
    }
  };
  const revocationOf = (stored: Stored): WorkspaceMcpRevocation | null => {
    const oauth = stored.record.oauth;
    if (oauth === null || oauth.revocationEndpoint === null) return null;
    const token = stored.refresh ?? stored.access;
    if (token === null) return null;
    return {
      oauth,
      token,
      hint: stored.refresh !== null ? "refresh_token" : "access_token",
      clientSecret: stored.clientSecret,
    };
  };
  const dropConnection = (stored: Stored, dropBearer: boolean) => {
    stored.access = null;
    stored.refresh = null;
    if (dropBearer) stored.bearer = null;
    stored.record.connection = {
      ...NO_CONNECTION,
      generation: stored.record.connection.generation + 1,
    };
  };

  const store: WorkspaceMcpStore = {
    async unjudged() {
      return [...rows.values()]
        .filter((stored) => stored.record.network === null)
        .map(({ record }) => ({
          workspaceId: record.workspaceId,
          serverId: record.id,
          url: record.url,
        }));
    },
    async carryOperatorPrivate(workspaceId, serverId) {
      const stored = held(workspaceId, serverId);
      if (stored === null || stored.record.network !== null) {
        return { outcome: "unchanged" };
      }
      stored.record.network = "private";
      return { outcome: "carried" };
    },
    async list(workspaceId, subject) {
      workspaceOnly(subject);
      return [...rows.values()]
        .filter((stored) => stored.record.workspaceId === workspaceId)
        .map(copy);
    },
    agentsUsing: async () => new Map(),
    async get(workspaceId, serverId, subject) {
      workspaceOnly(subject);
      const stored = held(workspaceId, serverId);
      return stored ? copy(stored) : null;
    },
    async create(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const mine = [...rows.values()].filter(
        (s) => s.record.workspaceId === input.workspaceId,
      );
      if (mine.some((s) => s.record.name === input.name))
        return { outcome: "name_taken" };
      const layers = input.connectionLayers
        ? [...input.connectionLayers]
        : null;
      const bearer =
        layers === null || layers.includes("workspace")
          ? input.bearerToken
          : null;
      const stored: Stored = {
        record: {
          id: input.id,
          workspaceId: input.workspaceId,
          name: input.name,
          url: input.url,
          authKind: input.authKind,
          // Read from `accepted` below whenever the record is handed out.
          acceptedAuthKinds: [],
          connectionLayers: [],
          oauth: input.oauth,
          network: input.network,
          tools: [],
          agentTools: [],
          agentToolsWhole: true,
          agentToolsNow: new Set(),
          toolsSkipped: 0,
          toolsIncomplete: null,
          toolsReadAt: null,
          toolsUnlistable: null,
          toolDefault: "read_only",
          toolsReadOnly: [],
          toolChoices: {},
          toolsOff: {},
          defaultInstall: true,
          createdBy: personOf(input.actorUserId),
          createdAt: new Date("2026-11-15T00:00:00.000Z"),
          connection:
            bearer === null && input.authKind !== "none"
              ? { ...NO_CONNECTION }
              : {
                  ...NO_CONNECTION,
                  state: "active",
                  generation: 1,
                  connectedBy:
                    bearer === null ? null : personOf(input.actorUserId),
                  connectedAt: new Date("2026-11-15T00:00:00.000Z"),
                },
          bearerLast4: null,
          hasClientSecret: false,
          iconVersion: null,
        },
        accepted: input.acceptedAuthKinds
          ? [...input.acceptedAuthKinds].sort()
          : null,
        layers,
        access: null,
        refresh: null,
        bearer,
        clientSecret: null,
        flow: null,
      };
      rows.set(input.id, stored);
      return { outcome: "created", record: copy(stored) };
    },
    async delete(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      rows.delete(input.serverId);
      return { outcome: "deleted", revocation: revocationOf(stored) };
    },
    async setBearerToken(input) {
      workspaceOnly(input.subject);
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      if (stored.record.authKind === "none")
        return { outcome: "no_credential" };
      if (!acceptedOf(stored).includes("bearer"))
        return { outcome: "not_bearer" };
      if (stored.layers?.includes("workspace") === false)
        return { outcome: "layer_off" };
      // The OAuth sign-in the token replaces goes with it.
      let revocation: WorkspaceMcpRevocation | null = null;
      if (stored.record.authKind !== "bearer") {
        revocation = revocationOf(stored);
        dropConnection(stored, false);
        stored.record.authKind = "bearer";
      }
      stored.bearer = input.token;
      stored.record.connection = {
        ...NO_CONNECTION,
        state: "active",
        generation: stored.record.connection.generation + 1,
        connectedBy: personOf(input.actorUserId),
        connectedAt: now(),
      };
      return { outcome: "saved", record: copy(stored), revocation };
    },
    async setOAuthClient(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const oauth = stored.record.oauth;
      if (oauth === null) return { outcome: "not_oauth" };
      stored.record.oauth = { ...oauth, client: input.client };
      stored.clientSecret = input.clientSecret;
      stored.flow = null;
      // A workspace that signs in with a token keeps its connection.
      if (stored.record.authKind === "oauth") dropConnection(stored, false);
      return { outcome: "saved", record: copy(stored) };
    },
    async beginFlow(input) {
      workspaceOnly(input.subject);
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      const oauth = stored?.record.oauth;
      if (!stored || !oauth) return { outcome: "not_found" };
      if (!acceptedOf(stored).includes("oauth")) {
        return { outcome: "not_oauth" };
      }
      if (stored.layers?.includes("workspace") === false) {
        return { outcome: "layer_off" };
      }
      if ((oauth.client?.clientId ?? null) !== input.expectedClientId) {
        return { outcome: "client_changed" };
      }
      if (input.registered !== null) {
        stored.record.oauth = { ...oauth, client: input.registered.client };
        stored.clientSecret = input.registered.clientSecret;
      }
      const pinned = stored.record.oauth;
      if (pinned === null) return { outcome: "not_found" };
      stored.flow = {
        flowId: input.flowId,
        stateSha256: Buffer.from(input.stateSha256),
        startedByUserId: input.actorUserId,
        expiresAt: input.expiresAt,
        verifier: input.verifier,
        oauth: pinned,
        clientSecret: stored.clientSecret,
      };
      return { outcome: "started" };
    },
    async readFlow(workspaceId, serverId, subject) {
      workspaceOnly(subject);
      return held(workspaceId, serverId)?.flow ?? null;
    },
    async completeFlow(input) {
      workspaceOnly(input.subject);
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      const flow = stored?.flow;
      if (
        !stored ||
        !flow ||
        !acceptedOf(stored).includes("oauth") ||
        flow.flowId !== input.flowId ||
        flow.expiresAt <= input.now ||
        flow.startedByUserId !== input.actorUserId
      ) {
        return { outcome: "flow_gone" };
      }
      stored.flow = null;
      // The token the sign-in replaces goes with it.
      if (stored.record.authKind !== "oauth") {
        stored.bearer = null;
        stored.record.authKind = "oauth";
      }
      stored.access = input.tokens.accessToken;
      stored.refresh = input.tokens.refreshToken;
      stored.record.connection = {
        ...NO_CONNECTION,
        state: "active",
        generation: stored.record.connection.generation + 1,
        connectedBy: personOf(input.actorUserId),
        connectedAt: input.now,
        accessExpiresAt: input.tokens.expiresAt,
        grantedScope: input.tokens.scope,
        account: input.email ? { email: input.email, service: false } : null,
      };
      return { outcome: "connected", record: copy(stored) };
    },
    async setServiceAccount(input) {
      workspaceOnly(input.subject);
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const revocation = revocationOf(stored);
      dropConnection(stored, true);
      stored.access = input.tokens.accessToken;
      serviceKeys.set(input.serverId, input.key);
      stored.record.connection = {
        ...stored.record.connection,
        state: "active",
        connectedBy: personOf(input.actorUserId),
        connectedAt: now(),
        accessExpiresAt: input.tokens.expiresAt,
        grantedScope: input.tokens.scope,
        account: { email: input.key.email, service: true },
      };
      return { outcome: "saved", record: copy(stored), revocation };
    },
    async setDefaultFolder(input) {
      workspaceOnly(input.subject);
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const { connection } = stored.record;
      if (connection.generation !== input.generation) {
        return { outcome: "reconnected" };
      }
      if ((connection.defaultFolder?.id ?? null) !== input.expectedId) {
        return { outcome: "stale" };
      }
      connection.defaultFolder = input.folder;
      return { outcome: "saved", receiptId: crypto.randomUUID() };
    },
    async saveIcon(workspaceId, serverId, icon) {
      const stored = held(workspaceId, serverId);
      if (!stored) return;
      if (icon === null) icons.delete(serverId);
      else icons.set(serverId, icon);
      stored.record.iconVersion =
        icon === null ? null : `v${icon.bytes.length}`;
    },
    async readIcon(workspaceId, serverId) {
      const version = held(workspaceId, serverId)?.record.iconVersion;
      const icon = icons.get(serverId);
      return icon && version ? { ...icon, version } : null;
    },
    async disconnect(input) {
      workspaceOnly(input.subject);
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      if (stored.record.authKind === "none")
        return { outcome: "no_credential" };
      if (
        stored.record.authKind !== "bearer" &&
        stored.record.authKind !== "oauth"
      ) {
        return { outcome: "unsupported_kind" };
      }
      const revocation = revocationOf(stored);
      dropConnection(stored, true);
      const record = copy(stored);
      if (revocation === null) {
        return { outcome: "disconnected", record, revocationId: null };
      }
      const id = crypto.randomUUID();
      booked.set(id, { id, attempt: 0, server: record, revocation });
      return { outcome: "disconnected", record, revocationId: id };
    },
    async credentialOf(
      workspaceId,
      serverId,
      subject,
    ): Promise<WorkspaceMcpCredential | null> {
      // Only the workspace's connection is kept here.
      if (subject.kind !== "workspace") return null;
      const stored = held(workspaceId, serverId);
      if (!stored || stored.record.connection.state !== "active") return null;
      if (stored.record.authKind === "none") return { kind: "none" };
      if (
        stored.record.authKind !== "bearer" &&
        stored.record.authKind !== "oauth"
      ) {
        return null;
      }
      if (stored.record.authKind === "bearer") {
        return stored.bearer === null
          ? null
          : { kind: "bearer", token: stored.bearer };
      }
      if (stored.access === null) return null;
      return {
        kind: "oauth",
        accessToken: stored.access,
        expiresAt: stored.record.connection.accessExpiresAt,
        hasRefreshToken: stored.refresh !== null,
      };
    },
    async refresh(workspaceId, serverId, subject, decide) {
      if (subject.kind !== "workspace") return null;
      const stored = held(workspaceId, serverId);
      const oauth = stored?.record.oauth;
      if (!stored || !oauth || stored.record.connection.state !== "active")
        return null;
      const decision = await decide({
        server: copy(stored),
        oauth,
        refreshToken: stored.refresh,
        accessToken: stored.access,
        clientSecret: stored.clientSecret,
        serviceAccountKey: stored.record.connection.account?.service
          ? (serviceKeys.get(serverId) ?? null)
          : null,
      });
      const connection = stored.record.connection;
      switch (decision.kind) {
        case "keep":
          break;
        case "backoff":
          stored.record.connection = { ...connection, refreshFailedAt: now() };
          break;
        case "store":
          stored.access = decision.tokens.accessToken;
          stored.refresh = decision.tokens.refreshToken ?? stored.refresh;
          stored.record.connection = {
            ...connection,
            accessExpiresAt: decision.tokens.expiresAt,
            grantedScope: decision.grantedScope,
            refreshFailedAt: null,
          };
          break;
        case "reauth":
          stored.access = null;
          stored.refresh = null;
          if (decision.dropClient) {
            stored.record.oauth = { ...oauth, client: null };
            stored.clientSecret = null;
          }
          stored.record.connection = {
            ...connection,
            state: "needs_reauth",
            reauthReason: decision.reason,
          };
          break;
      }
      return copy(stored);
    },
    async agentListsUnread() {
      return [];
    },
    async serversOnForPerson() {
      return new Set();
    },
    async pinCheck(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      if (stored.record.network !== "unchecked") {
        return { outcome: "already_checked" };
      }
      stored.record.url = input.url;
      stored.record.oauth = input.oauth;
      return { outcome: "pinned", record: copy(stored) };
    },
    async finishCheck(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      if (stored.record.network !== "unchecked") {
        return { outcome: "already_checked" };
      }
      stored.record.url = input.url;
      stored.record.network = input.network;
      stored.record.oauth = input.oauth;
      if (input.bearerToken !== null) {
        stored.record.authKind = "bearer";
        stored.bearer = input.bearerToken;
      }
      const { listed } = input;
      if (listed !== null) {
        stored.record.tools = listed.tools.map(({ name, description }) => ({
          name,
          description,
        }));
        stored.record.toolsReadAt = listed.readAt;
        stored.record.connection = {
          ...NO_CONNECTION,
          state: "active",
          generation: stored.record.connection.generation + 1,
          connectedBy:
            input.bearerToken === null ? null : personOf(input.actorUserId),
          connectedAt: now(),
        };
      }
      return { outcome: "checked", record: copy(stored) };
    },
    async saveTools(input) {
      workspaceOnly(input.subject);
      if (input.check === null || inactive.has(input.check.actorUserId))
        return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const { connection } = stored.record;
      if (
        connection.generation !== input.generation ||
        connection.state !== "active"
      ) {
        return { outcome: "stale" };
      }
      stored.record.tools = input.tools.map(({ name, description }) => ({
        name,
        description,
      }));
      stored.record.toolsSkipped = input.skipped;
      stored.record.toolsIncomplete = input.incomplete;
      stored.record.toolsReadAt = input.readAt;
      stored.record.toolsUnlistable = input.unlistable;
      stored.record.toolsReadOnly = input.tools
        .filter((tool) => tool.readOnly)
        .map((tool) => tool.name);
      // The Postgres store's tests cover what a second read finds.
      return { outcome: "saved", record: copy(stored), changes: null };
    },
    async turnOnOwnTools() {
      throw new Error("the memory store keeps the workspace's connection only");
    },
    async setToolRules(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const listed = new Set(stored.record.tools.map((tool) => tool.name));
      const { stale, words } = savedToolWords({
        listed,
        whole: toolListIsWhole(stored.record, stored.record.connection),
        stored: stored.record.toolChoices,
        expected: input.expected.choices,
        next: input.choices,
      });
      if (stale || stored.record.toolDefault !== input.expected.toolDefault)
        return { outcome: "stale" };
      const unknown = Object.keys(input.choices).find(
        (name) => !listed.has(name),
      );
      if (unknown !== undefined)
        return { outcome: "tool_unknown", tool: unknown };
      const same =
        stored.record.toolDefault === input.toolDefault &&
        JSON.stringify(stored.record.toolChoices) === JSON.stringify(words);
      stored.record.toolDefault = input.toolDefault;
      stored.record.toolChoices = words;
      return {
        outcome: "saved",
        record: copy(stored),
        receiptId: same ? null : crypto.randomUUID(),
      };
    },
    async setDefaultInstall(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const same = stored.record.defaultInstall === input.defaultInstall;
      stored.record.defaultInstall = input.defaultInstall;
      return {
        outcome: "saved",
        record: copy(stored),
        receiptId: same ? null : crypto.randomUUID(),
      };
    },
    async setAcceptedAuthKinds(input) {
      if (inactive.has(input.actorUserId)) return { outcome: "actor_inactive" };
      const stored = held(input.workspaceId, input.serverId);
      if (!stored) return { outcome: "not_found" };
      const { record } = stored;
      const before = acceptedOf(stored).sort();
      const after = [...new Set(input.accepted ?? before)].sort();
      const layersBefore = stored.layers ?? [
        ...WORKSPACE_MCP_CONNECTION_LAYERS,
      ];
      const { expectedAccepted, expectedLayers } = input;
      if (
        [...(expectedAccepted ?? before)].sort().join() !== before.join() ||
        (expectedLayers ?? layersBefore).join() !== layersBefore.join()
      ) {
        return { outcome: "stale" };
      }
      const layers = WORKSPACE_MCP_CONNECTION_LAYERS.filter((layer) =>
        (input.layers ?? layersBefore).includes(layer),
      );
      const [stays] = after;
      if (before.length === 0 || stays === undefined) {
        return { outcome: "unsupported_kind" };
      }
      if (after.includes("oauth") && (record.oauth ?? input.oauth) === null) {
        return { outcome: "oauth_unknown" };
      }
      // Only the workspace's connection is kept here.
      const cut =
        !after.some((kind) => kind === record.authKind) ||
        !layers.includes("workspace");
      const disconnected = cut && record.connection.state !== "none" ? 1 : 0;
      if (disconnected > 0 && !input.acknowledgeDisconnects) {
        return { outcome: "would_disconnect", connections: disconnected };
      }
      const revocations: WorkspaceMcpRevocation[] = [];
      if (cut) {
        const revocation = revocationOf(stored);
        if (revocation !== null) revocations.push(revocation);
        dropConnection(stored, true);
        stored.flow = null;
        if (!after.some((kind) => kind === record.authKind)) {
          record.authKind = stays;
        }
      }
      const same =
        before.join() === after.join() && layersBefore.join() === layers.join();
      stored.accepted = after;
      stored.layers = layers;
      if (after.includes("oauth")) record.oauth = record.oauth ?? input.oauth;
      return {
        outcome: "saved",
        record: copy(stored),
        receiptId: same ? null : crypto.randomUUID(),
        disconnected,
        revocations,
      };
    },
  };

  const tokenRevocations: McpTokenRevocationStore = {
    async claim(id) {
      const tried = id === undefined ? [...booked.values()][0] : booked.get(id);
      return tried ? { ...tried, attempt: tried.attempt + 1 } : null;
    },
    async settle(tried, outcome) {
      if (outcome === "later") booked.set(tried.id, tried);
      else booked.delete(tried.id);
    },
  };
  return {
    store,
    tokenRevocations,
    /** The tokens set aside to be revoked, by id. */
    booked,
    inactive,
    /** What the store holds for a server, credentials included, for assertions. */
    stored: (serverId: string) => rows.get(serverId),
  };
}
