import {
  authorizationSubjectSchema,
  GITHUB_MCP_SERVER,
  type GitHubMcpTool,
  MCP_TOOL_PREFIX,
} from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import type { AuthorizationPolicy } from "../../access-control/index.ts";
import { trustedGitHubTools } from "../../catalog/index.ts";
import type {
  GitHubMcpStore,
  GivenAllow,
} from "../../github/ports/github-mcp.ts";

type JudgedAllow = {
  sessionId: string;
  ownerScope: string;
  allow: GivenAllow;
  /** Kept for the session, past the call it answered. */
  lasting: boolean;
  requestId: string;
};

/**
 * Whether the person who gave an allow may still approve in the session,
 * judged as they stand now on the request they answered: their Slack click's
 * channel no longer stands in for the member check. A subject that cannot be
 * read is a no; a policy that throws is the caller's to judge.
 */
export async function giverMayApprove(
  authorization: AuthorizationPolicy,
  call: JudgedAllow,
): Promise<boolean> {
  const subject = authorizationSubjectSchema.safeParse(call.allow.subject);
  if (!subject.success) return false;
  const { channel_id: _clicked, ...surface } = subject.data.surface;
  const decision = await authorization.authorize({
    subject: { ...subject.data, surface },
    action: "session.approve",
    resource: {
      kind: "session",
      id: call.sessionId,
      owner_scope: call.ownerScope,
      pending_request_id: call.allow.requestId,
      ...(call.lasting ? { lasting: true } : {}),
    },
    request_id: call.requestId,
  });
  return decision.outcome === "allow";
}

/**
 * giverMayApprove, with a policy that throws a no: it is told to onError, so
 * a store fault is not mistaken for a person who may no longer approve.
 */
export async function allowStillStands(
  authorization: AuthorizationPolicy,
  call: JudgedAllow,
  onError?: (error: unknown) => void,
): Promise<boolean> {
  try {
    return await giverMayApprove(authorization, call);
  } catch (error) {
    try {
      onError?.(error);
    } catch {}
    return false;
  }
}

/**
 * Why a call of a tool the engine asks a person for (merge, review, a
 * workflow run: every tool the server does not judge itself) may not run, or
 * null when it has an approval on the server's records. A worker that skips
 * the engine's permission stage and calls the server directly gets no
 * further than one that asked: a one-time allow runs the one call it was
 * given for, and one kept for the session passes, each while the person who
 * gave it may still approve. A one-time allow whose giver may not any more is
 * spent on nothing, and the call needs a new one.
 */
export async function callApproved(
  deps: {
    store: Pick<GitHubMcpStore, "spendApproval">;
    authorization: AuthorizationPolicy;
    onJudgeError?: (
      error: unknown,
      context: { sessionId: string; requestId: string },
    ) => void;
  },
  call: {
    grant: { sessionId: string; attemptId: string };
    tool: GitHubMcpTool;
    args: unknown;
    requestId: string;
  },
): Promise<"approval_missing" | "approval_changed" | null> {
  const name = `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__${call.tool}`;
  if (trustedGitHubTools([name]).length > 0) return null;
  let inputHash: string;
  try {
    // What the engine hashed: the arguments as the model sent them.
    inputHash = approvalInputHash(name, call.args ?? {});
  } catch {
    return "approval_missing";
  }
  const approval = await deps.store.spendApproval({
    ...call.grant,
    tool: name,
    inputHash,
  });
  if (approval.kind === "not_needed") return null;
  if (approval.kind === "none") return "approval_missing";
  const context = {
    sessionId: call.grant.sessionId,
    requestId: call.requestId,
  };
  const judged = (allow: GivenAllow) =>
    allowStillStands(
      deps.authorization,
      {
        ...context,
        ownerScope: approval.ownerScope,
        allow,
        lasting: approval.kind === "kept",
      },
      (error) => deps.onJudgeError?.(error, context),
    );
  if (approval.kind === "spent") {
    return (await judged(approval.allow)) ? null : "approval_changed";
  }
  for (const allow of approval.allows) {
    if (await judged(allow)) return null;
  }
  return "approval_missing";
}
