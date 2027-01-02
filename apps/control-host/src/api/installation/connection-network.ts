import {
  type EndpointNetwork,
  type InstallationHostsCause,
  type OutboundHttp,
  OutboundRefusedError,
} from "@werft-ai/platform";
import {
  createProviderRequest,
  hostPortOf,
  type Lookup,
  type PinnedRequest,
} from "../oidc/provider-http.ts";
import { refusedHost, registeredNetwork } from "../oidc/registered-network.ts";
import { outboundUnder } from "../outbound-http.ts";
import {
  freshLookup,
  type InstallationHostsExcept,
  type InstallationHostsWatch,
} from "./installation-hosts.ts";

const LOOKUP_TIMEOUT_MS = 10_000;

type NetworkJudge = (
  endpoint: string,
  against?: (hosts: readonly string[]) => void,
) => Promise<EndpointNetwork>;

/**
 * Resolves a new model connection's endpoint and judges every address with
 * `registeredNetwork`. `own` is the installation's hosts as keys; when
 * they cannot be told (null) a private endpoint is not registered, since
 * nothing says it is not one of them. What `own` still knows the
 * installation holds then (its `known`: the wired names, what they
 * answered, a front VIP on the operator's deny list) is refused however
 * public it is: not knowing the whole list is no reason to open what is on
 * it. Nor is any other endpoint judged while they cannot be told: a public
 * answer may be one of them too (a component's interface on a public
 * network that nothing has said yet), so it waits as a private one does,
 * under `installation_hosts_pending` rather than
 * `installation_hosts_unavailable`, for the operator to tell the two
 * apart. What `own` could not ask for this call it tells `failed`, and
 * `causeOf` words that as the refusal's cause where it can; a failure of
 * another call is none of this one's. `against` is told the list an endpoint
 * that passed was weighed against.
 */
export function connectionNetworkCheck(
  own: (watch?: InstallationHostsWatch) => Promise<readonly string[] | null>,
  lookup: Lookup = freshLookup,
  causeOf: (error: unknown) => InstallationHostsCause | null = () => null,
): NetworkJudge {
  return async (endpoint, against) => {
    const host = new URL(endpoint).hostname.replace(/^\[|\]$/g, "");
    // What either ask of the hosts could not ask, for this endpoint alone.
    const thrown: unknown[] = [];
    // What either ask still knows the installation holds when it gives no
    // list: held off as the list would hold it.
    const known = new Set<string>();
    const watch: InstallationHostsWatch = {
      failed: (error) => thrown.push(error),
      known: (keys) => {
        for (const key of keys) known.add(key);
      },
    };
    // Before the name is looked up, as the proxy refuses it. A list this
    // ask gives is known to the next, which may give none.
    const first = await own(watch);
    for (const key of first ?? []) known.add(key);
    if (refusedHost(host, first === null ? known : new Set(first))) {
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
    const hosts = await own(watch);
    const network = registeredNetwork(
      host,
      addresses,
      hosts === null ? known : new Set(hosts),
    );
    if (network === null) return { problem: "address_not_allowed" };
    if (hosts === null) {
      const problem =
        network === "private"
          ? "installation_hosts_unavailable"
          : "installation_hosts_pending";
      for (const error of thrown) {
        const cause = causeOf(error);
        if (cause !== null) return { problem, cause };
      }
      return { problem };
    }
    against?.(hosts);
    return { network };
  };
}

/**
 * `judge`, with each endpoint held for hosts that cannot be told logged
 * under its own word: a public one held too says a component (most often the
 * egress proxy) has not said its addresses, not that the endpoint is private.
 */
export const sayingHeld =
  (judge: NetworkJudge, logger: Pick<CarryLogger, "warn">): NetworkJudge =>
  async (endpoint, against) => {
    const judged = await judge(endpoint, against);
    if (
      "problem" in judged &&
      (judged.problem === "installation_hosts_unavailable" ||
        judged.problem === "installation_hosts_pending")
    ) {
      logger.warn(
        judged.problem === "installation_hosts_pending"
          ? "A public endpoint was held: the installation's own addresses cannot be told, as an egress proxy or component has not said them, and a public address may be one of them"
          : "An internal-network endpoint was held: the installation's own addresses cannot be told",
        { reason_code: judged.problem, cause: judged.cause ?? "none" },
      );
    }
    return judged;
  };

/**
 * What a judgment on a beat holds: the host's network, `refused` when its
 * addresses may never be reached (one of the installation's own, public and
 * private mixed), and null before a judgment and while the last one could
 * not tell (the installation's hosts untold, a name that did not resolve).
 */
export type JudgedNetwork = "public" | "private" | "refused" | null;

/**
 * A wired host's network judged on a beat rather than on every grant (the
 * object store's, asked for on every checkpoint request): what the last
 * judgment said. Its grants are held by the proxy to that network's rules
 * as it connects, so a judgment gone stale refuses rather than opens.
 */
export function judgedOnBeat(
  endpoint: string,
  judge: (endpoint: string) => Promise<EndpointNetwork>,
): { network: () => JudgedNetwork; judge: () => Promise<void> } {
  let network: JudgedNetwork = null;
  return {
    network: () => network,
    judge: async () => {
      const judged = await judge(endpoint).catch(() => null);
      if (judged === null) network = null;
      else if ("network" in judged) network = judged.network;
      else
        network = judged.problem === "address_not_allowed" ? "refused" : null;
    },
  };
}

/** How often the object store's host is judged again once it is judged. */
const JUDGED_BEAT_MS = 30_000;
/**
 * And while it is not: its grants answer "ask again" until it is, so the
 * wait after the installation's hosts can be told again is this long.
 */
export const UNJUDGED_BEAT_MS = 5_000;

/**
 * The object store's own grant: its host judged on a beat, and left off the
 * installation's hosts it denies (`ask` with `except` its host).
 */
export function objectStoreOnBeat(
  except: string,
  endpoint: string | undefined,
  ask: (
    watch?: InstallationHostsWatch,
    options?: InstallationHostsExcept,
  ) => Promise<readonly string[] | null>,
  clock: { now: () => number; every: (ms: number, run: () => void) => void } = {
    now: () => performance.now(),
    every: (ms, run) => void setInterval(run, ms).unref(),
  },
  lookup: Lookup = freshLookup,
): {
  hostPort: string;
  network: () => JudgedNetwork;
  /** Judges now rather than on the beat; joins a judgment under way. */
  judge: () => Promise<void>;
  deny: () => Promise<readonly string[] | null>;
} {
  const deny = (watch?: InstallationHostsWatch) => ask(watch, { except });
  const judged = endpoint ?? `https://${except}`;
  const at = judgedOnBeat(judged, connectionNetworkCheck(deny, lookup));
  let last = clock.now();
  // One at a time: a slow lookup's answer must not land after a later one's.
  let judging: Promise<void> | null = null;
  const judge = (): Promise<void> => {
    if (judging !== null) return judging;
    last = clock.now();
    judging = at.judge().finally(() => {
      judging = null;
    });
    return judging;
  };
  void judge();
  clock.every(UNJUDGED_BEAT_MS, () => {
    const due = at.network() === null ? UNJUDGED_BEAT_MS : JUDGED_BEAT_MS;
    if (clock.now() - last >= due) void judge();
  });
  return {
    hostPort: hostPortOf(new URL(judged)),
    network: at.network,
    judge,
    deny: () => deny(),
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
 * Whether a URL registered as private may be asked at all: http or https.
 * Its addresses are judged by privateConnectionOutbound on every request.
 */
export function privateConnectionAllowsUrl(url: string): boolean {
  const { protocol } = new URL(url);
  return protocol === "https:" || protocol === "http:";
}

/**
 * Once at start: a connection from before the network column whose
 * host:port is on the operator's private allowlist, and whose name resolves
 * as a registered private endpoint may now, is kept as `private`. The
 * operator allowed it, so no one is asked again. One the rules for a
 * registered endpoint refuse (loopback, one of the installation's own
 * hosts) is left as it is, judged as a public one, and named in the
 * result for the operator to move. Ids only.
 */
export async function carryOperatorPrivateConnections(deps: {
  rows: () => Promise<
    ReadonlyArray<{ id: string; entry: unknown; network?: string | null }>
  >;
  carry: (id: string) => Promise<{ outcome: "carried" | "unchanged" }>;
  privateHosts: readonly string[];
  network: (endpoint: string) => Promise<EndpointNetwork>;
  wait?: (ms: number) => Promise<void>;
  stop?: AbortSignal;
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
  wait?: (ms: number) => Promise<void>;
  stop?: AbortSignal;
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

/**
 * The same pass for repositories: one with no network yet whose git host's
 * host:port is on the operator's private allowlist, and whose name resolves
 * as a registered private endpoint's may now, is kept as `private`. A
 * repository the API's import adds is judged then; this is for rows from
 * before that, and from the operator's CLI. Ids only.
 */
export async function carryOperatorPrivateRepositories(deps: {
  rows: () => Promise<ReadonlyArray<{ id: string; url: string }>>;
  carry: (id: string) => Promise<{ outcome: "carried" | "unchanged" }>;
  privateHosts: readonly string[];
  network: (url: string) => Promise<EndpointNetwork>;
  wait?: (ms: number) => Promise<void>;
  stop?: AbortSignal;
}): Promise<{ carried: string[]; left: string[] }> {
  if (deps.privateHosts.length === 0) return { carried: [], left: [] };
  return carryListed(
    await deps.rows(),
    (row) => row.url,
    (row) => row.id,
    (row) => deps.carry(row.id),
    deps,
  );
}

type CarryLogger = {
  info(message: string, fields: Record<string, unknown>): void;
  warn(message: string, fields: Record<string, unknown>): void;
};

/**
 * Starts each pass above, not awaited: until a row is carried the proxy's
 * own lists hold it as they did. What a pass carried and left goes to the
 * log by ids, and once connections or repositories are carried the settings
 * are read again.
 */
export function carryOperatorPrivateOnStart(deps: {
  logger: CarryLogger;
  privateHosts: readonly string[];
  network: (url: string) => Promise<EndpointNetwork>;
  stop: AbortSignal;
  reread: () => Promise<unknown>;
  connections: Pick<
    Parameters<typeof carryOperatorPrivateConnections>[0],
    "rows" | "carry"
  >;
  mcpServers: Pick<
    Parameters<typeof carryOperatorPrivateMcpServers>[0],
    "rows" | "carry"
  >;
  repositories: {
    unjudged: Parameters<typeof carryOperatorPrivateRepositories>[0]["rows"];
    carryOperatorPrivate: Parameters<
      typeof carryOperatorPrivateRepositories
    >[0]["carry"];
  };
}): void {
  const { logger, privateHosts, network, stop } = deps;
  const logged = (
    pass: Promise<{ carried: string[]; left: string[] }>,
    what: string,
    ids: string,
    move: string,
    afterCarried?: () => Promise<unknown>,
  ) =>
    void pass
      .then(async ({ carried, left }) => {
        if (carried.length > 0) {
          logger.info(`${what} on the private allowlist kept as private`, {
            [ids]: carried,
          });
          await afterCarried?.();
        }
        if (left.length > 0) {
          logger.warn(
            `${what} on the private allowlist may not be registered as private and are judged as public ones; ${move}`,
            { [ids]: left },
          );
        }
      })
      .catch((error: unknown) => {
        logger.warn(`${what} on the private allowlist were not carried`, {
          error_name: error instanceof Error ? error.name : typeof error,
        });
      });
  logged(
    carryOperatorPrivateConnections({
      ...deps.connections,
      privateHosts,
      network,
      stop,
    }),
    "Connections",
    "connection_ids",
    "give each an address that is not loopback or the installation's own",
    async () => {
      // Shutting down, the pools may be closing: the next start reads them.
      if (!stop.aborted) await deps.reread();
    },
  );
  logged(
    carryOperatorPrivateRepositories({
      rows: () => deps.repositories.unjudged(),
      carry: (id) => deps.repositories.carryOperatorPrivate(id),
      privateHosts,
      network,
      stop,
    }),
    "Repositories",
    "repository_ids",
    "give each git host an address that is not loopback or the installation's own",
    async () => {
      if (!stop.aborted) await deps.reread();
    },
  );
  logged(
    carryOperatorPrivateMcpServers({
      ...deps.mcpServers,
      privateHosts,
      network,
      stop,
    }),
    "MCP servers",
    "server_ids",
    "register each again at an address that is not loopback or the installation's own",
  );
}

const UNKNOWN_HOSTS_RETRY_MS = 5_000;
const UNKNOWN_HOSTS_MAX_MS = 30_000;

/** Waits `ms`, or less when `stop` fires first. */
function untilStopped(
  ms: number,
  stop: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    if (stop?.aborted === true) return resolve();
    const timer = setTimeout(done, ms);
    stop?.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      stop?.removeEventListener("abort", done);
      resolve();
    }
  });
}

async function carryListed<T>(
  rows: readonly T[],
  urlOf: (row: T) => string | null,
  idOf: (row: T) => string,
  carry: (row: T) => Promise<{ outcome: "carried" | "unchanged" }>,
  deps: {
    privateHosts: readonly string[];
    network: (url: string) => Promise<EndpointNetwork>;
    /** Between questions while the installation's hosts are not known. */
    wait?: (ms: number) => Promise<void>;
    /** Shutdown: no question asked again and nothing carried after it. */
    stop?: AbortSignal;
  },
): Promise<{ carried: string[]; left: string[] }> {
  const wait = deps.wait ?? ((ms) => untilStopped(ms, deps.stop));
  // A function, not a read: the signal fires while this pass awaits.
  const stopped = () => deps.stop?.aborted === true;
  const carried: string[] = [];
  const left: string[] = [];
  for (const row of rows) {
    // Stopped is not a verdict either: what is not carried yet stays
    // without a network, judged as a public one, and the next start asks
    // again.
    if (stopped()) break;
    const raw = urlOf(row);
    const url = raw === null ? null : URL.parse(raw);
    if (url === null || !deps.privateHosts.includes(hostPortOf(url))) continue;
    let judged = await deps.network(url.href);
    // Not known yet is not a verdict: at start a component may come up
    // after the API (the scheduler waits for it), and this pass runs once,
    // so it asks until they are known or the API stops.
    for (
      let tried = 1;
      "problem" in judged &&
      judged.problem === "installation_hosts_unavailable";
      tried += 1
    ) {
      await wait(
        Math.min(UNKNOWN_HOSTS_RETRY_MS * tried, UNKNOWN_HOSTS_MAX_MS),
      );
      if (stopped()) break;
      judged = await deps.network(url.href);
    }
    if (stopped()) break;
    if ("network" in judged && judged.network === "private") {
      if ((await carry(row)).outcome === "carried") carried.push(idOf(row));
    } else {
      left.push(idOf(row));
    }
  }
  return { carried, left };
}
