import type { EgressUpstream } from "../catalog/index.ts";
import type { WebSearchState } from "./ports/worker-unit-of-work.ts";

/** What the egress proxy is told to do with one authorized request. */
export type EgressGrant = {
  session_id: string;
  attempt_id: string;
  upstream: EgressUpstream;
  /**
   * A public registry's grant: the proxy holds back releases younger than
   * this many days. A proxy from before ignores it.
   */
  min_release_age_days?: number;
  /**
   * The one request the grant covers, which the proxy holds the body to: a
   * title call's path, model and output cap. A proxy from before ignores it.
   */
  request_limits?: { path: string; model: string; max_tokens: number };
  /**
   * A model call's hold on the web search tool, absent while it is on with
   * no domain list: `off`, the proxy refuses a call that carries the tool;
   * a list, it sets the tool's. A proxy from before ignores it, and the
   * engine, told at the claim, leaves the tool out all the same.
   */
  web_search?: WebSearchGrant;
};

export type WebSearchGrant =
  | { off: true }
  | { allowed_domains: string[] }
  | { blocked_domains: string[] };

export function webSearchGrantOf(
  state: WebSearchState | undefined,
): WebSearchGrant | undefined {
  if (state === undefined) return undefined;
  if (!state.on) return { off: true };
  if (state.domains === null) return undefined;
  const domains = [...state.domains.domains];
  return state.domains.kind === "allow"
    ? { allowed_domains: domains }
    : { blocked_domains: domains };
}

/** The access log's key for a credential route's grant: no more than this. */
export type EgressAccess = {
  attemptId: string;
  route: "repository" | "packages";
  /** The repository's catalog id, or the registry's name. */
  routeRef: string;
  host: string;
  port: number;
  network: "public" | "private";
};

/**
 * The access log's first row for a repository's or a public registry's
 * grant, awaited before the grant is answered: a throw answers none. One
 * there already is read, not written again. Only the address reaches it,
 * never a path, query, header or body.
 */
export type EgressAccessWriter = (access: EgressAccess) => Promise<unknown>;

/** The upstream's host and port, as the egress allowlists write them. */
function upstreamAddressOf(upstream: EgressUpstream) {
  const url = new URL(upstream.url);
  return {
    host: url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, ""),
    port: Number(url.port) || (url.protocol === "https:" ? 443 : 80),
  };
}

/** Absent a writer, no row is written and every grant is answered as is. */
export function egressAccessRecorder(record: EgressAccessWriter | undefined) {
  // Last, once nothing refuses: a row that cannot be written throws, and
  // the grant, which carries the credential, is never answered.
  return async function accessed(
    route: EgressAccess["route"],
    routeRef: string,
    network: EgressAccess["network"],
    granted: EgressGrant,
  ): Promise<EgressGrant> {
    await record?.({
      attemptId: granted.attempt_id,
      route,
      routeRef,
      ...upstreamAddressOf(granted.upstream),
      network,
    });
    return granted;
  };
}
