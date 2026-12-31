import type { PushReasonCode, PushRefusal } from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  type PlainAgentErrorCode,
  withOutsideText,
} from "@werft-ai/contracts/agent-error";
import { maskSecretShapes } from "@werft-ai/system";
import type { PushOutcome } from "../ports/push-outcome.ts";
import { gitHubRefusalError } from "../tools/tool-error.ts";

/** Why the App's name is not lent to an attempt. */
export const LEND_ERRORS = {
  not_lent: "PUSH_NOT_ALLOWED",
  access_lost: "PUSH_ASKER_LOST_ACCESS",
  budget_spent: "PUSH_WITHOUT_BUDGET",
} as const satisfies Record<string, PlainAgentErrorCode>;

const REFUSALS = {
  session_stopped: "SESSION_STOPPED",
  no_repository: "PUSH_NOT_ALLOWED",
  target_refused: "PUSH_OTHER_REF",
  non_fast_forward: "PUSH_BRANCH_MOVED",
  not_a_commit: "PUSH_NO_COMMIT",
  no_push_credential: "NO_FORGE",
  push_failed: "PUSH_NOT_CHECKED",
  remote_rejected: "PUSH_REJECTED",
  // Without a narrower reason, the App may no longer be installed there.
  github_refused: "NO_FORGE",
  repository_not_allowed: "PUSH_NOT_ALLOWED",
  secret_check_unfinished: "PUSH_NOT_CHECKED",
  unrelated_history: "PUSH_UNRELATED",
} as const satisfies Partial<Record<PushRefusal, PlainAgentErrorCode>>;

const HOLDS = {
  internal_registry_address: "PUSH_HOLDS_REGISTRY_ADDRESS",
  secret_found: "PUSH_HOLDS_SECRET",
  scan_settings_changed: "PUSH_HOLDS_SCAN_SETTINGS",
} as const satisfies Partial<Record<PushRefusal, string>>;

/** A push that changes a workflow file, by the side that lacks `workflows`. */
function workflowsError(reasonCode: PushReasonCode): AgentError | null {
  switch (reasonCode) {
    case "workflows_off":
      return agentError("PUSH_WORKFLOWS_OFF");
    case "workflows_ceiling_off":
    case "workflows_both_off":
      return agentError("PUSH_WORKFLOWS_OFF", {
        who: "workspace_owner",
        where: "workspace_github",
      });
    case "workflows_permission_missing":
    case "workflows_refused":
      return agentError("APP_PERMISSION_MISSING");
    default:
      return null;
  }
}

/** What the agent is told of a push, or one branch of it, that did not go. */
export function pushErrorOf(
  outcome: Extract<PushOutcome, { state: "failed" }>,
): AgentError {
  const { refusal, reasonCode, files = [], said } = outcome;
  if (outcome.runStarting) {
    return agentError("PUSH_RUN_STARTING", { retryAfter: 60 });
  }
  if (outcome.settingsChanged) return agentError("PUSH_SETTINGS_CHANGED");
  if (outcome.neverMerges) return agentError("PUSH_NEVER_MERGES");
  if (outcome.unasked) return agentError("PUSH_MERGE_NOT_ASKED");
  if (reasonCode !== undefined) {
    if (reasonCode === "merge_off")
      return agentError("PUSH_HOLDS_PULL_REQUEST");
    return workflowsError(reasonCode) ?? gitHubRefusalError(reasonCode);
  }
  if (refusal in HOLDS) {
    return agentError(HOLDS[refusal as keyof typeof HOLDS], {
      fill: { files: files.join(", ") },
    });
  }
  return withOutsideText(
    agentError(REFUSALS[refusal as keyof typeof REFUSALS]),
    said,
    maskSecretShapes,
  );
}

/**
 * The one line git shows for it. GitHub's own words go with it: nothing else
 * in git's output says them.
 */
export const pushLineOf = ({ message, outside_text: said }: AgentError) =>
  said === undefined ? message : `${message} GitHub said: ${said}`;
