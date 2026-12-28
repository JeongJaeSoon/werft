import {
  type AuthorizationResource,
  type GitHubMcpTool,
  givenSubjectSchema,
} from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { type CheckedForWorkspace, checkedByWerft } from "@werft-ai/system";
import type { AuthorizationPolicy } from "../../access-control/index.ts";
import { trustedGitHubTools } from "../../catalog/index.ts";
import type {
  GitHubMcpStore,
  GivenAllow,
} from "../../github/ports/github-mcp.ts";
import {
  GITHUB_TOOL_PREFIX,
  hiddenFields,
  maskedFieldsMessage,
  shownInput,
} from "./approval-fields.ts";

type JudgedAllow = {
  sessionId: string;
  ownerScope: string;
  allow: GivenAllow;
  /** Kept for the session, past the call it answered. */
  lasting: boolean;
  /** Whose account at an MCP server it changes for good. */
  account?: AuthorizationResource["lasting_account"];
  requestId: string;
};

/**
 * Only `allowed` lets the call run. `refused` is the policy's own no, and
 * `undecided` a fault: nothing is known of the person's rights then.
 */
export type GiverJudgment = "allowed" | "refused" | "undecided";

/**
 * Whether the person who gave an allow may still approve in the session,
 * judged as they stand now on the request they answered. A policy that throws
 * is the caller's to judge.
 */
export async function judgeGiver(
  authorization: AuthorizationPolicy,
  call: JudgedAllow,
): Promise<GiverJudgment> {
  const subject = givenSubjectSchema.safeParse(call.allow.subject);
  if (!subject.success) return "undecided";
  const decision = await authorization.authorize({
    subject: subject.data,
    action: "session.approve",
    resource: {
      kind: "session",
      id: call.sessionId,
      owner_scope: call.ownerScope,
      pending_request_id: call.allow.requestId,
      ...(call.lasting ? { lasting: true } : {}),
      ...(call.account === undefined ? {} : { lasting_account: call.account }),
    },
    request_id: call.requestId,
  });
  if (decision.outcome === "allow") return "allowed";
  return decision.reason_code === "error" ? "undecided" : "refused";
}

/**
 * judgeGiver, with a policy that throws undecided: it is told to onError, so
 * a store fault is not mistaken for a person who may no longer approve.
 */
export async function judgeGiverSafely(
  authorization: AuthorizationPolicy,
  call: JudgedAllow,
  onError?: (error: unknown) => void,
): Promise<GiverJudgment> {
  try {
    return await judgeGiver(authorization, call);
  } catch (error) {
    try {
      onError?.(error);
    } catch {}
    return "undecided";
  }
}

const allowStillStands = async (
  ...judged: Parameters<typeof judgeGiverSafely>
) => (await judgeGiverSafely(...judged)) === "allowed";

/** The `details` of a call refused for want of an approval. */
type ApprovalRefusal = {
  reason_code: "approval_missing" | "approval_changed" | "approval_unconfirmed";
  hint?: string;
};

/** What the agent is told, so it does not have the same card answered again. */
const UNCONFIRMED_MESSAGE =
  "The call was not run: it could not be confirmed that the approval card showed the same input. The same call is refused again even if it is approved again, so do not repeat it. Tell the person it did not run, and that they can do this on GitHub themselves.";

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
    checked?: CheckedForWorkspace | undefined;
  },
  call: {
    grant: { sessionId: string; attemptId: string };
    tool: GitHubMcpTool;
    args: Record<string, unknown>;
    requestId: string;
  },
): Promise<ApprovalRefusal | null> {
  const name = `${GITHUB_TOOL_PREFIX}${call.tool}`;
  if (trustedGitHubTools([name]).length > 0) return null;
  let inputHash: string;
  try {
    // What the engine hashed: the arguments as the model sent them.
    inputHash = approvalInputHash(name, call.args);
  } catch {
    return { reason_code: "approval_missing" };
  }
  const { checked = checkedByWerft } = deps;
  const shown = await checked(
    { sessionId: call.grant.sessionId },
    () => shownInput(call.args),
    // A card shows what the other rules find until it is decided.
    { pushBlockingOnly: true },
  );
  const masked = hiddenFields(
    name,
    call.args,
    (field, value) => JSON.stringify(value) !== JSON.stringify(shown[field]),
  );
  const approval = await deps.store.spendApproval({
    ...call.grant,
    tool: name,
    inputHash,
    shownHash: masked.length > 0 ? null : approvalInputHash(name, shown),
  });
  if (approval.kind === "not_needed") return null;
  if (approval.kind === "none") return { reason_code: "approval_missing" };
  if (approval.kind === "unconfirmed") {
    return {
      reason_code: "approval_unconfirmed",
      hint:
        masked.length > 0 ? maskedFieldsMessage(masked) : UNCONFIRMED_MESSAGE,
    };
  }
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
    return (await judged(approval.allow))
      ? null
      : { reason_code: "approval_changed" };
  }
  for (const allow of approval.allows) {
    if (await judged(allow)) return null;
  }
  return { reason_code: "approval_missing" };
}
