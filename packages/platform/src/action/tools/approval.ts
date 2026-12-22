import {
  authorizationSubjectSchema,
  GITHUB_MCP_SERVER,
  type GitHubMcpTool,
  MCP_TOOL_PREFIX,
} from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import type { AuthorizationPolicy } from "../../access-control/index.ts";
import { trustedGitHubTools } from "../../catalog/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";

/**
 * Whether a call of a tool the engine asks a person for (merge, review, a
 * workflow run: every tool the server does not judge itself) has an approval
 * on the server's records. A worker that skips the engine's permission stage
 * and calls the server directly gets no further than one that asked: a
 * one-time allow runs the one call it was given for, and an allow kept for
 * the session passes while the person who gave it may still approve.
 */
export async function callApproved(
  deps: {
    store: Pick<GitHubMcpStore, "spendApproval">;
    authorization: AuthorizationPolicy;
  },
  call: {
    grant: { sessionId: string; attemptId: string };
    tool: GitHubMcpTool;
    args: unknown;
    requestId: string;
  },
): Promise<boolean> {
  const name = `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__${call.tool}`;
  if (trustedGitHubTools([name]).length > 0) return true;
  let inputHash: string;
  try {
    // What the engine hashed: the arguments as the model sent them.
    inputHash = approvalInputHash(name, call.args ?? {});
  } catch {
    return false;
  }
  const approval = await deps.store.spendApproval({
    ...call.grant,
    tool: name,
    inputHash,
  });
  if (approval.kind === "not_needed" || approval.kind === "spent") return true;
  if (approval.kind === "none") return false;
  for (const allow of approval.allows) {
    const subject = authorizationSubjectSchema.safeParse(allow.subject);
    if (!subject.success) continue;
    // As the gateway judges a kept allow (judgeAllow): their Slack click's
    // channel no longer stands in for the member check.
    const { channel_id: _clicked, ...surface } = subject.data.surface;
    const decision = await deps.authorization.authorize({
      subject: { ...subject.data, surface },
      action: "session.approve",
      resource: {
        kind: "session",
        id: call.grant.sessionId,
        owner_scope: approval.ownerScope,
        pending_request_id: allow.requestId,
      },
      request_id: call.requestId,
    });
    if (decision.outcome === "allow") return true;
  }
  return false;
}
