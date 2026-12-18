import {
  WORKSPACE_STOPPED_MESSAGE,
  WORKSPACE_STOPPED_REASON,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";

const NOT_RUNNABLE_MESSAGES = {
  workspace_stopped: WORKSPACE_STOPPED_MESSAGE,
  agent_inactive: "This agent is paused or archived and starts no new session",
  release_unapproved:
    "This release was never approved; activate it before starting a session on it",
} as const;

export function notRunnable(
  reason: "agent_inactive" | "release_unapproved" | "workspace_stopped",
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
