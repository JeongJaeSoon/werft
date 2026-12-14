import { isIP } from "node:net";
import type { OutboundHttp } from "@werft-ai/platform";
import {
  entryHostPort,
  parseEgressAllowlist,
} from "../../../egress/egress-allowlist.ts";
import {
  createProviderRequest,
  hostPortOf,
  type NetworkPolicy,
  type PinnedRequest,
} from "../../../oidc/provider-http.ts";
import { outboundUnder } from "../../../outbound-http.ts";

const entriesOf = (raw: string | undefined): string[] =>
  parseEgressAllowlist(raw).map(entryHostPort);

/**
 * The egress proxy's credential allowlists as the api is given them; null
 * when neither is set. Neither decides whether a model connection's endpoint
 * is called: its registered network does. Only `private` opens plain http
 * and private addresses, to a workspace server and to a connection from
 * before its network was written down.
 */
export type WorkspaceMcpHosts = {
  credential: readonly string[];
  private: readonly string[];
};

export function workspaceMcpHostsFromEnv(
  env: Record<string, string | undefined>,
): WorkspaceMcpHosts | null {
  const open = entriesOf(env.EGRESS_CREDENTIAL_ALLOWLIST);
  // The proxy holds a host on both lists to the public one; so does the api.
  const inside = entriesOf(env.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST).filter(
    (entry) => !open.includes(entry),
  );
  if (open.length === 0 && inside.length === 0) return null;
  return { credential: [...open, ...inside], private: inside };
}

/**
 * Why a model connection not registered as private may not be called; null
 * when it may. Plain http only on the operator's private list; where else it
 * may go is judged by its addresses on every request, not by a list.
 */
export function connectionEndpointProblem(
  hosts: WorkspaceMcpHosts | null,
  value: string,
): string | null {
  const url = new URL(value);
  if (url.protocol === "https:") return null;
  return url.protocol === "http:" &&
    (hosts?.private.includes(hostPortOf(url)) ?? false)
    ? null
    : "url_insecure";
}

/**
 * A model connection's model list: the private allowlist's hosts may be plain
 * http and private, under the address rules every request keeps. With
 * `own`, such a host may be none of the installation's own, as for a
 * workspace server below, and any other host is held as a connection
 * registered as public is: a connection from before its network was written
 * down is asked under this policy, with its stored key.
 */
export function connectionModelsOutbound(
  hosts: WorkspaceMcpHosts | null,
  request: PinnedRequest = createProviderRequest(),
  own?: () => Promise<ReadonlySet<string> | null>,
): OutboundHttp {
  const listed = outboundUnder(
    {
      plainHttp: "refuse",
      privateHosts: hosts?.private ?? [],
      ...(own === undefined ? {} : { privateHostsOwn: own }),
    },
    request,
  );
  if (own === undefined) return listed;
  const outside = publicConnectionOutbound(own, request);
  return (outbound) => {
    const url = URL.parse(outbound.url);
    return url !== null && hosts?.private.includes(hostPortOf(url))
      ? listed(outbound)
      : outside(outbound);
  };
}

/**
 * Requests control-host itself sends a model connection registered as
 * public (its model list): https, public addresses, and none of the
 * installation's `own` hosts, judged on every request; while those cannot be
 * told nothing is sent (`installation_hosts_pending`), as a public answer may
 * be one of them.
 */
export function publicConnectionOutbound(
  own: () => Promise<ReadonlySet<string> | null>,
  request: PinnedRequest = createProviderRequest(),
): OutboundHttp {
  return outboundUnder(
    { plainHttp: "refuse", privateHosts: [], registeredPublic: { own } },
    request,
  );
}

/**
 * What a workspace server and its authorization server are held to: https
 * and public addresses, but the private allowlist's hosts, which may be plain
 * http and must resolve privately, as the egress proxy holds them. With
 * `own`, such a host may be none of the installation's own, by name or by
 * what it resolves to: a private server's authorization server on another
 * origin is sent to under this policy.
 */
export function workspaceMcpPolicy(
  hosts: WorkspaceMcpHosts | null,
  own?: () => Promise<ReadonlySet<string> | null>,
): NetworkPolicy {
  return {
    plainHttp: "refuse",
    privateHosts: hosts?.private ?? [],
    privateHostsStayPrivate: true,
    ...(own === undefined ? {} : { privateHostsOwn: own }),
  };
}

/**
 * Why a workspace admin may not register this server URL, before anything
 * is resolved: http or https, and an https host named, not an address,
 * since the egress proxy checks a certificate for a name only. Plain http
 * is told after the name is resolved: only a private server may have it.
 * Null when the URL may go on.
 */
export function workspaceMcpServerUrlProblem(
  value: string,
): "url_insecure" | "url_invalid" | null {
  const url = new URL(value);
  if (url.protocol === "http:") return null;
  if (url.protocol !== "https:") return "url_insecure";
  return isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0
    ? null
    : "url_invalid";
}

/**
 * Where the credential allowlists put a server URL's host:port: `private`
 * only on the private one, `public` on `EGRESS_CREDENTIAL_ALLOWLIST`, null on
 * neither.
 */
export function workspaceMcpListed(
  hosts: WorkspaceMcpHosts | null,
  url: string,
): "public" | "private" | null {
  const hostPort = hostPortOf(new URL(url));
  if (hosts?.private.includes(hostPort)) return "private";
  return hosts?.credential.includes(hostPort) ? "public" : null;
}

/**
 * Requests control-host sends a workspace server and its authorization
 * server under `workspaceMcpPolicy`; no redirect followed, 10 seconds, 1 MB.
 */
export function workspaceMcpOutbound(
  hosts: WorkspaceMcpHosts | null,
  request: PinnedRequest = createProviderRequest(),
  own?: () => Promise<ReadonlySet<string> | null>,
): OutboundHttp {
  return outboundUnder(workspaceMcpPolicy(hosts, own), request);
}

/** The console page an authorization server sends the admin back to. */
export function workspaceMcpRedirectUri(
  consoleOrigin: string | null,
  serverId: string,
): string | null {
  if (consoleOrigin === null) return null;
  return `${consoleOrigin}/settings/workspace/mcp-servers/${serverId}/callback`;
}
