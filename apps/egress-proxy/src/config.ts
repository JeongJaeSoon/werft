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
   * Read no more: the packages redirect hosts are the console's now, sent on
   * each packages and repository grant. Only named, when set, as removed.
   */
  EGRESS_PACKAGES_REDIRECT_ALLOWLIST?: string | undefined;
  /** Public destinations, `host:port`, comma separated. */
  EGRESS_ALLOWLIST?: string | undefined;
  /** Destinations deliberately inside the private plane. */
  EGRESS_PRIVATE_ALLOWLIST?: string | undefined;
  EGRESS_PROXY_HOST?: string | undefined;
  EGRESS_PROXY_PORT?: string | undefined;
  /** Request body rooms in MiB, each over what the container's memory gives. */
  EGRESS_BODY_ROOM_OBJECT_STORE_MIB?: string | undefined;
  EGRESS_BODY_ROOM_MODEL_MIB?: string | undefined;
  EGRESS_BODY_ROOM_OTHER_MIB?: string | undefined;
  /**
   * The worker gateway, the same value the scheduler hands workers: what
   * the forward proxy sends there stands in the control line.
   */
  WORKER_GATEWAY_URL?: string | undefined;
  LOG_LEVEL?: string | undefined;
  [key: string]: string | undefined;
};

export type EgressProxyConfig = {
  allow: EgressDestination[];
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
  const allow = parseDestinations(
    environment.EGRESS_ALLOWLIST ?? "",
    "EGRESS_ALLOWLIST",
  );
  const allowPrivate = parseDestinations(
    environment.EGRESS_PRIVATE_ALLOWLIST ?? "",
    "EGRESS_PRIVATE_ALLOWLIST",
  );
  // A proxy that allows nothing is almost always a missing variable rather
  // than a deliberate lockdown, and it would fail every worker silently.
  if (allow.length === 0 && allowPrivate.length === 0) {
    throw new Error(
      "EGRESS_ALLOWLIST or EGRESS_PRIVATE_ALLOWLIST must name at least one destination",
    );
  }
  const credential = credentialConfig(environment);
  // A credential route's upstream on a forward list is a way round the
  // route: an installation still carrying the legacy allowlists must
  // stop here rather than keep that bypass open after an upgrade. Compared
  // by name as written; one upstream under two names is not caught.
  const forward = new Set(
    [...allow, ...allowPrivate].map(({ host, port }) => `${host}:${port}`),
  );
  const overlap = [
    ...(credential?.allow ?? []),
    ...(credential?.allowPrivate ?? []),
  ]
    .map(({ host, port }) => `${host}:${port}`)
    .filter((destination) => forward.has(destination));
  if (overlap.length > 0) {
    throw new Error(
      `${overlap.join(", ")} must be on EGRESS_CREDENTIAL_(PRIVATE_)ALLOWLIST alone: on EGRESS_ALLOWLIST or EGRESS_PRIVATE_ALLOWLIST a worker reaches it without its credential route`,
    );
  }
  return {
    allow,
    allowPrivate,
    bodyRoomMib: bodyRoomMib(environment),
    credential,
    gateway: gateway(environment.WORKER_GATEWAY_URL),
    hostname: environment.EGRESS_PROXY_HOST ?? "0.0.0.0",
    logLevel: resolveProxyLogLevel(environment.LOG_LEVEL),
    port: port(
      environment.EGRESS_PROXY_PORT,
      DEFAULT_PROXY_PORT,
      "EGRESS_PROXY_PORT",
    ),
    removed:
      (environment.EGRESS_PACKAGES_REDIRECT_ALLOWLIST ?? "").trim() === ""
        ? []
        : ["EGRESS_PACKAGES_REDIRECT_ALLOWLIST"],
  };
}

/**
 * The gateway's host and port as a worker's request names them. Null when
 * unset, and for an https gateway: a worker reaches that through a CONNECT
 * tunnel, which is never the control line's.
 */
function gateway(value: string | undefined): EgressDestination | null {
  if (value === undefined || value === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("WORKER_GATEWAY_URL is not a URL");
  }
  if (url.protocol === "https:") return null;
  if (url.protocol !== "http:") {
    throw new Error("WORKER_GATEWAY_URL must be http or https");
  }
  return {
    host: normalizeHost(url.hostname),
    port: url.port === "" ? 80 : Number(url.port),
  };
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
