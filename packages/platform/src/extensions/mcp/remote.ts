import { createHash } from "node:crypto";
import {
  isMcpToolName,
  isRecord,
  isStorableIdentifier,
  mcpPartsOf,
  OPTIONAL_MCP_PARTS,
  SESSION_EXTENSIONS_BYTES,
  unlistableToolHint,
  WORKSPACE_MCP_TOOL_DESCRIPTION_MAX,
  WORKSPACE_MCP_UNLISTABLE_TEXT_MAX,
} from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";
import { mint } from "@werft-ai/system";
import type { McpTokenRevocationOutcome } from "../ports/mcp-token-revocations.ts";
import {
  type ClientAuthMethod,
  type ListedWorkspaceMcpTool,
  type OutboundHttp,
  OutboundRefusedError,
  type OutboundResponse,
  type WorkspaceMcpClient,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpTokens,
  type WorkspaceMcpToolsIncomplete,
  type WorkspaceMcpUnlistableTool,
} from "../ports/workspace-mcp-store.ts";
import { cutText } from "./cut-text.ts";

// Everything control-host says to a remote MCP server and its authorization
// server itself. No upstream body is
// put in an error message: a reason code and, from a token endpoint, the
// OAuth `error` code are all that leave this module.

export type RemoteReason =
  | "address_not_allowed"
  | "unreachable"
  | "installation_hosts_pending"
  | "discovery_failed"
  | "resource_mismatch"
  | "issuer_mismatch"
  | "pkce_unsupported"
  | "endpoint_not_allowed"
  | "registration_failed"
  | "token_rejected"
  | "token_invalid"
  | "scope_widened"
  | "credential_reflected"
  | "unauthorized"
  | "tool_refused"
  | "mcp_failed";

export class WorkspaceMcpRemoteError extends OutsideError {
  constructor(
    readonly reason: RemoteReason,
    message: string,
    /** A token endpoint's OAuth `error` code, when it sent one. */
    readonly oauthError: string | null = null,
  ) {
    super("mcp_server", message);
  }
}

const fail = (reason: RemoteReason, message: string) =>
  new WorkspaceMcpRemoteError(reason, message);

/** `allowsUrl`: whether control-host, or a browser, may be sent there. */
export type WorkspaceMcpRemoteDeps = {
  http: OutboundHttp;
  allowsUrl: (url: string) => boolean;
};

const MCP_PROTOCOL_VERSION = "2025-06-18";

async function send(
  deps: WorkspaceMcpRemoteDeps,
  request: Parameters<OutboundHttp>[0],
): Promise<OutboundResponse> {
  if (!deps.allowsUrl(request.url)) {
    throw fail(
      "endpoint_not_allowed",
      "The address is not one this server may call",
    );
  }
  try {
    return await deps.http(request);
  } catch (error) {
    if (error instanceof OutboundRefusedError) {
      if (error.reason === "installation_hosts_pending") {
        throw fail(
          "installation_hosts_pending",
          "This installation's own addresses could not be told just now, and until they can a public server is not sent to, as it may be one of them; try again",
        );
      }
      throw fail(
        error.reason === "address_not_allowed"
          ? "address_not_allowed"
          : "unreachable",
        error.reason === "address_not_allowed"
          ? "The server resolves to an address this server may not call"
          : "The server could not be reached",
      );
    }
    throw error;
  }
}

/**
 * A response that carries back a secret this request sent is dropped whole:
 * nothing of it is stored, answered or logged.
 */
function refuseReflection(
  response: OutboundResponse,
  sent: readonly string[],
): void {
  // The decoded JSON too: a `\u` escape hides a value from the raw text
  // and is back whole once parsed.
  refuseReflected(sent, [
    response.text,
    ...response.headers.values(),
    ...textsOf(bodiesOf(response)),
  ]);
}

function refuseReflected(
  sent: readonly string[],
  seen: readonly string[],
): void {
  if (
    sent.some(
      (secret) => secret !== "" && seen.some((text) => text.includes(secret)),
    )
  ) {
    throw fail("credential_reflected", "The server sent a credential back");
  }
}

/** Every string and key in parsed JSON, walked without recursion. */
function textsOf(values: readonly unknown[]): string[] {
  const texts: string[] = [];
  const pending = [...values];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") texts.push(value);
    else if (Array.isArray(value)) for (const item of value) pending.push(item);
    else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        texts.push(key);
        pending.push(item);
      }
    }
  }
  return texts;
}

/** The JSON messages of a body: one document, or each event of a stream. */
function bodiesOf(response: OutboundResponse): unknown[] {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("text/event-stream")) {
    const body = jsonOf(response.text);
    return Array.isArray(body) ? body : [body];
  }
  const messages: unknown[] = [];
  for (const event of response.text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data !== "") messages.push(jsonOf(data));
  }
  return messages;
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const stringOf = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const stringsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

/**
 * What the remote server sends that is stored as an identifier: an endpoint,
 * a scope, an auth method, a client id, a token. One PostgreSQL cannot store
 * whole fails the whole answer, as the server's fault; it is not cut or
 * changed. A tool's description and notes are display text, cut by `cutText`.
 */
function refuseUnstorable(
  what: string,
  texts: readonly (string | null)[],
): void {
  if (texts.some((text) => text !== null && !isStorableIdentifier(text))) {
    throw fail(
      "mcp_failed",
      `The ${what} holds a control character or a lone surrogate`,
    );
  }
}

/** The URL without one trailing `/`, as resource identifiers compare. */
const withoutSlash = (url: string) => url.replace(/\/$/, "");

/**
 * Whether two issuer identifiers name one authorization server: the same
 * text, or one trailing `/` apart, as Google writes its own both ways.
 */
export const sameIssuer = (a: string, b: string) =>
  a === b || a === `${b}/` || b === `${a}/`;

/**
 * What an authorization server needs in the sign-in address beyond the
 * standard parameters, by issuer. Google hands out a refresh token only for
 * these two, and without one a connection ends with its first access token.
 */
const SIGN_IN_PARAMS: readonly {
  issuer: string;
  params: Readonly<Record<string, string>>;
}[] = [
  {
    issuer: "https://accounts.google.com",
    params: { access_type: "offline", prompt: "consent" },
  },
];

/** RFC 9728 / RFC 6750 parameters of a `WWW-Authenticate: Bearer` challenge. */
export function bearerChallengeOf(header: string | null): {
  resourceMetadata: string | null;
  scope: string | null;
} {
  const empty = { resourceMetadata: null, scope: null };
  if (header === null) return empty;
  const at = header.search(/\bbearer\b/i);
  if (at < 0) return empty;
  const params = new Map<string, string>();
  const pattern = /([a-z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/gi;
  for (const match of header.slice(at + 6).matchAll(pattern)) {
    const key = match[1]?.toLowerCase();
    const value =
      match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : match[3];
    if (key && value !== undefined && !params.has(key)) params.set(key, value);
  }
  return {
    resourceMetadata: params.get("resource_metadata") ?? null,
    scope: params.get("scope") ?? null,
  };
}

function initializeBody(id: number): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "werft", version: "1" },
    },
  });
}

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

/** Well-known URLs in RFC 8414's order: path inserted, then at the root. */
function wellKnown(base: string, suffix: string): string[] {
  const url = new URL(base);
  const path = url.pathname.replace(/\/$/, "");
  const urls = [];
  if (path !== "") urls.push(`${url.origin}/.well-known/${suffix}${path}`);
  urls.push(`${url.origin}/.well-known/${suffix}`);
  return urls;
}

async function firstJson(
  deps: WorkspaceMcpRemoteDeps,
  urls: readonly string[],
): Promise<Record<string, unknown> | null> {
  for (const url of urls) {
    const response = await send(deps, {
      url,
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (response.status === 200) {
      const body = jsonOf(response.text);
      if (isRecord(body)) return body;
    }
  }
  return null;
}

export type Discovery = {
  url: string;
  /** Null when the server asks for no OAuth. */
  oauth: {
    pin: WorkspaceMcpOAuthPin;
    scopesSupported: string[];
    defaultScope: string | null;
  } | null;
};

/** Discovery; the client is left for later. */
export async function discover(
  deps: WorkspaceMcpRemoteDeps,
  url: string,
): Promise<Discovery> {
  const probe = await send(deps, {
    url,
    method: "POST",
    headers: MCP_HEADERS,
    body: initializeBody(0),
  });
  const challenge =
    probe.status === 401
      ? bearerChallengeOf(probe.headers.get("www-authenticate"))
      : { resourceMetadata: null, scope: null };
  const resourceMetadata = await firstJson(
    deps,
    challenge.resourceMetadata !== null
      ? [challenge.resourceMetadata]
      : wellKnown(url, "oauth-protected-resource"),
  );
  // A server that publishes no resource metadata, even one that answered
  // 401, takes a static token or nothing.
  if (resourceMetadata === null) return { url, oauth: null };
  const resource = stringOf(resourceMetadata.resource);
  if (resource === null || withoutSlash(resource) !== withoutSlash(url)) {
    throw fail(
      "resource_mismatch",
      "The server's resource metadata names another resource",
    );
  }
  const issuer = stringsOf(resourceMetadata.authorization_servers)[0];
  if (issuer === undefined || !URL.canParse(issuer)) {
    throw fail(
      "discovery_failed",
      "The resource metadata names no authorization server",
    );
  }
  const issuerUrl = new URL(issuer);
  const metadata = await firstJson(deps, [
    ...wellKnown(issuer, "oauth-authorization-server"),
    `${withoutSlash(issuerUrl.href)}/.well-known/openid-configuration`,
  ]);
  if (metadata === null) {
    throw fail(
      "discovery_failed",
      "The authorization server publishes no metadata",
    );
  }
  if (!sameIssuer(stringOf(metadata.issuer) ?? "", issuer)) {
    throw fail(
      "issuer_mismatch",
      "The authorization server's metadata names another issuer",
    );
  }
  if (!stringsOf(metadata.code_challenge_methods_supported).includes("S256")) {
    throw fail(
      "pkce_unsupported",
      "The authorization server does not take PKCE with S256",
    );
  }
  const authorizationEndpoint = stringOf(metadata.authorization_endpoint);
  const tokenEndpoint = stringOf(metadata.token_endpoint);
  const revocationEndpoint = stringOf(metadata.revocation_endpoint);
  const registrationEndpoint = stringOf(metadata.registration_endpoint);
  for (const endpoint of [
    authorizationEndpoint,
    tokenEndpoint,
    revocationEndpoint,
    registrationEndpoint,
  ]) {
    if (
      endpoint !== null &&
      (!URL.canParse(endpoint) || !deps.allowsUrl(endpoint))
    ) {
      throw fail(
        "endpoint_not_allowed",
        "The authorization server names an endpoint this server may not call",
      );
    }
  }
  if (authorizationEndpoint === null || tokenEndpoint === null) {
    throw fail(
      "discovery_failed",
      "The authorization server names no authorization or token endpoint",
    );
  }
  const scopesSupported = [
    ...stringsOf(resourceMetadata.scopes_supported),
    ...stringsOf(metadata.scopes_supported),
  ].filter((scope, at, all) => all.indexOf(scope) === at);
  const defaultScope =
    challenge.scope ??
    (scopesSupported.length > 0 ? scopesSupported.join(" ") : null);
  const tokenEndpointAuthMethods = stringsOf(
    metadata.token_endpoint_auth_methods_supported,
  );
  refuseUnstorable("authorization server's metadata", [
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    revocationEndpoint,
    registrationEndpoint,
    defaultScope,
    ...scopesSupported,
    ...tokenEndpointAuthMethods,
  ]);
  return {
    url,
    oauth: {
      pin: {
        issuer,
        authorizationEndpoint,
        tokenEndpoint,
        revocationEndpoint,
        registrationEndpoint,
        resource,
        scope: defaultScope,
        issParameterSupported:
          metadata.authorization_response_iss_parameter_supported === true,
        tokenEndpointAuthMethods,
        client: null,
      },
      scopesSupported,
      defaultScope,
    },
  };
}

/** RFC 7591: asks for a public client for this one callback. */
export async function registerClient(
  deps: WorkspaceMcpRemoteDeps,
  pin: WorkspaceMcpOAuthPin,
  redirectUri: string,
): Promise<{ client: WorkspaceMcpClient; clientSecret: string | null }> {
  if (pin.registrationEndpoint === null) {
    throw fail(
      "registration_failed",
      "The authorization server takes no client registration",
    );
  }
  const response = await send(deps, {
    url: pin.registrationEndpoint,
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: "Werft",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(pin.scope === null ? {} : { scope: pin.scope }),
    }),
  });
  const body = jsonOf(response.text);
  const clientId = isRecord(body) ? stringOf(body.client_id) : null;
  if (response.status !== 201 && response.status !== 200) {
    throw fail(
      "registration_failed",
      `Client registration answered ${response.status}`,
    );
  }
  if (!isRecord(body) || clientId === null) {
    throw fail(
      "registration_failed",
      "Client registration answered without a client id",
    );
  }
  const clientSecret = stringOf(body.client_secret);
  refuseUnstorable("client registration answer", [clientId, clientSecret]);
  const method = stringOf(body.token_endpoint_auth_method);
  const authMethod: ClientAuthMethod =
    clientSecret === null
      ? "none"
      : method === "client_secret_basic"
        ? "client_secret_basic"
        : "client_secret_post";
  return {
    client: { registration: "dcr", clientId, authMethod },
    clientSecret,
  };
}

/** A hand-made client's method: what the server takes, a secret's by preference. */
export function manualAuthMethod(
  pin: WorkspaceMcpOAuthPin,
  hasSecret: boolean,
): ClientAuthMethod {
  if (!hasSecret) return "none";
  const methods = pin.tokenEndpointAuthMethods;
  // RFC 8414: absent means client_secret_basic.
  if (methods.length === 0 || methods.includes("client_secret_basic")) {
    return "client_secret_basic";
  }
  return "client_secret_post";
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = mint("connectCheck");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizationUrl(input: {
  pin: WorkspaceMcpOAuthPin;
  client: WorkspaceMcpClient;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL(input.pin.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.client.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", input.pin.resource);
  if (input.pin.scope !== null) url.searchParams.set("scope", input.pin.scope);
  const extra = SIGN_IN_PARAMS.find((known) =>
    sameIssuer(known.issuer, input.pin.issuer),
  );
  for (const [name, value] of Object.entries(extra?.params ?? {})) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

const scopeSet = (scope: string) =>
  new Set(scope.split(" ").filter((token) => token !== ""));

/** Whether `scope` holds a token `within` does not. */
export function scopeWidens(scope: string, within: string | null): boolean {
  if (within === null) return false;
  const allowed = scopeSet(within);
  return [...scopeSet(scope)].some((token) => !allowed.has(token));
}

type ClientCredentials = {
  client: WorkspaceMcpClient;
  clientSecret: string | null;
};

/**
 * Asks the token endpoint. `credentials` is null for a grant that carries its
 * own proof (RFC 7523), which names no client.
 */
export async function tokenRequest(
  deps: WorkspaceMcpRemoteDeps,
  pin: WorkspaceMcpOAuthPin,
  credentials: ClientCredentials | null,
  params: Record<string, string>,
  sent: readonly string[],
  now: Date,
): Promise<WorkspaceMcpTokens> {
  const form = new URLSearchParams(params);
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  const { client, clientSecret } = credentials ?? {
    client: null,
    clientSecret: null,
  };
  if (client?.authMethod === "client_secret_basic" && clientSecret !== null) {
    const pair = `${encodeURIComponent(client.clientId)}:${encodeURIComponent(clientSecret)}`;
    headers.Authorization = `Basic ${Buffer.from(pair).toString("base64")}`;
  } else if (client !== null) {
    form.set("client_id", client.clientId);
    if (client.authMethod === "client_secret_post" && clientSecret !== null) {
      form.set("client_secret", clientSecret);
    }
  }
  if (client !== null) form.set("resource", pin.resource);
  const response = await send(deps, {
    url: pin.tokenEndpoint,
    method: "POST",
    headers,
    body: form.toString(),
  });
  const body = jsonOf(response.text);
  if (response.status !== 200) {
    // An error body that echoes a refresh token or client secret is refused
    // whole, before any part of it is repeated.
    refuseReflection(response, [
      ...sent,
      ...(clientSecret === null ? [] : [clientSecret]),
    ]);
    const oauthError = isRecord(body) ? stringOf(body.error) : null;
    // RFC 6749 5.2's error characters; anything else is not repeated.
    const code =
      oauthError !== null &&
      /^[\x20-\x21\x23-\x5b\x5d-\x7e]{1,64}$/.test(oauthError)
        ? oauthError
        : null;
    throw new WorkspaceMcpRemoteError(
      "token_rejected",
      `The token endpoint answered ${response.status}${code === null ? "" : ` (${code})`}`,
      code,
    );
  }
  if (!isRecord(body))
    throw fail("token_invalid", "The token endpoint answered without JSON");
  const accessToken = stringOf(body.access_token);
  const tokenType = stringOf(body.token_type);
  if (accessToken === null || tokenType?.toLowerCase() !== "bearer") {
    throw fail(
      "token_invalid",
      "The token endpoint answered without a bearer access token",
    );
  }
  // The scope is the field kept where people read it. The rest of a good
  // answer is not compared: a server may hand the same refresh token back.
  refuseReflected(
    [...sent, ...(clientSecret === null ? [] : [clientSecret])],
    textsOf([body.scope]),
  );
  const expiresIn = body.expires_in;
  const scope = stringOf(body.scope);
  const refreshToken = stringOf(body.refresh_token);
  try {
    refuseUnstorable("token endpoint's answer", [
      accessToken,
      refreshToken,
      scope,
    ]);
  } catch (error) {
    // A refresh may hand back the token in use, which must stay; a code
    // exchange has nothing earlier, so what came is given back.
    if (params.grant_type === "authorization_code" && client !== null) {
      await revokeToken(deps, {
        pin,
        client,
        clientSecret,
        token: refreshToken ?? accessToken,
        hint: refreshToken === null ? "access_token" : "refresh_token",
      });
    }
    throw error;
  }
  return {
    accessToken,
    refreshToken,
    expiresAt:
      typeof expiresIn === "number" &&
      Number.isFinite(expiresIn) &&
      expiresIn > 0
        ? new Date(now.getTime() + expiresIn * 1000)
        : null,
    scope,
  };
}

export function exchangeCode(
  deps: WorkspaceMcpRemoteDeps,
  input: ClientCredentials & {
    pin: WorkspaceMcpOAuthPin;
    code: string;
    verifier: string;
    redirectUri: string;
    now: Date;
  },
): Promise<WorkspaceMcpTokens> {
  return tokenRequest(
    deps,
    input.pin,
    input,
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
    },
    [input.code, input.verifier],
    input.now,
  );
}

export function refreshTokens(
  deps: WorkspaceMcpRemoteDeps,
  input: ClientCredentials & {
    pin: WorkspaceMcpOAuthPin;
    refreshToken: string;
    now: Date;
  },
): Promise<WorkspaceMcpTokens> {
  return tokenRequest(
    deps,
    input.pin,
    input,
    { grant_type: "refresh_token", refresh_token: input.refreshToken },
    [input.refreshToken],
    input.now,
  );
}

type RevokeInput = ClientCredentials & {
  pin: WorkspaceMcpOAuthPin;
  token: string;
  hint: "refresh_token" | "access_token";
};

/** RFC 7009, best effort: true when the server took it. */
export const revokeToken = async (
  deps: WorkspaceMcpRemoteDeps,
  input: RevokeInput,
): Promise<boolean> => (await askToRevoke(deps, input)) === "revoked";

/** The same, and whether asking again later may end otherwise. */
export async function askToRevoke(
  deps: WorkspaceMcpRemoteDeps,
  input: RevokeInput,
): Promise<McpTokenRevocationOutcome> {
  if (input.pin.revocationEndpoint === null) return "refused";
  const form = new URLSearchParams({
    token: input.token,
    token_type_hint: input.hint,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (
    input.client.authMethod === "client_secret_basic" &&
    input.clientSecret !== null
  ) {
    const pair = `${encodeURIComponent(input.client.clientId)}:${encodeURIComponent(input.clientSecret)}`;
    headers.Authorization = `Basic ${Buffer.from(pair).toString("base64")}`;
  } else {
    form.set("client_id", input.client.clientId);
    if (
      input.client.authMethod === "client_secret_post" &&
      input.clientSecret !== null
    ) {
      form.set("client_secret", input.clientSecret);
    }
  }
  try {
    const response = await send(deps, {
      url: input.pin.revocationEndpoint,
      method: "POST",
      headers,
      body: form.toString(),
    });
    if (response.status === 200) return "revoked";
    return response.status >= 500 || [408, 425, 429].includes(response.status)
      ? "later"
      : "refused";
  } catch (error) {
    if (!(error instanceof WorkspaceMcpRemoteError)) throw error;
    return error.reason === "unreachable" ||
      error.reason === "installation_hosts_pending"
      ? "later"
      : "refused";
  }
}

/** The JSON-RPC answer with `id`, from a JSON body or an event stream. */
function rpcResultOf(
  response: OutboundResponse,
  id: number,
): Record<string, unknown> {
  const answer = bodiesOf(response).find(
    (message) => isRecord(message) && message.id === id,
  );
  if (!isRecord(answer) || !isRecord(answer.result)) {
    throw fail("mcp_failed", "The server did not answer the MCP request");
  }
  return answer.result;
}

/**
 * The one deadline of a whole tool list read, every request of it together.
 * Twice the 10 s one outbound request gets when it names none, and 10 s
 * inside the 30 s an API request has, so a registration that reads the list
 * still answers. Each request gets what is left of it.
 */
export const TOOLS_LIST_DEADLINE_MS = 20_000;

/**
 * initialize, notifications/initialized and tools/list, with the credential the
 * agents will use. Every page is read, however many tools; names that fail
 * the MCP tool name check or repeat an earlier name are counted and left out,
 * as no session could call them. Reading stops at a cursor already followed,
 * once what was read (names, kept descriptions, cursors) is more than a
 * session carries (`too_large`), or at TOOLS_LIST_DEADLINE_MS (`unfinished`):
 * the server is then never carried, whole, so nothing further changes for
 * it. No tool is ever kept without its description. `unlistable` names the
 * first listed tool, kept or not, whose hint would fail a session's own read
 * of the list.
 */
export async function listTools(
  deps: WorkspaceMcpRemoteDeps,
  input: ListInput,
): Promise<ListedTools> {
  // The other servers the address stands for list under the one name; one that
  // fails fails the read, so no list is kept that lacks its tools.
  const [{ readBytes, ...first }, ...others] = await Promise.all([
    listToolsAt(deps, input),
    ...Object.entries(mcpPartsOf(input.url)).map(([part, url]) => {
      const known = OPTIONAL_MCP_PARTS[part];
      const listed = listToolsAt(deps, { ...input, url });
      return known === undefined ? listed : listedIfAny(listed, known, input);
    }),
  ]);
  let bytes = readBytes;
  const names = new Set(first.tools.map(({ name }) => name));
  for (const other of others) {
    const more = other.tools.filter(({ name }) => !names.has(name));
    for (const { name } of more) names.add(name);
    first.tools.push(...more);
    first.skipped += other.skipped + other.tools.length - more.length;
    first.unlistable ??= other.unlistable;
    first.incomplete ??= other.incomplete;
    bytes += other.readBytes;
  }
  if (bytes > SESSION_EXTENSIONS_BYTES) first.incomplete ??= "too_large";
  return first;
}

/**
 * What a part the server works without lists. While it does not answer, its
 * tools are as they were read before, so one bad moment takes none away.
 */
async function listedIfAny(
  listed: ReturnType<typeof listToolsAt>,
  known: readonly string[],
  { before = [] }: ListInput,
): ReturnType<typeof listToolsAt> {
  try {
    const read = await listed;
    if (read.incomplete === null && read.unlistable === null) return read;
  } catch (error) {
    if (!(error instanceof WorkspaceMcpRemoteError)) throw error;
  }
  return {
    tools: before.filter(({ name }) => known.includes(name)),
    skipped: 0,
    unlistable: null,
    incomplete: null,
    readBytes: 0,
  };
}

type ListInput = {
  url: string;
  /** The tools last read for the same connection. */
  before?: readonly ListedWorkspaceMcpTool[];
  serverName: string;
  /** Null for a server that takes no credential: no Authorization goes. */
  token: string | null;
  now?: () => Date;
};

type ListedTools = {
  tools: ListedWorkspaceMcpTool[];
  skipped: number;
  unlistable: WorkspaceMcpUnlistableTool | null;
  /** Set when reading stopped before the list's end: no session can carry it. */
  incomplete: WorkspaceMcpToolsIncomplete | null;
  /** The icons the server names for itself; left out when it names none. */
  icons?: ServerIcon[];
};

/** As the server sent it: `src` is not judged yet. */
export type ServerIcon = { src: string; mimeType: string | null };

function serverIconsOf(info: unknown): ServerIcon[] {
  const icons = isRecord(info) ? info.icons : null;
  return (Array.isArray(icons) ? icons : []).flatMap((icon) => {
    const src = isRecord(icon) ? stringOf(icon.src) : null;
    return src === null ? [] : [{ src, mimeType: stringOf(icon.mimeType) }];
  });
}

/** An MCP connection past its handshake; `call` sends one more message. */
async function opened(
  deps: WorkspaceMcpRemoteDeps,
  input: Pick<ListInput, "url" | "token">,
  left: () => number,
): Promise<{
  call: (body: string) => Promise<OutboundResponse>;
  icons: ServerIcon[];
}> {
  const headers: Record<string, string> = {
    ...MCP_HEADERS,
    ...(input.token === null ? {} : { Authorization: `Bearer ${input.token}` }),
  };
  const secrets = input.token === null ? [] : [input.token];
  const call = async (body: string) => {
    const response = await send(deps, {
      url: input.url,
      method: "POST",
      headers,
      body,
      timeoutMs: Math.max(left(), 1),
    });
    refuseReflection(response, secrets);
    if (response.status === 401 || response.status === 403) {
      throw fail(
        "unauthorized",
        `The server refused the credential (${response.status})`,
      );
    }
    return response;
  };
  const initialized = await call(initializeBody(1));
  if (initialized.status !== 200) {
    throw fail("mcp_failed", `initialize answered ${initialized.status}`);
  }
  const result = rpcResultOf(initialized, 1);
  const session = initialized.headers.get("mcp-session-id");
  if (session !== null) headers["Mcp-Session-Id"] = session;
  const version = stringOf(result.protocolVersion);
  if (version !== null) headers["MCP-Protocol-Version"] = version;
  await call(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  );
  return { call, icons: serverIconsOf(result.serverInfo) };
}

/**
 * Calls one tool with a connection's own credential and gives back what it
 * answered as data. A server that lists its tools to anyone says only here
 * whether it takes the account: `tool_refused` when the call itself failed.
 */
export async function callTool(
  deps: WorkspaceMcpRemoteDeps,
  input: Pick<ListInput, "url" | "token"> & {
    name: string;
    args: Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  const call = await toolCaller(deps, input);
  return call(input.name, input.args);
}

/** `callTool` for several calls over one handshake, under one deadline. */
export async function toolCaller(
  deps: WorkspaceMcpRemoteDeps,
  input: Pick<ListInput, "url" | "token">,
) {
  const deadline = Date.now() + TOOLS_LIST_DEADLINE_MS;
  const { call } = await opened(deps, input, () => deadline - Date.now());
  let last = 1;
  return async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    last += 1;
    const id = last;
    const response = await call(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    const answer = bodiesOf(response).find(
      (message) => isRecord(message) && message.id === id,
    );
    const result = isRecord(answer) ? answer.result : null;
    if (!isRecord(result) || result.isError === true) {
      throw fail(
        "tool_refused",
        "The server did not carry out a call with this account",
      );
    }
    if (isRecord(result.structuredContent)) return result.structuredContent;
    const [first] = Array.isArray(result.content) ? result.content : [];
    const said = isRecord(first) ? jsonOf(stringOf(first.text) ?? "") : null;
    return isRecord(said) ? said : {};
  };
}

async function listToolsAt(
  deps: WorkspaceMcpRemoteDeps,
  input: ListInput,
): Promise<ListedTools & { readBytes: number }> {
  const now = input.now ?? (() => new Date());
  const deadline = now().getTime() + TOOLS_LIST_DEADLINE_MS;
  const left = () => deadline - now().getTime();
  // Each request is given what is left, so one that timed out met the deadline.
  let timedOut = false;
  const timing: WorkspaceMcpRemoteDeps = {
    ...deps,
    http: async (request) => {
      try {
        return await deps.http(request);
      } catch (error) {
        if (error instanceof OutboundRefusedError && error.detail.timedOut) {
          timedOut = true;
        }
        throw error;
      }
    },
  };
  const { call, icons } = await opened(timing, input, left);

  const tools: ListedWorkspaceMcpTool[] = [];
  let skipped = 0;
  let unlistable: WorkspaceMcpUnlistableTool | null = null;
  let cursor: string | null = null;
  const followed = new Set<string>();
  const names = new Set<string>();
  // Every name read, kept or not, the kept tools' descriptions and every
  // cursor: a server that sends only bad names or empty pages still comes to
  // an end, and what is held stays within one session's worth.
  let readBytes = 0;
  let incomplete: WorkspaceMcpToolsIncomplete | null = null;
  for (let page = 0; ; page += 1) {
    if (readBytes > SESSION_EXTENSIONS_BYTES) {
      incomplete = "too_large";
      break;
    }
    if (left() <= 0) {
      incomplete = "unfinished";
      break;
    }
    const id = page + 2;
    let response: OutboundResponse;
    try {
      response = await call(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/list",
          ...(cursor === null ? {} : { params: { cursor } }),
        }),
      );
    } catch (error) {
      // The page the deadline cut off: the list did not end in time.
      if (error instanceof WorkspaceMcpRemoteError && timedOut) {
        incomplete = "unfinished";
        break;
      }
      throw error;
    }
    if (response.status !== 200) {
      throw fail("mcp_failed", `tools/list answered ${response.status}`);
    }
    const listed = rpcResultOf(response, id);
    for (const tool of Array.isArray(listed.tools) ? listed.tools : []) {
      const name = isRecord(tool) ? stringOf(tool.name) : null;
      const badHint: ReturnType<typeof unlistableToolHint> =
        unlistable === null ? unlistableToolHint(tool) : null;
      if (badHint !== null) {
        unlistable = {
          tool: cutText(name ?? "", WORKSPACE_MCP_UNLISTABLE_TEXT_MAX),
          hint: badHint.hint,
          value: cutText(badHint.value, WORKSPACE_MCP_UNLISTABLE_TEXT_MAX),
        };
      }
      const full = `mcp__${input.serverName}__${name ?? ""}`;
      // As the name rides in a snapshot: quoted, then a comma.
      readBytes += utf8Bytes(full) + 3;
      if (name === null || !isMcpToolName(full) || names.has(name)) {
        skipped += 1;
        continue;
      }
      names.add(name);
      const said = isRecord(tool) ? stringOf(tool.description) : null;
      const description =
        said === null
          ? null
          : cutText(said, WORKSPACE_MCP_TOOL_DESCRIPTION_MAX);
      readBytes += description === null ? 0 : utf8Bytes(description);
      const annotations = isRecord(tool) ? tool.annotations : null;
      tools.push({
        name,
        description,
        // Only an explicit true: a tool that says nothing may write.
        readOnly: isRecord(annotations) && annotations.readOnlyHint === true,
      });
    }
    cursor = stringOf(listed.nextCursor);
    // A cursor already followed would only list the same tools again.
    if (cursor === null || followed.has(cursor)) break;
    followed.add(cursor);
    readBytes += utf8Bytes(cursor) + 1;
  }
  return {
    tools,
    skipped,
    unlistable,
    incomplete,
    ...(icons.length === 0 ? {} : { icons }),
    // A last page can take the read past what a session carries too.
    readBytes,
  };
}

/** The tools of a list a server gave a session that a session could call. */
export function seenMcpTools(
  server: string,
  tools: readonly { name: string; readOnly: boolean }[],
): (readonly [string, boolean])[] {
  const names = new Set<string>();
  return tools.flatMap(({ name, readOnly }) => {
    if (names.has(name) || !isMcpToolName(`mcp__${server}__${name}`)) return [];
    names.add(name);
    return [[name, readOnly] as const];
  });
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}
