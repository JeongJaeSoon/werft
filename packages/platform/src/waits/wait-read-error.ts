import {
  type AgentError,
  type AgentPlace,
  agentError,
} from "@werft-ai/contracts/agent-error";
import {
  SHARED_TOOLS_ERRORS,
  SharedToolsError,
} from "../access-control/index.ts";
import { switchOffError, toolErrorOf } from "../action/index.ts";
import {
  GitHubCallError,
  GitHubGateError,
} from "../github/ports/github-gate.ts";

/** What a failed read of GitHub for a wait is told as; null for a fault of ours. */
export function waitReadError(
  error: unknown,
  place: AgentPlace,
): AgentError | null {
  if (error instanceof SharedToolsError) {
    return agentError(SHARED_TOOLS_ERRORS[error.refused]);
  }
  if (error instanceof GitHubGateError) {
    // The one feature a wait reads GitHub with.
    if (error.reasonCode === "feature_off") {
      return switchOffError("workflows", "agent", place);
    }
    if (error.reasonCode === "over_workspace_ceiling") {
      return switchOffError("workflows", "ceiling", place);
    }
  }
  if (error instanceof GitHubCallError) {
    // GitHub answers the checks of a commit it does not hold with 422.
    if (error.status === 404 || error.status === 422) {
      return agentError("NOT_FOUND", {
        fill: { what: "commit or pull request like that in the repository" },
      });
    }
  }
  return toolErrorOf(error, place);
}
