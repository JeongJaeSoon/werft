import {
  ACTION_REFUSAL_CODES,
  type ActionRefusal,
  type ActionRefusalCode,
  type GitHubMcpTool,
  githubMcpRefusalSpec,
  githubRefusalBy,
  isRecord,
} from "@werft-ai/contracts";
import type { SessionServiceError } from "../access-control/index.ts";

/**
 * A refusal of a code the tool lists, with the `by` and `retryable` it fixes.
 * `github_refused` holds both GitHub's and Werft's: its reason says whose.
 */
export function refusalOf(
  tool: GitHubMcpTool,
  code: ActionRefusalCode,
  details?: Record<string, unknown>,
): ActionRefusal {
  const fixed = githubMcpRefusalSpec(tool, code) ?? ACTION_REFUSAL_CODES[code];
  return {
    code,
    by:
      code === "github_refused"
        ? githubRefusalBy(details?.reason_code)
        : fixed.by,
    retryable: fixed.retryable,
    ...(details === undefined || Object.keys(details).length === 0
      ? {}
      : { details }),
  };
}

export function refusalFromServiceError(
  tool: GitHubMcpTool,
  error: SessionServiceError,
): ActionRefusal {
  const raw = isRecord(error.details) ? error.details : {};
  const { refusal: serviceRefusal, ...rest } = raw;
  const listed = [serviceRefusal, raw.reason_code, error.code.toLowerCase()];
  for (const code of listed) {
    if (githubMcpRefusalSpec(tool, code) !== null) {
      return refusalOf(tool, code as ActionRefusalCode, rest);
    }
  }
  return {
    code: error.code.toLowerCase(),
    by: "platform",
    retryable: false,
    ...(Object.keys(rest).length === 0 ? {} : { details: rest }),
  };
}
