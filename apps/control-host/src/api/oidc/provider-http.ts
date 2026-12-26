import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  type AddressClass,
  classifyAddress,
  isMetadataName,
  upstreamExchange,
} from "@werft-ai/system";
import { OidcUnavailableError } from "./errors.ts";
import {
  addressKey,
  hostKey,
  registeredNetwork,
} from "./registered-network.ts";

/** A connection nobody took, as `fetch` and a socket name it. */
const REFUSED_CODES: ReadonlySet<unknown> = new Set([
  "ConnectionRefused",
  "ECONNREFUSED",
]);
const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * `refuse`: https only, and never a loopback address. `loopback`: plain http
 * to a loopback host as well, for an installation whose console is itself on
 * loopback.
 *
 * `privateHosts` set: a narrower policy, for URLs a workspace admin rather
 * than the operator chose. Only those host:port entries may be plain http or
 * resolve to a private or loopback address; every other host must be https
 * and public. `plainHttp` is not read then.
 */
export type NetworkPolicy = {
  plainHttp: "refuse" | "loopback";
  privateHosts?: readonly string[];
  /**
   * A `privateHosts` entry must then resolve to private or loopback
   * addresses only, as the egress proxy holds a credential route's private
   * host: one whose name now answers a public address is not sent a token.
   */
  privateHostsStayPrivate?: boolean;
  /**
   * The installation's own hosts (keys), asked after the name resolves: a
   * `privateHosts` entry that is one of them, or resolves to an address of
   * one, is not sent to; null, nothing is sent to such an entry. A host off
   * that list has to be public and is not asked about.
   */
  privateHostsOwn?: () => Promise<ReadonlySet<string> | null>;
  /**
   * Set: the URL is an upstream registered as private. It may be plain
   * http, every address must be private as `registeredNetwork` judges it,
   * and none may be one of the installation's `own` hosts (keys), asked
   * after the name resolves; null, nothing is sent. Nothing else of the
   * policy is read then.
   */
  registeredPrivate?: { own: () => Promise<ReadonlySet<string> | null> };
  /**
   * Set: the URL is an upstream registered as public. Its answers must be
   * public as `registeredNetwork` judges them against the installation's
   * `own` hosts (keys), asked after the name resolves: one of them, or an
   * answer that is not public, is not sent to. Null, nothing is sent, as a
   * public answer may be one of them no one has said yet. The rest of the
   * policy is kept besides.
   */
  registeredPublic?: { own: () => Promise<ReadonlySet<string> | null> };
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `host:port` as the egress allowlists write it, the port always present. */
export function hostPortOf(url: URL): string {
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `${host}:${port}`;
}

const insidePrivate = (url: URL, policy: NetworkPolicy): boolean =>
  policy.privateHosts?.includes(hostPortOf(url)) ?? false;

/** Null when the URL is one this client may send a request or a browser to. */
export function endpointProblem(
  value: unknown,
  policy: NetworkPolicy,
): "invalid_url" | "insecure_endpoint" | null {
  if (typeof value !== "string" || !URL.canParse(value)) return "invalid_url";
  const url = new URL(value);
  if (url.username !== "" || url.password !== "" || value.includes("#")) {
    return "invalid_url";
  }
  if (url.protocol === "https:") return null;
  if (url.protocol !== "http:") return "invalid_url";
  if (policy.registeredPrivate !== undefined) return null;
  if (policy.privateHosts !== undefined) {
    return insidePrivate(url, policy) ? null : "insecure_endpoint";
  }
  if (policy.plainHttp === "loopback" && LOOPBACK_HOSTS.has(url.hostname)) {
    return null;
  }
  return "insecure_endpoint";
}

export type ResolvedAddress = { address: string; family: number };
export type Lookup = (host: string) => Promise<readonly ResolvedAddress[]>;

export type ProviderRequestInit = {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  /** Ten seconds when absent. */
  timeoutMs?: number;
  /** 1 MiB when absent. A longer body is not read to its end. */
  maxBodyBytes?: number;
};
export type ProviderResponse = { status: number; text: string };
export type PinnedResponse = ProviderResponse & {
  headers: Headers;
  /** The body as it came; `text` is the same bytes read as UTF-8. */
  bytes: Uint8Array;
};
export type PinnedRequest = (
  url: string,
  init: ProviderRequestInit,
  policy: NetworkPolicy,
) => Promise<PinnedResponse>;
/**
 * One request to a provider endpoint. Throws OidcUnavailableError when it
 * did not complete, answered 5xx, or may not be sent; any other answer,
 * a redirect included, is the caller's to read.
 */
export type ProviderRequest = (
  url: string,
  init: ProviderRequestInit,
  policy: NetworkPolicy,
) => Promise<ProviderResponse>;

const REFUSED_CLASSES: readonly (AddressClass | null)[] = [
  null,
  "link_local",
  "metadata",
  "multicast",
  "reserved",
  "unspecified",
];

async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("response body is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Every address `url`'s name resolves to, each judged under `policy`, not
 * only the one a request would use: a name that can resolve to a refused
 * address is refused. Throws OidcUnavailableError `unreachable` when the
 * name did not resolve before `deadline`, `address_not_allowed` when an
 * answer is refused.
 */
export async function judgedAddresses(
  url: URL,
  policy: NetworkPolicy,
  lookup: Lookup,
  deadline: AbortSignal,
): Promise<readonly [ResolvedAddress, ...ResolvedAddress[]]> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isMetadataName(host)) {
    throw new OidcUnavailableError(
      "address_not_allowed",
      "Provider endpoint is a metadata service",
    );
  }
  const timedOut = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), {
      once: true,
    });
  });
  timedOut.catch(() => {});
  let answers: readonly ResolvedAddress[];
  try {
    // A lookup cannot be cancelled; one that answers late is not used.
    answers = await Promise.race([lookup(host), timedOut]);
  } catch (error) {
    throw new OidcUnavailableError(
      "unreachable",
      `Provider name did not resolve: ${error instanceof Error ? error.name : "error"}`,
      { timedOut: deadline.aborted },
    );
  }
  const [first, ...rest] = answers;
  if (!first) {
    throw new OidcUnavailableError(
      "unreachable",
      "Provider name did not resolve",
    );
  }
  if (policy.registeredPrivate !== undefined) {
    // Asked after the answer: a component that holds an address the name
    // answered with and shows in this ask is refused.
    let own: ReadonlySet<string> | null;
    try {
      own = await Promise.race([policy.registeredPrivate.own(), timedOut]);
    } catch (error) {
      throw new OidcUnavailableError(
        "unreachable",
        `The installation's own addresses could not be told: ${error instanceof Error ? error.name : "error"}`,
        { timedOut: deadline.aborted },
      );
    }
    if (own === null) {
      throw new OidcUnavailableError(
        "unreachable",
        "The installation's own addresses could not be told",
      );
    }
    const network = registeredNetwork(
      host,
      answers.map(({ address }) => address),
      own,
    );
    if (network !== "private") {
      throw new OidcUnavailableError(
        "address_not_allowed",
        "A registered private endpoint resolves to an address it may not be",
      );
    }
    return [first, ...rest];
  }
  if (policy.registeredPublic !== undefined) {
    const addresses = answers.map(({ address }) => address);
    // An internal-network answer fails the public rules whatever the
    // installation's own addresses turn out to be: told before they are read.
    if (registeredNetwork(host, addresses, new Set()) !== "public") {
      throw new OidcUnavailableError(
        "address_not_allowed",
        "A registered public endpoint resolves to an address it may not be",
      );
    }
    let own: ReadonlySet<string> | null;
    try {
      own = await Promise.race([policy.registeredPublic.own(), timedOut]);
    } catch (error) {
      throw new OidcUnavailableError(
        "installation_hosts_pending",
        `The installation's own addresses could not be told: ${error instanceof Error ? error.name : "error"}`,
        { timedOut: deadline.aborted },
      );
    }
    if (own === null) {
      throw new OidcUnavailableError(
        "installation_hosts_pending",
        "The installation's own addresses could not be told, and a public endpoint waits for them",
      );
    }
    if (registeredNetwork(host, addresses, own) !== "public") {
      throw new OidcUnavailableError(
        "address_not_allowed",
        "A registered public endpoint resolves to an address it may not be",
      );
    }
  }
  const narrow = policy.privateHosts !== undefined;
  const inside = insidePrivate(url, policy);
  if (inside && policy.privateHostsOwn !== undefined) {
    // Asked after the answer, as for a registered private endpoint: the
    // operator listed the name, not whatever it answers with today.
    let own: ReadonlySet<string> | null;
    try {
      own = await Promise.race([policy.privateHostsOwn(), timedOut]);
    } catch (error) {
      throw new OidcUnavailableError(
        "unreachable",
        `The installation's own addresses could not be told: ${error instanceof Error ? error.name : "error"}`,
        { timedOut: deadline.aborted },
      );
    }
    if (own === null) {
      throw new OidcUnavailableError(
        "unreachable",
        "The installation's own addresses could not be told",
      );
    }
    const keys = [
      hostKey(host),
      ...answers.map((one) => addressKey(one.address)),
    ];
    // Every loopback address is this process's, whichever of them its
    // interface is given as.
    const loopback = answers.some(
      ({ address }) =>
        classifyAddress(address) === "loopback" ||
        classifyAddress(addressKey(address) ?? address) === "loopback",
    );
    if (loopback || keys.some((key) => key === null || own.has(key))) {
      throw new OidcUnavailableError(
        "address_not_allowed",
        "Provider resolves to one of the installation's own addresses",
      );
    }
  }
  for (const { address } of answers) {
    const addressClass = classifyAddress(address);
    if (
      REFUSED_CLASSES.includes(addressClass) ||
      (narrow
        ? inside
          ? policy.privateHostsStayPrivate === true && addressClass === "public"
          : addressClass === "private" || addressClass === "loopback"
        : addressClass === "loopback" && policy.plainHttp === "refuse")
    ) {
      throw new OidcUnavailableError(
        "address_not_allowed",
        `Provider resolves to a ${addressClass ?? "malformed"} address`,
      );
    }
  }
  return [first, ...rest];
}

/**
 * Whether a registered public endpoint's address is still none of the
 * installation's own, read again before another address is tried.
 */
async function stillPublic(
  host: string,
  address: string,
  gate: NonNullable<NetworkPolicy["registeredPublic"]>,
  deadline: AbortSignal,
): Promise<boolean> {
  const timedOut = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), {
      once: true,
    });
  });
  timedOut.catch(() => {});
  const own = await Promise.race([gate.own(), timedOut]).catch(() => null);
  return own !== null && registeredNetwork(host, [address], own) === "public";
}

/**
 * A registered private endpoint's address judged again once a connection
 * to it stands and before the request is written: an address no one held
 * when it was judged (a connection to one waits) may be a component's by
 * the time something answers at it. Throws what `judgedAddresses` throws.
 */
async function privateAtConnection(
  host: string,
  address: string,
  gate: NonNullable<NetworkPolicy["registeredPrivate"]>,
  deadline: AbortSignal,
): Promise<void> {
  const timedOut = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), {
      once: true,
    });
  });
  timedOut.catch(() => {});
  let own: ReadonlySet<string> | null;
  try {
    own = await Promise.race([gate.own(), timedOut]);
  } catch (error) {
    throw new OidcUnavailableError(
      "unreachable",
      `The installation's own addresses could not be told: ${error instanceof Error ? error.name : "error"}`,
      { timedOut: deadline.aborted },
    );
  }
  if (own === null) {
    throw new OidcUnavailableError(
      "unreachable",
      "The installation's own addresses could not be told",
    );
  }
  if (registeredNetwork(host, [address], own) !== "private") {
    throw new OidcUnavailableError(
      "address_not_allowed",
      "A registered private endpoint answers at an address it may not be",
    );
  }
}

export const defaultLookup: Lookup = (host) => dnsLookup(host, { all: true });

export function createProviderRequest(
  deps: {
    lookup?: Lookup;
    fetch?: typeof fetch;
    /** The signal that ends one request; a test passes its own. */
    deadline?: (timeoutMs: number) => AbortSignal;
    /**
     * How an endpoint registered as private is sent to: over a socket this
     * code opened, so that the installation's own addresses are read again
     * once the connection stands and before the request is written, which
     * `fetch` gives no place for. A test passes its own.
     */
    exchange?: typeof upstreamExchange;
  } = {},
): PinnedRequest {
  const lookup = deps.lookup ?? defaultLookup;
  const send = deps.fetch ?? fetch;
  const exchange = deps.exchange ?? upstreamExchange;
  const startDeadline =
    deps.deadline ?? ((timeoutMs) => AbortSignal.timeout(timeoutMs));

  return async (url, init, policy) => {
    if (endpointProblem(url, policy) !== null) {
      throw new OidcUnavailableError(
        "address_not_allowed",
        "Provider endpoint URL is not allowed",
      );
    }
    const original = new URL(url);
    const host = original.hostname.replace(/^\[|\]$/g, "");
    // One deadline for the whole request, name resolution included.
    const deadline = startDeadline(init.timeoutMs ?? TIMEOUT_MS);
    const answers = await judgedAddresses(original, policy, lookup, deadline);
    const [first] = answers;

    // Connect to the address that was judged, so the name is not resolved a
    // second time between the check and the connection. TLS still verifies
    // the certificate for the original name.
    const pinned = isIP(host) === 0;
    const gate = policy.registeredPrivate;
    // Over the socket a certificate is checked for a name, as the egress
    // proxy checks the same endpoint's when a worker calls it.
    if (gate !== undefined && !pinned && original.protocol === "https:") {
      throw new OidcUnavailableError(
        "address_not_allowed",
        "An https endpoint registered as private must be named, not an address",
      );
    }
    let response: Response | undefined;
    let failure: unknown;
    let refused = true;
    let tried = false;
    // A name with several addresses (IPv6 and IPv4, say) may have one this
    // host cannot reach. Each was judged above, so the next one is as safe.
    for (const { address, family } of pinned ? answers : [first]) {
      // A registered public endpoint's own set is read again first: the
      // installation may have taken this address while the last was tried.
      if (
        tried &&
        policy.registeredPublic !== undefined &&
        // Not tried, the attempt before is what is told: it may have
        // reached the server before it failed.
        !(await stillPublic(host, address, policy.registeredPublic, deadline))
      ) {
        break;
      }
      tried = true;
      const target = new URL(url);
      if (pinned) {
        const literal = family === 6 ? `[${address}]` : address;
        target.hostname = literal;
        // The setter keeps the name when it cannot take the address (an IPv6
        // zone id, say, or a malformed answer); sending then would resolve
        // the name again. A kept name is never an IP literal, so one check
        // covers both.
        if (isIP(target.hostname.replace(/^\[|\]$/g, "")) === 0) {
          throw new OidcUnavailableError(
            "address_not_allowed",
            "Provider address cannot be pinned",
          );
        }
      }
      try {
        response =
          gate === undefined
            ? await send(target, {
                method: init.method ?? "GET",
                headers: {
                  ...init.headers,
                  ...(pinned ? { Host: original.host } : {}),
                },
                ...(init.body === undefined ? {} : { body: init.body }),
                redirect: "manual",
                signal: deadline,
                ...(pinned && original.protocol === "https:"
                  ? { tls: { serverName: host } }
                  : {}),
              })
            : await exchange(
                {
                  address,
                  port: Number(
                    original.port ||
                      (original.protocol === "https:" ? 443 : 80),
                  ),
                  tls:
                    original.protocol === "https:"
                      ? { serverName: host }
                      : null,
                  beforeRequest: () =>
                    privateAtConnection(host, address, gate, deadline),
                },
                {
                  method: init.method ?? "GET",
                  target: `${original.pathname}${original.search}`,
                  headers: [
                    ["host", original.host],
                    // The body is read as it is sent: nothing here decodes it.
                    ["accept-encoding", "identity"],
                    ...Object.entries(init.headers ?? {}).filter(
                      ([name]) => name.toLowerCase() !== "host",
                    ),
                  ],
                  body: init.body === undefined ? null : Buffer.from(init.body),
                  signal: deadline,
                },
              );
        break;
      } catch (error) {
        // What the lists say once the connection stands is the answer:
        // another address of the name is not tried in its place.
        if (error instanceof OidcUnavailableError) throw error;
        response = undefined;
        failure = error;
        refused &&= REFUSED_CODES.has((error as { code?: unknown }).code);
        if (deadline.aborted) break;
      }
    }
    if (!response) {
      throw new OidcUnavailableError(
        "unreachable",
        `Provider unreachable: ${failure instanceof Error ? failure.name : "error"}`,
        { timedOut: deadline.aborted, ...(refused && { refused }) },
      );
    }
    // Read once the server has answered, and never retried on another
    // address: the request was delivered, and sending it again could run it
    // twice. A body that fails keeps an error answer's status.
    let bytes: Buffer = Buffer.alloc(0);
    let unread: unknown = null;
    try {
      bytes = await readCapped(response, init.maxBodyBytes ?? MAX_BODY_BYTES);
    } catch (error) {
      unread = error;
    }
    const text = bytes.toString("utf8");
    if (response.status >= 500) {
      throw new OidcUnavailableError(
        "answered",
        `Provider answered ${response.status}`,
        { status: response.status, headers: response.headers, text },
      );
    }
    if (unread !== null && response.status >= 200 && response.status < 300) {
      throw new OidcUnavailableError(
        "unreachable",
        `Provider answer unread: ${unread instanceof Error ? unread.name : "error"}`,
        { timedOut: deadline.aborted },
      );
    }
    return { status: response.status, text, bytes, headers: response.headers };
  };
}

export const providerRequest: ProviderRequest = createProviderRequest();
