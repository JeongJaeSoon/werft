import { createHash } from "node:crypto";
import {
  type ActionClass,
  type BuiltinMcpServerName,
  canonicalJson,
  GITHUB_MCP_SERVER,
  GITHUB_MCP_TOOL_CLASSES,
  listedGitHubMcpTools,
  MCP_TOOL_PREFIX,
  type RuntimeConfig,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import type { CatalogRepository } from "./catalog.ts";

/**
 * A workspace remote MCP server the session started with
 * (`sessions.workspace_mcp_start`), as claimed. Fixed for the session, so
 * its checkpoints restore into every later claim: what changed since is
 * judged per call by the egress, not here.
 */
export type SessionWorkspaceMcp = {
  releaseId: string;
  /** `workspace_mcp_servers.id`, as the snapshot names it. */
  serverId: string;
  name: string;
  url: string;
  /** The snapshot's `mcp__<name>__<tool>` names, less the release's denies. */
  tools: string[];
  /** Of `tools`, the ones the session's person is asked about before each call. */
  asks?: string[];
};

/**
 * A workspace server's claim binding. The route never compares it with the
 * token's: each call is judged on the rows (`createWorkspaceMcpEgress`). It
 * stands in for the server in the checkpoint fingerprint, so a server
 * deleted and registered again under its name makes another digest.
 */
export function workspaceMcpBinding(
  server: Pick<SessionWorkspaceMcp, "releaseId" | "serverId" | "url">,
): string {
  return sha256({
    release_id: server.releaseId,
    workspace_server_id: server.serverId,
    url: server.url,
  });
}

/**
 * Every `mcp__` tool the release pins as `deny`, whichever server it names.
 * An explicit block list: the agent's saved settings may follow another
 * server than the card's, and cannot reopen a name the release denies.
 */
export function deniedMcpTools(
  perTool: Readonly<Record<string, string>>,
): string[] {
  return Object.entries(perTool)
    .filter(
      ([tool, policy]) => tool.startsWith(MCP_TOOL_PREFIX) && policy === "deny",
    )
    .map(([tool]) => tool)
    .sort();
}

/** The built-in `github` server a session's release attaches. */
export type SessionGitHubMcp = {
  releaseId: string;
  /** The `mcp__github__<tool>` names the release's features expose. */
  tools: string[];
  /**
   * The lists earlier versions exposed for the same release, newest first:
   * checkpoints made then name them (`earlierGitHubTools`).
   */
  earlierTools?: string[][];
};

/**
 * The built-in server's binding: the release alone, which never changes
 * under a session, so a checkpoint made with the server stays restorable.
 */
export function githubMcpBinding(releaseId: string): string {
  return sha256({
    release_id: releaseId,
    server_id: GITHUB_MCP_SERVER,
    builtin: true,
  });
}

/**
 * A built-in server's path, both the proxy's `/mcp/<name>` route the worker
 * calls and the upstream the proxy resolves against the authorizer it asked.
 */
export function builtinMcpPath(name: BuiltinMcpServerName): string {
  return `/mcp/${name}`;
}

// The worker calls every server through the proxy's route; a built-in one
// has no address of its own to name here.
function builtinMcpEndpoint(name: BuiltinMcpServerName): string {
  return `https://builtin.invalid${builtinMcpPath(name)}`;
}
export const GITHUB_MCP_ENDPOINT = builtinMcpEndpoint(GITHUB_MCP_SERVER);
export const WERFT_MCP_ENDPOINT = builtinMcpEndpoint(WERFT_MCP_SERVER);

/**
 * The built-in `werft` server's binding: one value for every session, since
 * no release, agent or workspace decides it. A checkpoint made with the
 * server restores whatever the server serves by then.
 */
export function werftMcpBinding(): string {
  return sha256({ server_id: WERFT_MCP_SERVER, builtin: true });
}

export type ClaimedMcpServer = {
  name: string;
  endpoint: string;
  binding: string;
  tools: string[];
  /** Set on a built-in server of a claim whose worker announced `platform_tool_trust`. */
  trusted?: string[];
  /** As `SessionWorkspaceMcp.asks`. */
  asks?: string[];
  /**
   * The platform's own server whatever it trusts: the built-in `werft`,
   * marked for a worker that announced `platform_tool_trust`. The built-in
   * `github` is marked by the tools it trusts.
   */
  platform?: true;
};

/**
 * The tools of the built-in server the server judges itself, which a worker
 * lets past the engine's permission stage: the classes whose every write the
 * server decides again (what the session pushed, the release's exposure, the
 * grant). Reviews, merges and running workflows stay with the engine.
 */
export function trustedGitHubTools(tools: readonly string[]): string[] {
  const prefix = `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__`;
  return listedGitHubMcpTools(
    tools
      .filter((tool) => tool.startsWith(prefix))
      .map((tool) => tool.slice(prefix.length)),
  )
    .filter((name) =>
      TRUSTED_ACTION_CLASSES.includes(GITHUB_MCP_TOOL_CLASSES[name]),
    )
    .map((name) => `${prefix}${name}`);
}

const TRUSTED_ACTION_CLASSES: readonly ActionClass[] = [
  "pull_request.write",
  "repository.read",
];

/**
 * The runtime config a claim hands over, with the session's MCP servers:
 * the current config and every restore config go through here, so a
 * checkpoint made with a server is restorable on the same terms. A config
 * that names servers already is one kept from another release, with the
 * servers it ran with there: it stays as kept, since these carry another
 * release's bindings and tools.
 */
export function runtimeConfigWithMcp(
  config: RuntimeConfig,
  servers: readonly ClaimedMcpServer[],
  token: string,
): RuntimeConfig {
  if (servers.length === 0 || config.mcp_servers !== undefined) return config;
  return {
    ...config,
    tools: [...config.tools, ...servers.flatMap((server) => server.tools)],
    mcp_servers: servers.map((server) => ({
      name: server.name,
      endpoint: server.endpoint,
      binding: server.binding,
      access: { kind: "egress_token", token },
      ...(server.platform === true ||
      (server.trusted !== undefined && server.trusted.length > 0)
        ? { platform: true as const }
        : {}),
      ...(server.trusted === undefined || server.trusted.length === 0
        ? {}
        : { trusted: server.trusted }),
      ...(server.asks === undefined || server.asks.length === 0
        ? {}
        : { asks: server.asks }),
    })),
  };
}

/**
 * A built-in tool list without the tools a session's caller limit denies.
 * `mcp__` names pass through untouched: MCP decisions are not made here.
 * The list itself comes back when nothing is removed.
 */
export function withoutDeniedTools<T extends readonly string[]>(
  tools: T,
  denied: readonly string[] | undefined,
): T | string[] {
  if (denied === undefined || denied.length === 0) return tools;
  const out = new Set(denied.filter((tool) => !tool.startsWith("mcp__")));
  const kept = tools.filter(
    (tool) => tool.startsWith("mcp__") || !out.has(tool),
  );
  return kept.length === tools.length ? tools : kept;
}

// Without its network and GitHub's number too: a row carried to `private`, or
// whose number was filled in, is the same entry.
function withoutRepositorySecret({
  network: _network,
  githubId: _githubId,
  ...repository
}: CatalogRepository) {
  if (repository.auth === undefined || "registered" in repository.auth) {
    return repository;
  }
  const { value: _value, ...auth } = repository.auth;
  return { ...repository, auth };
}

function sha256(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value), "utf8").digest("hex")}`;
}

// Bumped when the hashed shape changes, so an old value can never equal a
// new one by accident.
const BINDING_FINGERPRINT_VERSION = 1;

/**
 * What a repository route is authorized against: the entry's URL, branch
 * and where its credential comes from, never the credential. A token issued
 * under one binding stops working if the entry is re-pointed, while the
 * value behind the same reference may still be rotated.
 */
export function repositoryBinding(
  id: string,
  repository: CatalogRepository,
): string {
  return sha256({
    fingerprint_version: BINDING_FINGERPRINT_VERSION,
    id,
    repository: withoutRepositorySecret(repository),
  });
}
