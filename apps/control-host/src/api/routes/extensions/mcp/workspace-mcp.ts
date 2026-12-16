import { isIP } from "node:net";
import type { OutboundHttp } from "@werft-ai/platform";
import {
  entryHostPort,
  parseEgressAllowlist,
} from "../../../egress/egress-allowlist.ts";
import {
  createProviderRequest,
  type NetworkPolicy,
  type PinnedRequest,
} from "../../../oidc/provider-http.ts";
import { outboundUnder } from "../../../outbound-http.ts";

const entriesOf = (raw: string | undefined): string[] =>
  parseEgressAllowlist(raw).map(entryHostPort);

/**
 * The hosts on the private credential list, read for one thing alone: the
 * start pass that keeps a connection, repository or MCP server from before
 * its network was written down as `private` when its host is named here. No
 * call, grant or allowed address is judged by it. A host on the public list
 * too is left out, as the egress proxy held such a host to the public rules.
 */
export function carriedPrivateHostsFromEnv(
  env: Record<string, string | undefined>,
): string[] {
  const open = entriesOf(env.EGRESS_CREDENTIAL_ALLOWLIST);
  return entriesOf(env.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST).filter(
    (entry) => !open.includes(entry),
  );
}

/**
 * What the API says at start of the two credential lists still set. The
 * public one is to go with the private one, not before: it keeps a host on
 * both from being carried as private.
 */
export function credentialListNotes(
  env: Record<string, string | undefined>,
): string[] {
  const notes: string[] = [];
  if ((env.EGRESS_CREDENTIAL_ALLOWLIST ?? "").trim() !== "")
    notes.push(
      "EGRESS_CREDENTIAL_ALLOWLIST opens nothing and is read only to leave its hosts out of what EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST keeps as private; remove it with that list",
    );
  if ((env.EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST ?? "").trim() !== "")
    notes.push(
      "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST opens nothing and is read only to keep the connections, repositories and MCP servers it names as private; remove it once they are kept",
    );
  return notes;
}

/**
 * Why a model connection not registered as private may not be called; null
 * when it may. Https only; where it may go is judged by its addresses on
 * every request, not by a list.
 */
export function connectionEndpointProblem(value: string): string | null {
  return new URL(value).protocol === "https:" ? null : "url_insecure";
}

/**
 * Requests control-host itself sends a model connection registered as
 * public, or from before its network was written down (its model list):
 * https, public addresses, and none of the installation's `own` hosts,
 * judged on every request; while those cannot be told nothing is sent
 * (`installation_hosts_pending`), as a public answer may be one of them.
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
 * What a workspace server from before the network column and an
 * authorization server are held to: https and public addresses.
 */
export function workspaceMcpPolicy(): NetworkPolicy {
  return { plainHttp: "refuse", privateHosts: [] };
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
 * Requests control-host sends a workspace server and its authorization
 * server under `workspaceMcpPolicy`; no redirect followed, 10 seconds, 1 MB.
 */
export function workspaceMcpOutbound(
  request: PinnedRequest = createProviderRequest(),
): OutboundHttp {
  return outboundUnder(workspaceMcpPolicy(), request);
}

/** The console page an authorization server sends the admin back to. */
export function workspaceMcpRedirectUri(
  consoleOrigin: string | null,
  serverId: string,
): string | null {
  if (consoleOrigin === null) return null;
  return `${consoleOrigin}/settings/workspace/mcp-servers/${serverId}/callback`;
}
