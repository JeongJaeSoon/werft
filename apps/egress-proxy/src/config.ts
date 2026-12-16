import { DEFAULT_CREDENTIAL_PORT } from "./credential.ts";
import { type ProxyLogLevel, resolveProxyLogLevel } from "./logger.ts";
import {
  type EgressDestination,
  normalizeHost,
  parseDestinations,
} from "./policy.ts";
import { DEFAULT_PROXY_PORT } from "./proxy.ts";
import type { BodyRoom } from "./request-bodies.ts";

export type EgressProxyEnvironment = {
  /** The API's authorizer, which the credential routes ask per request. */
  EGRESS_AUTHORIZER_TOKEN?: string | undefined;
  EGRESS_AUTHORIZER_URL?: string | undefined;
  EGRESS_CREDENTIAL_PORT?: string | undefined;
  /**
   * Upstreams only the credential routes may reach, never a worker directly:
   * the object store above all, which the object store route signs for and
   * which (LocalStack) may take any signature at all.
   */
  EGRESS_CREDENTIAL_ALLOWLIST?: string | undefined;
  EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST?: string | undefined;
  /**
   * Read no more, each only named, when set, as removed: the packages
   * redirect hosts are the console's now, sent on each packages and
   * repository grant, and the two forward lists were carried into the
   * workspaces' allowed addresses, which the forward proxy asks the API for.
   */
  EGRESS_PACKAGES_REDIRECT_ALLOWLIST?: string | undefined;
  EGRESS_ALLOWLIST?: string | undefined;
  EGRESS_PRIVATE_ALLOWLIST?: string | undefined;
  EGRESS_PROXY_HOST?: string | undefined;
  EGRESS_PROXY_PORT?: string | undefined;
  /** Request body rooms in MiB, each over what the container's memory gives. */
  EGRESS_BODY_ROOM_OBJECT_STORE_MIB?: string | undefined;
  EGRESS_BODY_ROOM_MODEL_MIB?: string | undefined;
  EGRESS_BODY_ROOM_OTHER_MIB?: string | undefined;
  /**
   * The worker gateway, the same value the scheduler hands workers: the one
   * destination a worker reaches without asking the API, and what the
   * forward proxy sends there over plain http stands in the control line.
   */
  WORKER_GATEWAY_URL?: string | undefined;
  /**
   * The API's trace ingest, the same value the API hands workers. A worker
   * reaches it without asking: as the installation's own address no
   * workspace row can open it.
   */
  TRACE_INGEST_URL?: string | undefined;
  LOG_LEVEL?: string | undefined;
  [key: string]: string | undefined;
};

export type EgressProxyConfig = {
  /**
   * The worker gateway's host and port, whatever its scheme, then the trace
   * ingest's when one is set.
   */
  allowPrivate: EgressDestination[];
  /** The rooms the env sets, in MiB; the others are solved from memory. */
  bodyRoomMib: Partial<Record<BodyRoom, number>>;
  /** The credential routes, or null when this proxy has none. */
  credential: EgressCredentialConfig | null;
  /** The control API workers call through the forward proxy, or null. */
  gateway: EgressDestination | null;
  hostname: string;
  logLevel: ProxyLogLevel;
  port: number;
  /** Variables still set that this proxy reads no more, by name. */
  removed: string[];
};

type EgressCredentialConfig = {
  /** Added to the forward allowlists for the credential routes' upstreams. */
  allow: EgressDestination[];
  allowPrivate: EgressDestination[];
  authorizerToken: string;
  authorizerUrl: string;
  port: number;
};

export function egressProxyConfigFromEnv(
  environment: EgressProxyEnvironment,
): EgressProxyConfig {
  const gatewayAt = httpUrl(
    "WORKER_GATEWAY_URL",
    environment.WORKER_GATEWAY_URL,
  );
  // Without the gateway every worker would fail silently: it reaches the
  // control API through this proxy and nothing else.
  if (gatewayAt === null) {
    throw new Error(
      "WORKER_GATEWAY_URL must name the worker gateway, the one destination workers reach without asking the API",
    );
  }
  const ingestAt = httpUrl("TRACE_INGEST_URL", environment.TRACE_INGEST_URL);
  const floor = [
    { name: "WORKER_GATEWAY_URL", url: gatewayAt },
    ...(ingestAt === null ? [] : [{ name: "TRACE_INGEST_URL", url: ingestAt }]),
  ].map(({ name, url }) => ({
    name,
    destination: { host: normalizeHost(url.hostname), port: urlPort(url) },
  }));
  const credential = credentialConfig(environment);
  // A credential route's upstream reached by the forward proxy too is a way
  // round the route. Compared by name as written; one upstream under two
  // names is not caught.
  const credentialUpstreams = new Set(
    [...(credential?.allow ?? []), ...(credential?.allowPrivate ?? [])].map(
      ({ host, port }) => `${host}:${port}`,
    ),
  );
  for (const { name, destination } of floor) {
    const at = `${destination.host}:${destination.port}`;
    if (credentialUpstreams.has(at)) {
      throw new Error(
        `${at} must not be a credential route's upstream: it is ${name}, which a worker reaches without its credential route`,
      );
    }
  }
  const allowPrivate = floor.map(({ destination }) => destination);
  return {
    allowPrivate,
    bodyRoomMib: bodyRoomMib(environment),
    credential,
    gateway: gatewayAt.protocol === "https:" ? null : (allowPrivate[0] ?? null),
    hostname: environment.EGRESS_PROXY_HOST ?? "0.0.0.0",
    logLevel: resolveProxyLogLevel(environment.LOG_LEVEL),
    port: port(
      environment.EGRESS_PROXY_PORT,
      DEFAULT_PROXY_PORT,
      "EGRESS_PROXY_PORT",
    ),
    removed: (
      [
        ["EGRESS_ALLOWLIST", environment.EGRESS_ALLOWLIST],
        ["EGRESS_PRIVATE_ALLOWLIST", environment.EGRESS_PRIVATE_ALLOWLIST],
        [
          "EGRESS_PACKAGES_REDIRECT_ALLOWLIST",
          environment.EGRESS_PACKAGES_REDIRECT_ALLOWLIST,
        ],
      ] as const
    )
      .filter(([, value]) => (value ?? "").trim() !== "")
      .map(([name]) => name),
  };
}

/**
 * An http or https URL, null when unset. Only an http gateway stands in the
 * control line: an https one a worker reaches through a CONNECT tunnel.
 */
function httpUrl(name: string, value: string | undefined): URL | null {
  if (value === undefined || value.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must be http or https`);
  }
  return url;
}

function urlPort(url: URL): number {
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

const CREDENTIAL_VARIABLES = [
  "EGRESS_AUTHORIZER_URL",
  "EGRESS_AUTHORIZER_TOKEN",
] as const;

/**
 * All or nothing: a proxy with the routes but no authorizer would refuse
 * every worker's provider call, and that should stop it at start.
 */
function credentialConfig(
  environment: EgressProxyEnvironment,
): EgressCredentialConfig | null {
  const set = CREDENTIAL_VARIABLES.filter(
    (name) => (environment[name] ?? "") !== "",
  );
  if (set.length === 0) return null;
  if (set.length !== CREDENTIAL_VARIABLES.length) {
    throw new Error(
      `${CREDENTIAL_VARIABLES.join(" and ")} must be set together`,
    );
  }
  const url = environment.EGRESS_AUTHORIZER_URL ?? "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("EGRESS_AUTHORIZER_URL is not a URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("EGRESS_AUTHORIZER_URL must be http or https");
  }
  const token = environment.EGRESS_AUTHORIZER_TOKEN ?? "";
  if (token.length < 32) {
    throw new Error("EGRESS_AUTHORIZER_TOKEN must be at least 32 characters");
  }
  return {
    allow: parseDestinations(
      environment.EGRESS_CREDENTIAL_ALLOWLIST ?? "",
      "EGRESS_CREDENTIAL_ALLOWLIST",
    ),
    allowPrivate: parseDestinations(
      environment.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST ?? "",
      "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST",
    ),
    authorizerToken: token,
    authorizerUrl: parsed.href,
    port: port(
      environment.EGRESS_CREDENTIAL_PORT,
      DEFAULT_CREDENTIAL_PORT,
      "EGRESS_CREDENTIAL_PORT",
    ),
  };
}

const BODY_ROOM_VARIABLES = {
  stored: "EGRESS_BODY_ROOM_OBJECT_STORE_MIB",
  called: "EGRESS_BODY_ROOM_MODEL_MIB",
  other: "EGRESS_BODY_ROOM_OTHER_MIB",
} as const satisfies Record<BodyRoom, string>;

function bodyRoomMib(
  environment: EgressProxyEnvironment,
): Partial<Record<BodyRoom, number>> {
  const rooms: Partial<Record<BodyRoom, number>> = {};
  for (const [room, name] of Object.entries(BODY_ROOM_VARIABLES)) {
    const value = environment[name];
    if (value === undefined || value === "") continue;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new Error(`${name} ${value} is not a positive whole number of MiB`);
    }
    rooms[room as BodyRoom] = parsed;
  }
  return rooms;
}

function port(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`${name} ${value} is not a port`);
  }
  return parsed;
}
