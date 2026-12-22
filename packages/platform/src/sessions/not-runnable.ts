import {
  AGENT_BUDGET_ZERO_REASON,
  WORKSPACE_STOPPED_MESSAGE,
  WORKSPACE_STOPPED_REASON,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";

const NOT_RUNNABLE_MESSAGES = {
  [AGENT_BUDGET_ZERO_REASON]:
    "This agent has no monthly budget, so it does not run; a workspace admin has to set one",
  workspace_stopped: WORKSPACE_STOPPED_MESSAGE,
  agent_inactive: "This agent is paused or archived and starts no new session",
  release_unapproved:
    "This release was never approved; activate it before starting a session on it",
} as const;

/** 409 for an input or a resume of a session whose agent's budget is 0. */
export const agentBudgetZeroError = () =>
  new SessionServiceError(
    "AGENT_NOT_RUNNABLE",
    NOT_RUNNABLE_MESSAGES[AGENT_BUDGET_ZERO_REASON],
    undefined,
    { reason_code: AGENT_BUDGET_ZERO_REASON },
  );

export function notRunnable(
  reason: keyof typeof NOT_RUNNABLE_MESSAGES,
  release: { id: string; agent_id: string },
) {
  return new SessionServiceError(
    "AGENT_NOT_RUNNABLE",
    NOT_RUNNABLE_MESSAGES[reason],
    undefined,
    {
      reason_code: reason,
      agent_id: release.agent_id,
      release_id: release.id,
    },
  );
}

/**
 * 403 for an act on a session of an emergency-stopped workspace: only
 * turning the workspace on again changes it. Names the refusal's receipt
 * when one was written.
 */
export function workspaceStoppedError(receiptId?: string): SessionServiceError {
  return new SessionServiceError(
    "FORBIDDEN",
    WORKSPACE_STOPPED_MESSAGE,
    undefined,
    {
      reason_code: WORKSPACE_STOPPED_REASON,
      ...(receiptId === undefined ? {} : { receipt_id: receiptId }),
    },
  );
}
