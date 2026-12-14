import type { InstallationHostsHeldReason } from "@werft-ai/contracts";
import type { ConnectionNetwork, EgressUpstream } from "../catalog/index.ts";
import type { EndpointNetwork } from "../sessions/index.ts";
import { WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

/** What marking a registered private model endpoint takes from the host. */
export type PrivateUpstreamGate = {
  /**
   * The installation's own hosts, for the grant's deny list: read on every
   * grant by the process that answers it. Null when they cannot all be
   * told, and then (or when it names none) no private grant is given.
   */
  deny: () => Promise<readonly string[] | null>;
  /** Whether the operator's private allowlist names the URL's host:port. */
  operatorListed: (url: string) => boolean;
};

/**
 * What judging a registered public upstream at use takes from the host: its
 * name resolved now and every address weighed against the installation's
 * own hosts. `public` when it may be reached; `address_not_allowed` when an
 * answer is one of them (or not public now); `installation_hosts_pending`
 * while they cannot be told, as a public answer may be one of them;
 * `unreachable` when the name does not resolve.
 */
export type PublicUpstreamGate = {
  judge: (url: string) => Promise<"public" | PublicUpstreamRefusal>;
  /**
   * Set while the installation's own addresses have gone untold for longer
   * than a restart takes, with what the API saw as the cause; null within
   * that window or once they are told.
   */
  stuck?: () => { cause: string | null } | null;
};

export type PublicUpstreamRefusal =
  | "address_not_allowed"
  | "installation_hosts_pending"
  | "unreachable";

/**
 * A registered public upstream judged at use, as at registration: `public`
 * only while its name answers public addresses none of the installation's
 * own; while those cannot be told a public answer waits
 * (`installation_hosts_pending`) and an internal-network one is refused, and
 * a name that no longer resolves is `unreachable`. For the grants a session's calls go out under.
 */
export function publicUpstreamJudge(
  network: (endpoint: string) => Promise<EndpointNetwork>,
): PublicUpstreamGate["judge"] {
  return async (url) => {
    const judged = await network(url);
    if ("network" in judged) {
      return judged.network === "public" ? "public" : "address_not_allowed";
    }
    if (judged.problem === "address_not_allowed") return judged.problem;
    if (judged.problem === "unreachable") return judged.problem;
    // An internal-network answer fails the public rules whatever the
    // installation's own addresses turn out to be.
    if (judged.problem === "installation_hosts_unavailable") {
      return "address_not_allowed";
    }
    return "installation_hosts_pending";
  };
}

/** Said for a public upstream not decided this once; asked again. */
export const PUBLIC_UPSTREAM_UNDECIDED: Record<
  Exclude<PublicUpstreamRefusal, "address_not_allowed">,
  string
> = {
  installation_hosts_pending:
    "The installation's own addresses could not be told, and until they can a public endpoint waits too, as it may be one of them; try again",
  unreachable: "The endpoint's name did not resolve; try again",
};

/** What the proxy that asks said it keeps to, by its features header. */
export type ProxyReads = {
  /** `registered-private-upstream`: the `private` mark and its deny list. */
  privateMark: boolean;
  /** `registered-public-deny`: a deny list on a grant under the public rules. */
  publicDeny: boolean;
  /**
   * `registered-upstream-routes`: the marks on every credential route, not
   * on the MCP, model and judgment routes alone. A proxy from before drops a
   * mark anywhere else and holds the upstream to its own lists.
   */
  routes: boolean;
};

/**
 * What a proxy's authorize said it keeps to, as the request carries it:
 * the `private` mark (the provider route's), a deny list on a public grant,
 * and the marks on every route.
 */
export type ProxyAsks = {
  registeredPrivateUpstream?: boolean | undefined;
  registeredPublicDeny?: boolean | undefined;
  registeredUpstreamRoutes?: boolean | undefined;
};

/** What a proxy's authorize said it keeps to, as the gateway reads it. */
export function proxyReads(request: ProxyAsks): ProxyReads {
  return {
    privateMark: request.registeredPrivateUpstream === true,
    publicDeny: request.registeredPublicDeny === true,
    routes: request.registeredUpstreamRoutes === true,
  };
}

/**
 * The `public_https` mark on an upstream judged public, for a proxy that
 * keeps to it on every route; plain http is never marked, and stays on the
 * proxy's own lists.
 */
export function publicMarked(
  upstream: EgressUpstream,
  proxy: ProxyReads,
): EgressUpstream {
  if (!proxy.routes || URL.parse(upstream.url)?.protocol !== "https:") {
    return upstream;
  }
  return { ...upstream, allow: "public_https" };
}

/** An upstream with the network its catalog row was registered under. */
export type NetworkedUpstream = {
  upstream: EgressUpstream;
  network: ConnectionNetwork | undefined;
};

export type PrivateUpstreamRefusal =
  | "egress_proxy_outdated"
  | "private_deny_unavailable";

export const PRIVATE_UPSTREAM_REFUSALS: Record<PrivateUpstreamRefusal, string> =
  {
    egress_proxy_outdated:
      "The egress proxy is older than the API and cannot reach this connection; upgrade the proxy",
    private_deny_unavailable:
      "The installation's own addresses could not be told, so no private endpoint is reached; try again",
  };

/**
 * The upstream as its grant carries it. A connection registered as private
 * gets the `private` mark and the installation's own hosts to deny, for a
 * proxy that said it reads the mark. A proxy that did not keeps to its own
 * lists, which is right only for a host the operator listed there; any
 * other is refused here, since that proxy would drop the mark and its rules
 * with it. Every other connection goes as it is.
 */
export async function registeredUpstream(
  upstream: EgressUpstream,
  network: ConnectionNetwork | undefined,
  proxyReadsMark: boolean,
  gate: PrivateUpstreamGate | undefined,
): Promise<EgressUpstream | PrivateUpstreamRefusal> {
  if (network !== "private" || gate === undefined) return upstream;
  if (!proxyReadsMark) {
    return gate.operatorListed(upstream.url)
      ? upstream
      : "egress_proxy_outdated";
  }
  const deny = await gate.deny();
  if (deny === null || deny.length === 0) return "private_deny_unavailable";
  return { ...upstream, allow: "private", deny: [...deny] };
}

/**
 * A public upstream, judged here, as its grant carries it to a proxy that
 * reads a deny list on it: with the installation's own hosts, which that
 * proxy weighs against the addresses it connects to, since its lookup of
 * the name may answer otherwise than the judgment's did. No list to give,
 * no grant: `installation_hosts_pending`, as when the judgment could not
 * tell. A proxy that does not read it gets the upstream as it is.
 */
export async function publicDenied(
  upstream: EgressUpstream,
  asked: Promise<readonly string[] | null> | undefined,
): Promise<EgressUpstream | "installation_hosts_pending"> {
  if (asked === undefined) return upstream;
  const deny = await asked;
  if (deny === null || deny.length === 0) return "installation_hosts_pending";
  return { ...upstream, deny: [...deny] };
}

/**
 * A public registry, held to the public rules by its own name, off the
 * installation's own hosts, for a proxy that keeps to the mark: marked
 * `public_https` and given the deny list, or `installation_hosts_pending`
 * while the list cannot be told. Plain http and an older proxy go as is.
 */
export async function publicRegistry(
  url: string,
  proxy: ProxyReads,
  gate: PrivateUpstreamGate | undefined,
): Promise<EgressUpstream | "installation_hosts_pending"> {
  const upstream = publicMarked({ url, headers: [] }, proxy);
  if (upstream.allow !== "public_https") return upstream;
  return publicDenied(upstream, publicDenyAsked(proxy.publicDeny, gate));
}

/**
 * The installation's own hosts for `publicDenied`, asked now: beside the
 * judgment, which asks them too, not after it, where the two in a row could
 * outlast the authorizer's deadline. Undefined for a proxy that does not
 * read them.
 */
export function publicDenyAsked(
  proxyReadsDeny: boolean,
  gate: PrivateUpstreamGate | undefined,
): Promise<readonly string[] | null> | undefined {
  if (!proxyReadsDeny || gate === undefined) return undefined;
  const asked = gate.deny();
  // Awaited only once the judgment passes; a throw before then is no
  // unhandled one.
  asked.catch(() => {});
  return asked;
}

type UpstreamSession = { sessionId: string; attemptId: string };

/** What marking an upstream reads of the gateway's deps, at each call. */
export type UpstreamMarkingDeps = {
  privateUpstream?: PrivateUpstreamGate;
  publicUpstream?: PublicUpstreamGate;
  onInstallationHostsHeld?: (held: {
    sessionId: string;
    attemptId: string;
    cause: string | null;
    reason: InstallationHostsHeldReason;
  }) => Promise<unknown>;
};

export function createUpstreamMarking(deps: UpstreamMarkingDeps) {
  // A connection registered as private goes out marked, with the
  // installation's own hosts to deny, or is not granted at all. One judged
  // public here goes out with them too, to a proxy that reads them.
  async function marked(
    upstream: EgressUpstream,
    network: ConnectionNetwork | undefined,
    proxy: ProxyReads,
    session?: UpstreamSession,
  ): Promise<EgressUpstream> {
    const asked = judging(upstream.url, network)
      ? publicDenyAsked(proxy.publicDeny, deps.privateUpstream)
      : undefined;
    const judged = await judgedPublic(upstream.url, network, session);
    const out = await registeredUpstream(
      upstream,
      network,
      proxy.privateMark,
      deps.privateUpstream,
    );
    if (judged && typeof out === "object") {
      const fenced = await publicDenied(out, asked);
      if (typeof fenced === "object") return publicMarked(fenced, proxy);
      heldPublic(fenced, session);
    }
    if (typeof out !== "string") return out;
    if (out === "private_deny_unavailable") {
      toldHeld(session, "installation_hosts_unavailable");
    }
    const outdated = out === "egress_proxy_outdated";
    throw new WorkerGatewayError(
      outdated ? 403 : 503,
      outdated ? "FORBIDDEN" : "BACKEND_UNAVAILABLE",
      PRIVATE_UPSTREAM_REFUSALS[out],
      !outdated,
      undefined,
      out,
    );
  }
  // A row from before the network column, or from the settings file, is
  // public unless the operator's private list alone names its host: that
  // one keeps to the private rules it always had.
  function judging(
    url: string,
    network: ConnectionNetwork | undefined,
  ): boolean {
    if (deps.publicUpstream === undefined || network === "private") {
      return false;
    }
    return (
      network !== undefined ||
      (deps.privateUpstream !== undefined &&
        !deps.privateUpstream.operatorListed(url))
    );
  }
  // True when it was judged public.
  async function judgedPublic(
    url: string,
    network: ConnectionNetwork | undefined,
    session: UpstreamSession | undefined,
  ): Promise<boolean> {
    const gate = deps.publicUpstream;
    if (gate === undefined || !judging(url, network)) return false;
    const judged = await gate.judge(url);
    if (judged === "public") return true;
    if (judged === "address_not_allowed") {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The connection's endpoint resolves to an address it may not reach, such as one of the installation's own",
        false,
        undefined,
        judged,
      );
    }
    heldPublic(judged, session);
  }
  function heldPublic(
    judged: keyof typeof PUBLIC_UPSTREAM_UNDECIDED,
    session: UpstreamSession | undefined,
  ): never {
    if (judged === "installation_hosts_pending") toldHeld(session, judged);
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      PUBLIC_UPSTREAM_UNDECIDED[judged],
      true,
      undefined,
      judged,
    );
  }
  function toldHeld(
    session: UpstreamSession | undefined,
    reason: InstallationHostsHeldReason,
  ): void {
    if (session === undefined) return;
    const stuck = deps.publicUpstream?.stuck?.();
    if (stuck == null) return;
    void Promise.resolve()
      .then(() =>
        deps.onInstallationHostsHeld?.({
          ...session,
          cause: stuck.cause,
          reason,
        }),
      )
      .catch(() => {});
  }
  return { marked, heldPublic };
}
