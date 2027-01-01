import {
  ANSWER_COMMENT_TOOL,
  GITHUB_MCP_FIXED_TOOLS,
  GITHUB_MCP_SERVER,
  githubMcpTools,
  MCP_TOOL_PREFIX,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  builtinMcpPath,
  type ClaimedMcpServer,
  GITHUB_MCP_ENDPOINT,
  githubMcpBinding,
  type SessionGitHubMcp,
  trustedGitHubTools,
} from "../../catalog/index.ts";
import { MCP_TOOL_METHODS } from "../../extensions/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import {
  type BuiltinMcpAudit,
  type BuiltinMcpEgress,
  createBuiltinMcpEgress,
} from "./builtin-mcp-egress.ts";

/**
 * Where the proxy sends the built-in server's exchanges: a path, which it
 * resolves against the authorizer it asked, a listener no worker reaches.
 */
export const GITHUB_MCP_UPSTREAM_PATH = builtinMcpPath(GITHUB_MCP_SERVER);

/**
 * The `/mcp/github` route: the release carries GitHub settings, the agent's
 * switch is on, the session names who started it (a person, a key, or a
 * routine of its agent), and a tool call names a tool the release exposes.
 * A call the gate refuses past this leaves the gate's own receipt.
 */
export function githubMcpEgress(deps: {
  store: Pick<GitHubMcpStore, "sessionState">;
  grantKey: () => Promise<Uint8Array>;
  now?: () => number;
}): BuiltinMcpEgress {
  return {
    upstreamPath: GITHUB_MCP_UPSTREAM_PATH,
    async judge(fenced) {
      const state = await deps.store.sessionState(
        fenced.sessionId,
        fenced.attemptId,
      );
      if (state === null || state.github === null) {
        return {
          kind: "refused",
          message: "This session has no GitHub settings",
          agent: agentError("GITHUB_DISABLED"),
        };
      }
      // Under the agent's settings the server refuses each call: a session's
      // tools stay as they were when it started.
      if (!state.enabled && state.source === "release") {
        return {
          kind: "refused",
          reason: "server_off",
          message: "GitHub is turned off for this agent",
          agent: agentError("GITHUB_DISABLED"),
        };
      }
      if (state.actor === null) {
        return {
          kind: "refused",
          reason: "no_actor",
          message: "The session names no one who started it",
          agent: agentError("NO_PERSON_ASKED"),
        };
      }
      const exposed: readonly string[] =
        state.source === "release"
          ? githubMcpTools(state.github)
          : GITHUB_MCP_FIXED_TOOLS;
      return {
        kind: "rule",
        rule: {
          methods: MCP_TOOL_METHODS,
          tools: exposed.map(
            (tool) => `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__${tool}`,
          ),
        },
        toolRefused: {
          message: "The agent's settings do not offer this GitHub tool",
          agent: agentError("FEATURE_OFF"),
        },
      };
    },
    grantKey: deps.grantKey,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
}

export function createGitHubMcpEgress(
  deps: {
    store: Pick<GitHubMcpStore, "sessionState">;
    grantKey: () => Promise<Uint8Array>;
    now?: () => number;
  } & BuiltinMcpAudit,
) {
  return createBuiltinMcpEgress(githubMcpEgress(deps), deps);
}

/**
 * The claim's entry for a session whose release attaches the server; a
 * worker that announced `platform_tool_trust` is told the tools the server
 * judges itself.
 */
export function claimedGitHubMcp(
  github: SessionGitHubMcp,
  trust: boolean,
  auto: boolean,
): ClaimedMcpServer {
  // Auto mode reads every answer to a comment before it is posted.
  const trusted = trustedGitHubTools(github.tools).filter(
    (tool) => !auto || tool !== ANSWER_COMMENT_TOOL,
  );
  return {
    name: GITHUB_MCP_SERVER,
    endpoint: GITHUB_MCP_ENDPOINT,
    binding: githubMcpBinding(github.releaseId),
    tools: github.tools,
    ...(trust ? { trusted } : {}),
  };
}
