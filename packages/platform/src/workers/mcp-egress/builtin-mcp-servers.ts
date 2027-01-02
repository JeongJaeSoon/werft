import {
  GITHUB_MCP_SERVER,
  WERFT_MCP_SERVER,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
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
import type { GitHubGate } from "../../github/ports/github-gate.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import {
  type BuiltinMcpAudit,
  type BuiltinMcpEgress,
  createBuiltinMcpEgress,
} from "./builtin-mcp-egress.ts";
import { claimedGitHubMcp, githubMcpEgress } from "./github-mcp-egress.ts";
import {
  forbidden,
  type McpEgressDecision,
  type McpEgressRequest,
} from "./mcp-egress.ts";
import { claimedWerftMcp, werftMcpEgress } from "./werft-mcp-egress.ts";

/** What a session pinned when it started, read by a claim. */
export type McpClaimSession = {
  extensions?: readonly AttachedSkill[] | null;
  workspaceMcp?: readonly SessionWorkspaceMcp[];
  githubMcp?: SessionGitHubMcp | null;
  /** `WorkerBinding.threadAttached`. */
  threadAttached?: boolean;
  /** `WorkerBinding.askedOnGitHub`. */
  askedOnGitHub?: boolean;
  /** It runs in auto. */
  auto?: boolean;
  /**
   * It runs in auto, and GitHub does not confirm that every repository it may
   * work on is private.
   */
  publicInAuto?: boolean;
};

/** What the claiming worker announced. */
export type McpClaimWorker = {
  // `platform_tool_trust`; for one that did not, the strict claim schema
  // refuses the marks, so they are left off.
  trust: boolean;
  // `werft_mcp`.
  werft: boolean;
  // `workspace_mcp_asks`; left out for a claim's fingerprint alone.
  asks?: boolean;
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
    grantKey: () => Promise<Uint8Array>;
  };
  // Absent: its route is not served, and a claim names it with no tools.
  werft?: { grantKey: () => Promise<Uint8Array>; tools: readonly string[] };
}): BuiltinMcpServer[] {
  const { github, werft } = deps;
  return [
    {
      name: GITHUB_MCP_SERVER,
      fingerprinted: true,
      claim: (session, worker) =>
        session.githubMcp
          ? claimedGitHubMcp(
              session.githubMcp,
              // The writes to GitHub of an attached session, of one that may
              // write where anyone reads, and of one a comment there asked,
              // are the engine's auto mode to judge. None of its tools is
              // trusted, not only the ones that write: auto mode is not told
              // what each tool does in a run with a trusted one.
              worker.trust &&
                session.threadAttached !== true &&
                session.publicInAuto !== true &&
                !(session.auto === true && session.askedOnGitHub === true),
              session.auto === true,
            )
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
      if (request.part !== undefined) {
        return forbidden(
          "A built-in MCP server has one address",
          agentError("MCP_SERVER_UNAVAILABLE"),
        );
      }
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
      ...(workspace.asks === undefined || worker.asks !== true
        ? {}
        : { asks: workspace.asks }),
    })),
    builtinMcp: builtin.map((server) => ({
      name: server.name,
      fingerprinted: server.fingerprinted,
      server: server.claim(session, worker),
    })),
  });
}

/** The same, as a claim hands it to a worker of these `capabilities`. */
export async function claimAttachmentsOf(
  deps: {
    builtin: readonly BuiltinMcpServer[];
    github?: Pick<GitHubGate, "privateRepositories"> | undefined;
  },
  session: McpClaimSession & { sessionId: string; mode: string | undefined },
  capabilities: WorkerCapabilities | undefined,
): Promise<SessionAttachment[]> {
  const trust = capabilities?.platform_tool_trust === true;
  // A mark left off stays off until the next claim; the worker itself withdraws
  // one it was given while what it goes by does not hold.
  const auto = session.mode === "auto";
  const publicInAuto =
    trust &&
    auto &&
    session.githubMcp != null &&
    (
      await deps.github?.privateRepositories?.(session.sessionId, {
        toAttach: true,
      })
    )?.every !== true;
  const werft = capabilities?.werft_mcp === true;
  return sessionAttachmentsOf(
    deps.builtin,
    { ...session, auto, publicInAuto },
    { trust, werft, asks: capabilities?.workspace_mcp_asks === true },
  );
}
