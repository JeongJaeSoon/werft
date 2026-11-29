import {
  type EndpointNetwork,
  type OutboundHttp,
  OutboundRefusedError,
} from "@werft-ai/platform";
import { freshLookup } from "./installation-hosts.ts";
import {
  createProviderRequest,
  hostPortOf,
  type Lookup,
  type PinnedRequest,
} from "./oidc/provider-http.ts";
import { refusedHost, registeredNetwork } from "./oidc/registered-network.ts";
import { outboundUnder } from "./outbound-http.ts";

const LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Resolves a new model connection's endpoint and judges every address with
 * `registeredNetwork`. `own` is the installation's hosts as keys; when
 * they cannot be told (null) a private endpoint is not registered, since
 * nothing says it is not one of them.
 */
export function connectionNetworkCheck(
  own: () => Promise<readonly string[] | null>,
  lookup: Lookup = freshLookup,
): (endpoint: string) => Promise<EndpointNetwork> {
  return async (endpoint) => {
    const host = new URL(endpoint).hostname.replace(/^\[|\]$/g, "");
    // Before the name is looked up, as the proxy refuses it.
    if (refusedHost(host, new Set((await own()) ?? []))) {
      return { problem: "address_not_allowed" };
    }
    const deadline = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    let addresses: string[];
    try {
      // A lookup cannot be cancelled; one that answers late is not used.
      const answers = await Promise.race([
        lookup(host),
        new Promise<never>((_, reject) => {
          deadline.addEventListener("abort", () => reject(deadline.reason), {
            once: true,
          });
        }),
      ]);
      addresses = answers.map(({ address }) => address);
    } catch {
      return { problem: "unreachable" };
    }
    if (addresses.length === 0) return { problem: "unreachable" };
    // Asked again after the endpoint's answer: a component that holds an
    // address it answered with and shows in this ask is refused.
    const hosts = await own();
    const known = new Set(hosts ?? []);
    const network = registeredNetwork(host, addresses, known);
    if (network === null) return { problem: "address_not_allowed" };
    if (network === "private" && hosts === null) {
      return { problem: "installation_hosts_unavailable" };
    }
    return { network };
  };
}

/**
 * Requests control-host itself sends a connection registered as private
 * (its model list): plain http allowed, every address private and none the
 * installation's own, as the egress proxy holds the connection's calls.
 */
export function privateConnectionOutbound(
  own: () => Promise<readonly string[] | null>,
  request: PinnedRequest = createProviderRequest({ lookup: freshLookup }),
): OutboundHttp {
  return async (outbound) => {
    const hosts = await own();
    if (hosts === null) {
      throw new OutboundRefusedError(
        "unreachable",
        "The installation's own addresses could not be told",
      );
    }
    return outboundUnder(
      {
        plainHttp: "refuse",
        registeredPrivate: {
          own: async () => {
            const now = await own();
            return now === null ? null : new Set(now);
          },
        },
      },
      request,
    )(outbound);
  };
}

/**
 * Once at start: a connection from before the network column whose
 * host:port is on the operator's private allowlist, and whose name resolves
 * as a registered private endpoint may now, is kept as `private`. The
 * operator allowed it, so no one is asked again. One the rules for a
 * registered endpoint refuse (loopback, one of the installation's own
 * hosts) is left as it is, on the proxy's own lists, and named in the
 * result for the operator to move. Ids only.
 */
export async function carryOperatorPrivateConnections(deps: {
  rows: () => Promise<
    ReadonlyArray<{ id: string; entry: unknown; network?: string | null }>
  >;
  carry: (id: string) => Promise<{ outcome: "carried" | "unchanged" }>;
  privateHosts: readonly string[];
  network: (endpoint: string) => Promise<EndpointNetwork>;
  wait?: () => Promise<void>;
}): Promise<{ carried: string[]; left: string[] }> {
  if (deps.privateHosts.length === 0) return { carried: [], left: [] };
  return carryListed(
    (await deps.rows()).filter(
      (row) => row.network !== "public" && row.network !== "private",
    ),
    (row) => {
      const endpoint = (row.entry as { endpoint?: unknown } | null)?.endpoint;
      return typeof endpoint === "string" ? endpoint : null;
    },
    (row) => row.id,
    (row) => deps.carry(row.id),
    deps,
  );
}

/**
 * The same pass for workspace MCP servers: one with no network yet whose
 * URL's host:port is on the operator's private allowlist, and whose name
 * resolves as a registered private server's may now, is kept as `private`.
 * Ids only, in every workspace.
 */
export async function carryOperatorPrivateMcpServers(deps: {
  rows: () => Promise<
    ReadonlyArray<{ workspaceId: string; serverId: string; url: string }>
  >;
  carry: (
    workspaceId: string,
    serverId: string,
  ) => Promise<{ outcome: "carried" | "unchanged" }>;
  privateHosts: readonly string[];
  network: (url: string) => Promise<EndpointNetwork>;
  wait?: () => Promise<void>;
}): Promise<{ carried: string[]; left: string[] }> {
  if (deps.privateHosts.length === 0) return { carried: [], left: [] };
  return carryListed(
    await deps.rows(),
    (row) => row.url,
    (row) => row.serverId,
    (row) => deps.carry(row.workspaceId, row.serverId),
    deps,
  );
}

const UNKNOWN_HOSTS_RETRY_MS = 5_000;
const UNKNOWN_HOSTS_TRIES = 24;

async function carryListed<T>(
  rows: readonly T[],
  urlOf: (row: T) => string | null,
  idOf: (row: T) => string,
  carry: (row: T) => Promise<{ outcome: "carried" | "unchanged" }>,
  deps: {
    privateHosts: readonly string[];
    network: (url: string) => Promise<EndpointNetwork>;
    /** Between questions while the installation's hosts are not known. */
    wait?: () => Promise<void>;
  },
): Promise<{ carried: string[]; left: string[] }> {
  const wait = deps.wait ?? (() => Bun.sleep(UNKNOWN_HOSTS_RETRY_MS));
  const carried: string[] = [];
  const left: string[] = [];
  for (const row of rows) {
    const raw = urlOf(row);
    const url = raw === null ? null : URL.parse(raw);
    if (url === null || !deps.privateHosts.includes(hostPortOf(url))) continue;
    let judged = await deps.network(url.href);
    // Not known yet is not a verdict: at start a component may come up
    // after the API (the scheduler waits for it), and this pass runs once.
    for (
      let tried = 1;
      "problem" in judged &&
      judged.problem === "installation_hosts_unavailable" &&
      tried < UNKNOWN_HOSTS_TRIES;
      tried += 1
    ) {
      await wait();
      judged = await deps.network(url.href);
    }
    if ("network" in judged && judged.network === "private") {
      if ((await carry(row)).outcome === "carried") carried.push(idOf(row));
    } else {
      left.push(idOf(row));
    }
  }
  return { carried, left };
}
