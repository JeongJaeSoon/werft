import { MCP_PATH } from "./credential-route.ts";
import { type RequestLimits, requestLimitsOf } from "./granted-request.ts";
import { addressKey, hostKey, nat64Ipv4 } from "./host-key.ts";
import { isPrivateAddress } from "./ip-address.ts";
import {
  classifyAddress,
  type EgressDestination,
  type EgressPolicy,
  normalizeHost,
  parseDestination,
} from "./policy.ts";
import {
  LINE_CALLER_WAITS,
  type LineGrade,
  type LineWait,
} from "./provider-line-hold.ts";

/** Who a grant's use is charged to, as the API's usage report names it. */
export function chargedOf(grant: EgressGrant): Record<string, string | null> {
  if (grant.judgmentId !== null) return { judgment_id: grant.judgmentId };
  if (grant.conversationCallId !== null) {
    return { conversation_call_id: grant.conversationCallId };
  }
  return { session_id: grant.sessionId, attempt_id: grant.attemptId };
}

export type EgressGrant = {
  /** A session route's grant: the attempt its use is charged to. */
  sessionId: string | null;
  attemptId: string | null;
  /** The judgment route's grant: the judgment its use is charged to. */
  judgmentId: string | null;
  /**
   * A conversation call's grant: the call its use is charged to, which no
   * session or judgment pays. Always with the request's limits.
   */
  conversationCallId: string | null;
  upstream: URL;
  headers: Array<[string, string]>;
  /**
   * The object store route's request line as signed, path and query; null
   * for the other routes, whose path comes from the route itself.
   */
  target: string | null;
  /** The upstream was a `/mcp/<name>` path on the authorizer's listener. */
  builtin: boolean;
  /**
   * The authorizer's mark on what a workspace registered: judge its one
   * host:port by the address rules of its kind, not by the operator's list.
   * `public_https` is a remote MCP server on public addresses; `private`
   * is a model endpoint or MCP server an admin opened inside the private
   * plane. Absent when not sent or not understood.
   */
  allow?: "public_https" | "private";
  /**
   * The installation's own hosts as the authorizer names them, each in the
   * spelling `hostKey` gives. Never dialled. Always with `private`; on a
   * grant dialled under the public rules, when the authorizer sends one.
   */
  deny?: readonly string[];
  /**
   * On a `private` grant, the authorizer's word that it tells its own
   * hosts again when asked: they are then asked for once the connection to
   * the upstream stands, before the request is written. Absent from an
   * authorizer before that, which is asked nothing more.
   */
  recheck?: true;
  /**
   * The one request the grant covers (a session title call or a
   * conversation call), when it says.
   */
  requestLimits?: RequestLimits;
  /**
   * A public registry's grant: hold back releases younger than this many
   * days (package-age.ts). Absent, the registry is relayed as it answers.
   */
  minReleaseAgeDays?: number;
  /**
   * A packages or repository grant's word on where a redirect or an LFS
   * object may be fetched from, in place of this proxy's own list; empty,
   * from nowhere. Absent, the proxy's list decides.
   */
  redirectHosts?: readonly EgressDestination[];
  /**
   * A model call's grade in its provider's line (provider-line-hold.ts):
   * its 429 is then kept from the engine and the call asked for again.
   */
  providerLine?: LineGrade;
};

/**
 * What an exchange is told of the call since its grant. `line`: the time the
 * call stood in its provider's line before this exchange, for its log lines
 * (lineWaited), nothing when it did not.
 */
export type ExchangeSince = {
  denied: () => readonly string[];
  unsure: () => boolean;
  again?: () => Promise<boolean>;
  caught?: (provider: Response) => number;
  line?: () => LineWait | Record<string, never>;
};

/**
 * The grant marks this proxy keeps to, one token each, comma separated:
 * `upstream.allow: "public_https"`, `upstream.allow: "private"`, and
 * `upstream.deny` on a grant dialled under the public rules; that it keeps
 * to them on every route, not on the MCP, model and judgment routes alone
 * (`registered-upstream-routes`); and that it hands on at once a wait whose
 * caller waits itself (LINE_CALLER_WAITS); and that a grant's
 * `redirect_hosts` is the list its redirects are followed to
 * (`registered-redirects`).
 */
export const EGRESS_FEATURES = `registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes,${LINE_CALLER_WAITS},registered-redirects`;

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
const REQUEST_TARGET = /^\/[!-~]*$/;

/**
 * The authorizer's answer, checked field by field: the proxy has no schema
 * library, and it is about to put these bytes on the wire with a credential
 * in them.
 */
export function parseGrant(
  body: unknown,
  /**
   * The authorizer asked. An MCP upstream given as a `/mcp/<name>` path is a
   * server the API serves itself on that listener, which no worker reaches.
   */
  authorizer?: URL,
): EgressGrant | null {
  if (typeof body !== "object" || body === null) return null;
  const {
    session_id,
    attempt_id,
    judgment_id,
    conversation_call_id,
    upstream,
    request_limits,
    min_release_age_days,
    provider_line,
    redirect_hosts,
  } = body as Record<string, unknown>;
  const requestLimits =
    request_limits === undefined ? undefined : requestLimitsOf(request_limits);
  // A limit it cannot read is a grant it cannot keep to.
  if (requestLimits === null) return null;
  const redirectHosts =
    redirect_hosts === undefined ? undefined : redirectHostsOf(redirect_hosts);
  if (redirectHosts === null) return null;
  if (
    min_release_age_days !== undefined &&
    (!Number.isSafeInteger(min_release_age_days) ||
      (min_release_age_days as number) < 1)
  ) {
    return null;
  }
  const session =
    typeof session_id === "string" &&
    typeof attempt_id === "string" &&
    judgment_id === undefined &&
    conversation_call_id === undefined;
  const judgment =
    typeof judgment_id === "string" &&
    session_id === undefined &&
    attempt_id === undefined &&
    conversation_call_id === undefined;
  // A call no one but its account pays is held to its one request.
  const conversationCall =
    typeof conversation_call_id === "string" &&
    session_id === undefined &&
    attempt_id === undefined &&
    judgment_id === undefined &&
    requestLimits?.maxRequestBytes !== undefined;
  if (!session && !judgment && !conversationCall) return null;
  if (typeof upstream !== "object" || upstream === null) return null;
  const { url, headers, target, allow, deny, recheck } = upstream as Record<
    string,
    unknown
  >;
  if (typeof url !== "string" || !Array.isArray(headers)) return null;
  // A private mark without a deny list it can read is a grant it cannot
  // keep to, and so is any other grant with a list it cannot read. A list
  // only ever holds off more: it opens nothing.
  const denied =
    allow === "private" || deny !== undefined ? denyOf(deny) : undefined;
  if (denied === null) return null;
  if (
    target !== undefined &&
    (typeof target !== "string" || !REQUEST_TARGET.test(target))
  ) {
    return null;
  }
  const builtin = authorizer !== undefined && MCP_PATH.test(url);
  let parsed: URL;
  try {
    parsed = builtin ? new URL(url, authorizer) : new URL(url);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return null;
  }
  const pairs: Array<[string, string]> = [];
  for (const entry of headers) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string" ||
      !HEADER_NAME.test(entry[0]) ||
      !HEADER_VALUE.test(entry[1])
    ) {
      return null;
    }
    pairs.push([entry[0].toLowerCase(), entry[1]]);
  }
  return {
    sessionId: session ? (session_id as string) : null,
    attemptId: session ? (attempt_id as string) : null,
    judgmentId: judgment ? (judgment_id as string) : null,
    conversationCallId: conversationCall
      ? (conversation_call_id as string)
      : null,
    upstream: parsed,
    headers: pairs,
    target: target ?? null,
    builtin,
    ...(allow === "public_https" || allow === "private" ? { allow } : {}),
    ...(denied === undefined ? {} : { deny: denied }),
    ...(allow === "private" && recheck === true
      ? { recheck: true as const }
      : {}),
    ...(requestLimits === undefined ? {} : { requestLimits }),
    ...(min_release_age_days === undefined
      ? {}
      : { minReleaseAgeDays: min_release_age_days as number }),
    ...(provider_line === "first" || provider_line === "second"
      ? { providerLine: provider_line }
      : {}),
    ...(redirectHosts === undefined ? {} : { redirectHosts }),
  };
}

function redirectHostsOf(value: unknown): EgressDestination[] | null {
  if (!Array.isArray(value) || value.length > MAX_REDIRECT_HOSTS) return null;
  const hosts: EgressDestination[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    try {
      hosts.push(parseDestination(entry, "redirect_hosts"));
    } catch {
      return null;
    }
  }
  return hosts;
}

export function portOf(upstream: URL): number {
  if (upstream.port !== "") return Number(upstream.port);
  return upstream.protocol === "https:" ? 443 : 80;
}

const MAX_DENIED_HOSTS = 256;
const MAX_REDIRECT_HOSTS = 256;
export const AUTHORIZER_ADDRESS_MEMORY_MS = 5 * 60_000;
export const MAX_AUTHORIZER_ADDRESSES = 64;

export function denyOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_DENIED_HOSTS) return null;
  const hosts: string[] = [];
  for (const entry of value) {
    const key = typeof entry === "string" ? hostKey(entry) : null;
    if (key === null) return null;
    hosts.push(key);
  }
  return hosts;
}

/** Whether the grant's upstream is dialled under the registered private rules. */
export function registeredPrivate(grant: EgressGrant): boolean {
  return grant.allow === "private" && !grant.builtin;
}

/**
 * Whether the grant's upstream, if it is dialled under the public rules, is
 * held off the installation's own hosts its grant names: an API judged the name
 * before it granted, and the name may answer this proxy with another address.
 */
export function registeredPublicDeny(grant: EgressGrant): boolean {
  return (
    grant.allow !== "private" && grant.deny !== undefined && !grant.builtin
  );
}

/**
 * Why an upstream under the public rules is not dialled at `addresses`: its
 * name or one of them is in `installation`, in any spelling. Null when none is.
 */
export function installationRefusal(
  host: string,
  addresses: readonly string[],
  installation: ReadonlySet<string>,
): string | null {
  if (installation.has(hostKey(host) ?? host)) {
    return `${host} is the installation's own`;
  }
  for (const address of addresses) {
    const keys = [addressKey(address), nat64Ipv4(address)];
    if (keys.some((key) => key !== null && installation.has(key))) {
      return `${address} is the installation's own`;
    }
  }
  return null;
}

/**
 * The policy a grant's upstream is dialled under, on every route. An upstream
 * the authorizer marked gets a policy of its own host:port alone: marked
 * `public_https`, it is held to the public address rules; marked `private`,
 * to the private ones, with `privateRefusal` on top. A mark on the built-in
 * server or `public_https` on plain http changes nothing, and neither does
 * no mark: the operator's list decides as it did before the marks existed.
 */
export function upstreamPolicy(
  grant: EgressGrant,
  policy: EgressPolicy,
): EgressPolicy {
  const only = [
    {
      host: normalizeHost(grant.upstream.hostname),
      port: portOf(grant.upstream),
    },
  ];
  if (registeredPrivate(grant)) {
    return { allow: [], allowPrivate: only };
  }
  if (
    grant.builtin ||
    grant.allow !== "public_https" ||
    grant.upstream.protocol !== "https:"
  ) {
    return policy;
  }
  return { allow: only, allowPrivate: [] };
}

/**
 * What a registered private upstream may never be, as host keys: the hosts
 * its grant denies, the authorizer's host, and `addresses`, which are this
 * proxy's own and the ones the authorizer's name resolves to.
 */
export function installationHosts(
  denied: readonly string[],
  authorizerHost: string,
  addresses: readonly string[],
): ReadonlySet<string> {
  return new Set([...denied, authorizerHost, ...addressKeys(addresses)]);
}

/** The keys of the addresses among `answers`; what is no address is dropped. */
export function addressKeys(answers: readonly string[]): string[] {
  return answers.flatMap((answer) => {
    const key = classifyAddress(answer) === null ? null : addressKey(answer);
    return key === null ? [] : [key];
  });
}

/**
 * What a name resolved to, kept for `memoryMs`: a request to it may still
 * ride a connection to an address the name no longer answers with. Holds
 * `max` at most, and is null for as long as one it could not hold would
 * have been kept: a set with a hole is no answer.
 */
export function addressMemory(
  memoryMs: number,
  max: number,
  now: () => number = () => performance.now(),
): (resolved: readonly string[]) => string[] | null {
  const until = new Map<string, number>();
  let holeUntil = Number.NEGATIVE_INFINITY;
  return (resolved) => {
    const at = now();
    for (const [address, end] of until) if (end <= at) until.delete(address);
    for (const address of resolved) {
      if (until.has(address) || until.size < max) {
        until.set(address, at + memoryMs);
      } else {
        holeUntil = at + memoryMs;
      }
    }
    return at < holeUntil ? null : [...until.keys()];
  };
}

/**
 * Why a registered private upstream is not dialled at `address`; null when
 * it may be. On top of what `decideEgress` refuses under every list
 * (metadata, link-local, multicast, reserved, unspecified): the address is
 * private as written, so neither loopback nor IPv4 carried inside IPv6, and
 * it is nothing of the installation's own.
 */
export function privateRefusal(
  address: string,
  installation: ReadonlySet<string>,
): string | null {
  const key = addressKey(address);
  if (key !== null && installation.has(key)) {
    return `${address} is the installation's own`;
  }
  const kind = classifyAddress(address);
  if (kind !== "private") return `${address} is ${kind}, not private`;
  if (key === null) return `${address} has no spelling to compare`;
  if (!isPrivateAddress(address)) {
    return `${address} carries an IPv4 address, and is not private as written`;
  }
  return null;
}
