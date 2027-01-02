import type { RuntimeConfig, WorkerCapabilities } from "@werft-ai/contracts";
import { signBuiltinMcpGrant } from "../action/index.ts";
import type { EgressUpstream } from "../catalog/index.ts";
import type {
  WebSearchState,
  WorkerBinding,
} from "./ports/worker-unit-of-work.ts";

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
  /**
   * The proxy tells of the web addresses in the answer, by digest, before it
   * hands the answer on. A proxy from before ignores it: then none is kept,
   * and the assistant reads no page the answer names.
   */
  notes_addresses?: true;
  /**
   * The access record this grant was written to, for the proxy to count the
   * grant's exchanges under. A proxy from before ignores it and counts none.
   */
  counted?: { route: EgressAccess["route"]; route_ref: string };
};

/** The public registries switch of a session's agent, as it stands. */
export type PackagesSwitch = {
  enabled: boolean;
  /** Null for a session with no agent. */
  agentId: string | null;
  agentStatus: string | null;
};

/**
 * Why a session has the public registries off, which the proxy words for
 * the worker: an owner can turn the switch on only for an active agent.
 */
export function packagesOffCause(packages: PackagesSwitch): string {
  if (packages.agentId === null) return "no_agent";
  if (packages.agentStatus === "archived") return "agent_deleted";
  if (packages.agentStatus === "paused") return "agent_paused";
  return "switched_off";
}

/**
 * The judgment route's grant: no session or attempt, so a proxy from before
 * judgment grants, which requires both, refuses it rather than charging a
 * session.
 */
export type JudgmentEgressGrant = {
  judgment_id: string;
  upstream: EgressUpstream;
};

/**
 * A metered call's grant: no session or attempt either, so a proxy from
 * before it refuses it. Its one request's limits, the request's bytes among
 * them, are what the call's reservation was priced at.
 */
export type MeteredCallEgressGrant = {
  call_id: string;
  upstream: EgressUpstream;
  request_limits: {
    path: string;
    model: string;
    max_tokens: number;
    max_request_bytes: number;
  };
};

/**
 * Where a session's own `git push` goes: the API, which judges the session
 * and sends the commits on itself. No credential of the repository's goes to
 * the proxy for it.
 */
export function pushUpstream(
  grantKey: Uint8Array,
  attempt: { sessionId: string; attemptId: string },
  repositoryId: string,
  now: Date,
): EgressUpstream {
  const bearer = signBuiltinMcpGrant(grantKey, attempt, now.getTime());
  return {
    url: `/git-push/${repositoryId}`,
    headers: [["authorization", `Bearer ${bearer}`]],
  };
}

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

/** A model call's grant with its web search hold, when it has one. */
export function withWebSearch<T extends object>(
  body: T,
  state: WebSearchState | undefined,
): T & { web_search?: WebSearchGrant } {
  const webSearch = webSearchGrantOf(state);
  return webSearch === undefined ? body : { ...body, web_search: webSearch };
}

/**
 * The claim's fields for the engine's own tools. An older worker refuses each
 * field: without `web_fetch_preflight` it runs with the check on, without
 * `builtin_tool_values` it goes without the tools it would have to ask about
 * too, and without `permission_rules` it leaves the denied tools in, of which
 * the proxy refuses a web one all the same.
 */
export function engineToolsConfigOf(
  binding: Pick<
    WorkerBinding,
    "skipWebFetchPreflight" | "webFetchOff" | "webSearchOff" | "builtinTools"
  >,
  capabilities: WorkerCapabilities | undefined,
): Pick<
  RuntimeConfig,
  "skip_web_fetch_preflight" | "disallowed_tools" | "builtin_tools"
> {
  const { builtinTools } = binding;
  const keeps = capabilities?.builtin_tool_values === true;
  const denied = [
    ...new Set([
      ...(binding.webFetchOff === true ? ["WebFetch"] : []),
      ...(binding.webSearchOff === true ? ["WebSearch"] : []),
      ...(builtinTools === undefined || keeps
        ? []
        : [...builtinTools.ask, ...builtinTools.block]),
    ]),
  ];
  return {
    ...(builtinTools !== undefined && keeps
      ? { builtin_tools: builtinTools }
      : {}),
    ...(binding.skipWebFetchPreflight === true &&
    capabilities?.web_fetch_preflight === true
      ? { skip_web_fetch_preflight: true as const }
      : {}),
    ...(denied.length > 0 && capabilities?.permission_rules === true
      ? { disallowed_tools: denied }
      : {}),
  };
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
    if (record === undefined) return granted;
    await record({
      attemptId: granted.attempt_id,
      route,
      routeRef,
      ...upstreamAddressOf(granted.upstream),
      network,
    });
    return { ...granted, counted: { route, route_ref: routeRef } };
  };
}
