import type { GitCredential } from "../action/ports/forge.ts";
import type {
  CatalogProvider,
  CatalogRepository,
  JudgeProvider,
} from "./catalog.ts";

/** One request the egress proxy makes on a worker's behalf. */
export type EgressUpstream = {
  /** The base the route's path is appended to. */
  url: string;
  /** The request line's path and query, sent as is in place of the route's. */
  target?: string;
  /** Set on the upstream request, replacing whatever the worker sent. */
  headers: Array<[string, string]>;
  /**
   * `public_https`: a server registered in the session's workspace. The proxy
   * holds the upstream to https and public addresses by itself, not to its
   * allowlists. A proxy from before ignores it.
   *
   * `private`: a model endpoint registered as on the internal network. The
   * proxy holds it to private addresses, never loopback, metadata or a host
   * in `deny`. Only a proxy that said it reads the mark is sent one.
   */
  allow?: "public_https" | "private";
  /**
   * With `private`, always: the installation's own hosts (names and
   * addresses), which the proxy never dials for this upstream.
   */
  deny?: readonly string[];
  /**
   * An MCP server's: a mark of the account in `headers`, which the proxy
   * binds the server's session ids to. A proxy from before ignores it.
   */
  account?: string;
};

/** Where a provider route goes and how it authenticates there. */
export function providerUpstreamOf(provider: CatalogProvider): EgressUpstream {
  const { auth, endpoint } = provider;
  return {
    url: endpoint,
    headers:
      auth.kind === "bearer"
        ? [["authorization", `Bearer ${auth.value}`]]
        : [["x-api-key", auth.value]],
  };
}

/** Where the judgment route goes: OpenAI takes its key as a bearer token. */
export function judgeUpstreamOf(provider: JudgeProvider): EgressUpstream {
  return {
    url: provider.endpoint,
    headers: [["authorization", `Bearer ${provider.auth.value}`]],
  };
}

/**
 * Where a repository route goes and how it authenticates there. A forge
 * repository's credential is issued per request (`GitHubGate.grant`).
 */
export function repositoryUpstreamOf(
  repository: CatalogRepository,
  issued?: GitCredential,
): EgressUpstream {
  const { url } = repository;
  if (issued !== undefined) {
    return { url, headers: [["authorization", basicAuthorization(issued)]] };
  }
  throw new Error("a github_app repository needs an issued credential");
}

function basicAuthorization(login: { username: string; password: string }) {
  return `Basic ${Buffer.from(`${login.username}:${login.password}`, "utf8").toString("base64")}`;
}
