import { isPrivateAddress } from "@werft-ai/system/ip-address";
import type { AccessKey, OpenCount } from "./access-report.ts";
import type { Refused } from "./authorizer-refusals.ts";
import { GIT_PUSH_PATH, MCP_PATH } from "./credential-route.ts";
import { type RequestLimits, requestLimitsOf } from "./granted-request.ts";
import { addressKey, hostKey, nat64Ipv4 } from "./host-key.ts";
import { isMcpAccount } from "./mcp-session-account.ts";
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
  type Undecided,
} from "./provider-line-hold.ts";
import { type WebSearchHold, webSearchHoldOf } from "./web-search.ts";

/** Who a grant's use is charged to, and what the proxy does for that. */
type Billed = {
  /**
   * What the usage report and the exchange ledger are told of who is
   * charged, handed back as given and never read: the API's `billing_ref`,
   * or the id fields of an API from before it.
   */
  charged: Readonly<Record<string, string>>;
  /** What the grant's log lines say of who that is. */
  logFields: Readonly<Record<string, string>>;
  /** Its billed calls are opened in the exchange ledger before they go. */
  ledger: boolean;
  /**
   * One call, reserved when its token was issued: its error answer is
   * reported before its caller hears. Always with the request's limits.
   */
  reservedCall: boolean;
  /** The one route it is for; null, any but the judgment route. */
  purpose: string | null;
};

const BILLING_REF = /^[A-Za-z0-9_-]{1,1024}$/;
const LOG_FIELD = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_LOG_FIELDS = 8;
const MAX_LOG_VALUE_CHARS = 512;

function logFieldsOf(value: unknown): Record<string, string> | null {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_LOG_FIELDS) return null;
  for (const [name, said] of entries) {
    if (!LOG_FIELD.test(name)) return null;
    if (typeof said !== "string" || said.length > MAX_LOG_VALUE_CHARS) {
      return null;
    }
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

/**
 * Who the answer charges: a ref with what follows from it said outright,
 * or, from an API before the ref, one kind of id fields, which says the
 * same. Null for an answer that names no one, both, or a mark it cannot
 * read: a mark passed over would be a call unbilled.
 */
function billedOf(
  body: Record<string, unknown>,
  /** The answer holds the request to a body size. */
  capped: boolean,
): Billed | null {
  const { session_id, attempt_id, judgment_id, conversation_call_id } = body;
  const { billing_ref, log_fields, ledger, reserved_call, purpose } = body;
  const ids = [session_id, attempt_id, judgment_id, conversation_call_id];
  if (billing_ref !== undefined) {
    const logFields = logFieldsOf(log_fields);
    if (
      typeof billing_ref !== "string" ||
      !BILLING_REF.test(billing_ref) ||
      logFields === null ||
      ids.some((id) => id !== undefined) ||
      (ledger !== undefined && ledger !== true) ||
      (reserved_call !== undefined && reserved_call !== true) ||
      (reserved_call === true && !capped) ||
      (purpose !== undefined && typeof purpose !== "string")
    ) {
      return null;
    }
    return {
      charged: { billing_ref },
      logFields,
      ledger: ledger === true,
      reservedCall: reserved_call === true,
      purpose: purpose ?? null,
    };
  }
  const named = (charged: Record<string, unknown>) =>
    Object.values(charged).every((id) => typeof id === "string") &&
    ids.filter((id) => id !== undefined).length === Object.keys(charged).length
      ? (charged as Record<string, string>)
      : null;
  const session = named({ session_id, attempt_id });
  if (session !== null) {
    return {
      charged: session,
      logFields: session,
      ledger: true,
      reservedCall: false,
      purpose: null,
    };
  }
  const judgment = named({ judgment_id });
  if (judgment !== null) {
    return {
      charged: judgment,
      logFields: judgment,
      ledger: true,
      reservedCall: false,
      purpose: "judgment",
    };
  }
  // A call no one but its account pays is held to its one request.
  const call = capped ? named({ conversation_call_id }) : null;
  if (call === null) return null;
  return {
    charged: call,
    logFields: call,
    ledger: false,
    reservedCall: true,
    purpose: "provider",
  };
}

/**
 * Whether the grant is one for the route. A grant for one route on another
 * is an authorizer fault, and so is any other on the judgment route or the
 * web read's, whose grants name them.
 */
export function grantedFor(grant: EgressGrant, purpose: string): boolean {
  return grant.purpose === null
    ? purpose !== "judgment" && purpose !== "web_read"
    : grant.purpose === purpose;
}

/** A judgment's call, or a billed provider call; count_tokens is free. */
export const isModelCall = (route: { purpose: string; path: string }) =>
  route.purpose === "judgment" ||
  (route.purpose === "provider" && route.path === "/v1/messages");

/** Whether the route's call is opened in the exchange ledger under the grant. */
export const ledgered = (
  grant: EgressGrant,
  route: { purpose: string; path: string },
): boolean => grant.ledger && isModelCall(route);

/** What a call that waited goes on; `body` null: as it came. */
export type Regranted = { grant: EgressGrant; body: Uint8Array | null };

/** A billed provider call's entry in the exchange ledger. */
export type LedgerCall = {
  /**
   * Null lets the call go upstream; a response answers it instead. A call
   * that waited for its budget goes only on what is returned for it: a grant
   * asked for after the wait, and its body as that grant holds it.
   */
  open(
    body: Uint8Array | null,
    signal: AbortSignal,
  ): Promise<Response | Regranted | null>;
  /** Says the provider never billed an opened call; `provider`: its error answer. */
  release(provider?: Response, kept?: number): void;
  /** Says an opened call was sent and no answer came: the API settles it now. */
  cut(): Promise<unknown>;
};

/** What the authorizer said of one question. */
export type Authorized =
  | { kind: "granted"; grant: EgressGrant }
  | Refused
  | Undecided;

export type EgressGrant = Billed & {
  upstream: URL;
  headers: Array<[string, string]>;
  /**
   * The object store route's request line as signed, path and query; null
   * for the other routes, whose path comes from the route itself.
   */
  target: string | null;
  /** The upstream was a path on the authorizer's listener: the API itself. */
  builtin: boolean;
  /** The account an MCP call goes out on (mcp-session-account.ts). */
  account?: string;
  /**
   * The authorizer's mark on what a workspace registered: judge its one
   * host:port by the address rules of its kind, not by the operator's list.
   * `public_https` is a remote MCP server on public addresses; `private`
   * is a model endpoint or MCP server an owner opened inside the private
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
   * days (package-security). Absent, only malicious releases are.
   */
  minReleaseAgeDays?: number;
  /**
   * A packages or repository grant's word on where a redirect or an LFS
   * object may be fetched from; empty or absent, from nowhere.
   */
  redirectHosts?: readonly EgressDestination[];
  /**
   * A model call's grade in its provider's line (provider-line-hold.ts):
   * its 429 is then kept from the engine and the call asked for again.
   */
  providerLine?: LineGrade;
  /**
   * A model call's hold on the web search tool (web-search.ts): refused
   * while it is off, held to the workspace's domain list otherwise.
   */
  webSearch?: WebSearchHold;
  /** The web addresses in the answer are told of (web-addresses.ts). */
  notesAddresses?: true;
  /** Counts one exchange of the grant; absent, it is counted nowhere. */
  count?: OpenCount;
};

/**
 * What an exchange is told of the call since its grant. `line`: the time the
 * call stood in its provider's line before this exchange, for its log lines
 * (lineWaited), nothing when it did not. `again`: asks for the
 * installation's hosts once, a connection standing. `unsent`: told of a call
 * the API was away for before any of it was written, which then goes on a new
 * grant; absent on a call that may not wait.
 */
export type ExchangeSince = {
  denied: () => readonly string[];
  unsure: () => boolean;
  again?: () => Promise<boolean>;
  caught?: (provider: Response) => number;
  line?: () => LineWait | Record<string, never>;
  // True as the request starts to go; false again if none of it was written.
  sending?: (may: boolean) => void;
  unsent?: () => void;
};

/**
 * The grant marks this proxy keeps to, one token each, comma separated:
 * `upstream.allow: "public_https"`, `upstream.allow: "private"`, and
 * `upstream.deny` on a grant dialled under the public rules; that it keeps
 * to them on every route, not on the MCP, model and judgment routes alone
 * (`registered-upstream-routes`); and that it hands on at once a wait whose
 * caller waits itself (LINE_CALLER_WAITS); and that a grant's
 * `redirect_hosts` is the list its redirects are followed to
 * (`registered-redirects`); and that it reads who a grant charges from its
 * `billing_ref` and marks, and hands the ref back as given (`billing-ref`);
 * and that it says by digest which call of a tool it asks for
 * (`tool-input`), and that it asks the tools' origins for nothing but the
 * files its list holds (`tool-files`); and which folder a call names
 * (`tool-folder`).
 */
export const EGRESS_FEATURES = `registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes,${LINE_CALLER_WAITS},registered-redirects,billing-ref,tool-input,tool-files,tool-folder`;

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
   * The authorizer asked. An upstream given as a `/mcp/<name>` or
   * `/git-push/<repository>` path is what the API serves itself on that
   * listener, which no worker reaches.
   */
  authorizer?: URL,
): EgressGrant | null {
  if (typeof body !== "object" || body === null) return null;
  const {
    upstream,
    request_limits,
    min_release_age_days,
    provider_line,
    redirect_hosts,
    web_search,
    notes_addresses,
  } = body as Record<string, unknown>;
  // A hold it cannot read is a grant it cannot keep to.
  const webSearch = webSearchHoldOf(web_search);
  if (webSearch === null) return null;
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
  const billed = billedOf(
    body as Record<string, unknown>,
    requestLimits?.maxRequestBytes !== undefined,
  );
  if (billed === null) return null;
  if (typeof upstream !== "object" || upstream === null) return null;
  const { url, headers, target, allow, deny, recheck, account } =
    upstream as Record<string, unknown>;
  if (typeof url !== "string" || !Array.isArray(headers)) return null;
  // Passed over, an account's session would go on under another.
  if (account !== undefined && !isMcpAccount(account)) return null;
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
  const builtin =
    authorizer !== undefined && (MCP_PATH.test(url) || GIT_PUSH_PATH.test(url));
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
    ...billed,
    upstream: parsed,
    headers: pairs,
    target: target ?? null,
    builtin,
    ...(account === undefined ? {} : { account }),
    ...(allow === "public_https" || allow === "private" ? { allow } : {}),
    ...(denied === undefined ? {} : { deny: denied }),
    ...(allow === "private" && recheck === true
      ? { recheck: true as const }
      : {}),
    ...(requestLimits === undefined ? {} : { requestLimits }),
    ...(webSearch === undefined ? {} : { webSearch }),
    ...(notes_addresses === true ? { notesAddresses: true as const } : {}),
    ...(min_release_age_days === undefined
      ? {}
      : { minReleaseAgeDays: min_release_age_days as number }),
    ...(provider_line === "first" || provider_line === "second"
      ? { providerLine: provider_line }
      : {}),
    ...(redirectHosts === undefined ? {} : { redirectHosts }),
  };
}

/**
 * The access record the authorizer keeps of a repository's or a public
 * registry's grant, `counted: {route, route_ref}`. Null for a grant it keeps
 * none of, and for a mark this proxy cannot read: its exchanges are then
 * counted nowhere, which the API tells apart from none made.
 */
export function countedAs(
  granted: unknown,
): Pick<AccessKey, "route" | "routeRef"> | null {
  const { counted } = granted as { counted?: unknown };
  if (typeof counted !== "object" || counted === null) return null;
  const { route, route_ref } = counted as Record<string, unknown>;
  return (route === "repository" || route === "packages") &&
    typeof route_ref === "string"
    ? { route, routeRef: route_ref }
    : null;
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

/**
 * The installation's own hosts as the authorizer tells them now, or null
 * when it does not: asked once a connection to a registered private
 * upstream stands. No token of the call's goes with it, so a call whose one
 * grant used its token up (a session title) is asked about as any other.
 */
export async function deniedNow(
  privateDenyUrl: URL,
  authorizerToken: string,
  timeoutMs: number,
): Promise<string[] | null> {
  try {
    const response = await fetch(privateDenyUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authorizerToken}`,
        "content-type": "application/json",
      },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    const body: unknown = await response.json().catch(() => null);
    const deny = denyOf((body as { deny?: unknown } | null)?.deny);
    // A list that names nothing is not one: the API always holds itself.
    return deny === null || deny.length === 0 ? null : deny;
  } catch {
    return null;
  }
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
 * no mark: the route's own policy decides, which the proxy keeps empty, so
 * such an upstream is refused.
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
