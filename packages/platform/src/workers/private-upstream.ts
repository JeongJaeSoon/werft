import type { ConnectionNetwork, EgressUpstream } from "../catalog/index.ts";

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

/** Said for a public upstream not decided this once; asked again. */
export const PUBLIC_UPSTREAM_UNDECIDED: Record<
  Exclude<PublicUpstreamRefusal, "address_not_allowed">,
  string
> = {
  installation_hosts_pending:
    "The installation's own addresses could not be told, and until they can a public endpoint waits too, as it may be one of them; try again",
  unreachable: "The endpoint's name did not resolve; try again",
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
