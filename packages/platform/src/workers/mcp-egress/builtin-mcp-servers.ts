import { GITHUB_MCP_SERVER, WERFT_MCP_SERVER } from "@werft-ai/contracts";
import {
  type ClaimedMcpServer,
  type SessionGitHubMcp,
  type SessionWorkspaceMcp,
  workspaceMcpBinding,
} from "../../catalog/index.ts";
import {
  type AttachedSkill,
  type SessionAttachment,
  sessionAttachments,
} from "../../extensions/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import {
  type BuiltinMcpAudit,
  type BuiltinMcpEgress,
  createBuiltinMcpEgress,
} from "./builtin-mcp-egress.ts";
import { claimedGitHubMcp, githubMcpEgress } from "./github-mcp-egress.ts";
import type { McpEgressDecision, McpEgressRequest } from "./mcp-egress.ts";
import {
  claimedWerftMcp,
  type WerftMcpDeps,
  werftMcpEgress,
} from "./werft-mcp-egress.ts";

/** What a session pinned when it started, read by a claim. */
export type McpClaimSession = {
  extensions?: readonly AttachedSkill[] | null;
  workspaceMcp?: readonly SessionWorkspaceMcp[];
  githubMcp?: SessionGitHubMcp | null;
  /**
   * The session is a personal one attached to the Slack thread it was asked
   * from, read at the claim: not pinned, since the attachment is made with
   * the session.
   */
  threadAttached?: boolean;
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
  /**
   * What a claim reads of the session for this server beyond what the
   * session pinned; null when it reads nothing.
   */
  reads: ((sessionId: string) => Promise<Partial<McpClaimSession>>) | null;
};

/** The built-in servers, in the order a claim names them. */
export function builtinMcpServers(deps: {
  github?: {
    store: Pick<GitHubMcpStore, "sessionState">;
    grantKey: Uint8Array;
  };
  // Absent: its route is not served, and a claim names it with no tools.
  werft?: WerftMcpDeps;
}): BuiltinMcpServer[] {
  const { github, werft } = deps;
  const judged = werft?.judged;
  return [
    {
      name: GITHUB_MCP_SERVER,
      fingerprinted: true,
      claim: (session, worker) =>
        session.githubMcp
          ? claimedGitHubMcp(session.githubMcp, worker.trust)
          : null,
      egress: github === undefined ? null : githubMcpEgress(github),
      reads: null,
    },
    {
      name: WERFT_MCP_SERVER,
      fingerprinted: false,
      claim: (session, worker) =>
        worker.werft
          ? claimedWerftMcp(
              werft?.tools ?? [],
              session.threadAttached === true ? (judged?.tools ?? []) : [],
            )
          : null,
      egress: werft === undefined ? null : werftMcpEgress(werft),
      reads:
        judged === undefined
          ? null
          : async (sessionId) => ({
              threadAttached: await judged.attached(sessionId),
            }),
    },
  ];
}

/**
 * The session's attachments for a claim's runtime config, with what its
 * built-in servers read of the session now.
 */
export async function claimAttachments(
  builtin: readonly BuiltinMcpServer[],
  session: McpClaimSession & { sessionId: string },
  worker: McpClaimWorker,
): Promise<SessionAttachment[]> {
  let read: McpClaimSession = session;
  for (const server of builtin) {
    if (server.reads === null) continue;
    read = { ...read, ...(await server.reads(session.sessionId)) };
  }
  return sessionAttachmentsOf(builtin, read, worker);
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
 * What the session carries, from what it pinned when it started: its skills,
 * its workspace servers and the built-in servers this worker gets. A retired
 * catalog server is not claimed, and no restore config names it.
 */
export function sessionAttachmentsOf(
  builtin: readonly BuiltinMcpServer[],
  session: McpClaimSession,
  worker: McpClaimWorker,
): SessionAttachment[] {
  return sessionAttachments({
    skills: session.extensions ?? [],
    workspaceMcp: (session.workspaceMcp ?? []).map((workspace) => ({
      name: workspace.name,
      endpoint: workspace.url,
      binding: workspaceMcpBinding(workspace),
      tools: workspace.tools,
    })),
    builtinMcp: builtin.map((server) => ({
      name: server.name,
      fingerprinted: server.fingerprinted,
      server: server.claim(session, worker),
    })),
  });
}
