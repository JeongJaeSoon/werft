import { GITHUB_MCP_SERVER, WERFT_MCP_SERVER } from "@werft-ai/contracts";
import {
  type ClaimedMcpServer,
  type SessionGitHubMcp,
  type SessionWorkspaceMcp,
  workspaceMcpBinding,
} from "../../catalog/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import {
  type BuiltinMcpAudit,
  type BuiltinMcpEgress,
  createBuiltinMcpEgress,
} from "./builtin-mcp-egress.ts";
import { claimedGitHubMcp, githubMcpEgress } from "./github-mcp-egress.ts";
import type { McpEgressDecision, McpEgressRequest } from "./mcp-egress.ts";
import { claimedWerftMcp, werftMcpEgress } from "./werft-mcp-egress.ts";

/** What a claim names a session's MCP servers from. */
export type McpClaimSession = {
  workspaceMcp?: readonly SessionWorkspaceMcp[];
  githubMcp?: SessionGitHubMcp | null;
};

/** What the claiming worker announced. */
export type McpClaimWorker = {
  // `platform_tool_trust`; for one that did not, the strict claim schema
  // refuses the marks, so they are left off.
  trust: boolean;
  // `werft_mcp`.
  werft: boolean;
};

/**
 * A built-in MCP server, one line of the list the egress route and a claim
 * both read. A workspace server never takes its name on the route.
 */
export type BuiltinMcpServer = {
  name: string;
  /**
   * In the checkpoint fingerprint: claimed with the workspace servers and in
   * the configs a checkpoint restores under. One the worker leaves out of
   * the fingerprint is claimed last, and a workspace server of its name,
   * registered before the name was reserved, is left out of the claim.
   */
  fingerprinted: boolean;
  /** The claim's entry for the session; null when it does not get the server. */
  claim(
    session: McpClaimSession,
    worker: McpClaimWorker,
  ): ClaimedMcpServer | null;
  /** Its rule, upstream and grant; null when this host does not serve it. */
  egress: BuiltinMcpEgress | null;
};

/** The built-in servers, in the order a claim names them. */
export function builtinMcpServers(deps: {
  github?: {
    store: Pick<GitHubMcpStore, "sessionState">;
    grantKey: Uint8Array;
  };
  // Absent: its route is not served, and a claim names it with no tools.
  werft?: { grantKey: Uint8Array; tools: readonly string[] };
}): BuiltinMcpServer[] {
  const { github, werft } = deps;
  return [
    {
      name: GITHUB_MCP_SERVER,
      fingerprinted: true,
      claim: (session, worker) =>
        session.githubMcp
          ? claimedGitHubMcp(session.githubMcp, worker.trust)
          : null,
      egress: github === undefined ? null : githubMcpEgress(github),
    },
    {
      name: WERFT_MCP_SERVER,
      fingerprinted: false,
      claim: (_session, worker) =>
        worker.werft ? claimedWerftMcp(werft?.tools ?? []) : null,
      egress: werft === undefined ? null : werftMcpEgress(werft),
    },
  ];
}

type Decide<Decision> = (
  fenced: { sessionId: string; attemptId: string },
  request: McpEgressRequest,
) => Promise<Decision>;

/**
 * The `/mcp/<name>` route's decision: a built-in server's own, then the
 * session's workspace server of the name, then the retired catalog route,
 * which grants nothing. Null when this host serves none that applies.
 */
export function createMcpEgressRoute(deps: {
  builtin: readonly BuiltinMcpServer[];
  audit?: BuiltinMcpAudit;
  /** Null when the name is none of the session's workspace servers. */
  workspace: Decide<McpEgressDecision | null> | null;
  retired: Decide<McpEgressDecision> | null;
}): Decide<McpEgressDecision | null> {
  const builtin = new Map(
    deps.builtin.map((server) => [
      server.name,
      server.egress === null
        ? null
        : createBuiltinMcpEgress(server.egress, deps.audit),
    ]),
  );
  return async (fenced, request) => {
    if (builtin.has(request.server)) {
      const decide = builtin.get(request.server) ?? null;
      return decide === null ? null : decide(fenced, request);
    }
    const workspace =
      deps.workspace === null ? null : await deps.workspace(fenced, request);
    if (workspace !== null) return workspace;
    return deps.retired === null ? null : deps.retired(fenced, request);
  };
}

/**
 * The servers in the checkpoint fingerprint: the workspace servers the
 * session started with, then the fingerprinted built-in ones it gets. A
 * retired catalog server is not claimed, and no restore config names it.
 */
export function claimedFingerprintedMcp(
  builtin: readonly BuiltinMcpServer[],
  session: McpClaimSession,
  worker: McpClaimWorker,
): ClaimedMcpServer[] {
  return [
    ...(session.workspaceMcp ?? []).map((workspace) => ({
      name: workspace.name,
      endpoint: workspace.url,
      binding: workspaceMcpBinding(workspace),
      tools: workspace.tools,
    })),
    ...builtin
      .filter((server) => server.fingerprinted)
      .flatMap((server) => server.claim(session, worker) ?? []),
  ];
}

/**
 * What a claim names: those servers, then the built-in ones the worker
 * leaves out of the fingerprint, last, so the MCP token stays held to the
 * first entry's binding.
 */
export function claimedMcpServers(
  builtin: readonly BuiltinMcpServer[],
  session: McpClaimSession,
  worker: McpClaimWorker,
): ClaimedMcpServer[] {
  const last = builtin.filter((server) => !server.fingerprinted);
  const reserved = new Set(last.map((server) => server.name));
  return [
    ...claimedFingerprintedMcp(builtin, session, worker).filter(
      (server) => !reserved.has(server.name),
    ),
    ...last.flatMap((server) => server.claim(session, worker) ?? []),
  ];
}
