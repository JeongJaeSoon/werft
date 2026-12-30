import {
  type TerminalTurnStatus,
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
} from "@werft-ai/contracts";

// Success, failure and user interrupt each get their own
// session state, and an unknown outcome never takes the idle path.
export const SESSION_STATUS_BY_TERMINAL: Record<
  TerminalTurnStatus,
  "idle" | "failed" | "stopped"
> = {
  completed: "idle",
  failed: "failed",
  interrupted: "stopped",
  cancelled: "stopped",
  outcome_unknown: "failed",
};
export const RECEIPT_STATUS_BY_TERMINAL: Record<
  TerminalTurnStatus,
  "succeeded" | "failed" | "unknown"
> = {
  completed: "succeeded",
  failed: "failed",
  interrupted: "failed",
  cancelled: "failed",
  outcome_unknown: "unknown",
};

/** What the input's receipt says of a turn that did not end well. */
export function inputReceiptError(terminal: {
  status: TerminalTurnStatus;
  reason: string | null;
}) {
  const failedFor = (reason: string) =>
    terminal.status === "failed" && terminal.reason === reason;
  return {
    code:
      terminal.status === "outcome_unknown"
        ? "RECOVERY_REQUIRED"
        : failedFor(TURN_BUDGET_EXCEEDED_REASON)
          ? "BUDGET_EXCEEDED"
          : failedFor(TURN_WORKSPACE_QUOTA_EXCEEDED_REASON)
            ? "WORKSPACE_QUOTA_EXCEEDED"
            : failedFor(TURN_TOOL_CALL_LIMIT_REASON)
              ? "TOOL_CALL_LIMIT"
              : terminal.reason === TURN_PERMISSION_REVOKED_REASON
                ? "FORBIDDEN"
                : terminal.reason === TURN_SOURCE_DELETED_REASON
                  ? "SOURCE_DELETED"
                  : "INTERNAL_ERROR",
    message: terminal.reason ?? terminal.status,
  };
}
