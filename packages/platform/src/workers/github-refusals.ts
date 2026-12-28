import {
  type GitHubPackagesRefusal,
  type GitHubRefusal,
  githubRefusalStatus,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  SHARED_TOOLS_ERRORS,
  type SharedToolsRefusal,
} from "../access-control/index.ts";
import { gitHubRefusalError } from "../action/index.ts";
import {
  WorkerGatewayError,
  type WorkerGatewayStatus,
} from "./worker-gateway-heartbeat.ts";

export function githubRefused(
  reason: GitHubRefusal | SharedToolsRefusal,
  message = `GitHub work refused: ${reason}`,
): never {
  throw new WorkerGatewayError(
    githubRefusalStatus(reason),
    "GITHUB_REFUSED",
    message,
    undefined,
    reason,
  ).tells(
    reason in SHARED_TOOLS_ERRORS
      ? agentError(SHARED_TOOLS_ERRORS[reason as SharedToolsRefusal])
      : gitHubRefusalError(reason),
  );
}

const PACKAGES_WHY = {
  token_not_configured: "the workspace has no token for it",
  token_expired: "the workspace's token for it has expired",
  path_not_recognized: "which package this path reads could not be told",
  package_not_allowed: "this package is not on the workspace's allowed list",
} as const satisfies Record<GitHubPackagesRefusal, string>;

/** A GitHub package the workspace's token is not lent for. */
export const gitHubPackageRefused = (
  reason: GitHubPackagesRefusal,
  receiptId: string | null,
): WorkerGatewayError =>
  new WorkerGatewayError(
    API_ERROR_DEFINITIONS.FORBIDDEN.status as WorkerGatewayStatus,
    "FORBIDDEN",
    `GitHub Packages request refused: ${reason}`,
    receiptId ?? undefined,
    reason,
  ).tells(
    agentError("GITHUB_PACKAGE_REFUSED", {
      fill: { why: PACKAGES_WHY[reason] },
      next: reason === "path_not_recognized" ? "fix_call" : "ask_person",
      id: receiptId,
    }),
  );

/**
 * Why the attempt may not clone, fetch or read GitHub's packages for the
 * channel its session is in; null when it may.
 */
export type ConnectedToolsRefusal = (
  attempt: { sessionId: string; attemptId: string },
  asks: "repository" | "packages",
) => Promise<SharedToolsRefusal | null>;

/** Refuses GitHub's credential where the session's channel keeps it off. */
export async function requireConnectedTools(
  refusalOf: ConnectedToolsRefusal | undefined,
  ...asked: Parameters<ConnectedToolsRefusal>
): Promise<void> {
  const refused = (await refusalOf?.(...asked)) ?? null;
  if (refused !== null) {
    githubRefused(refused, agentError(SHARED_TOOLS_ERRORS[refused]).message);
  }
}
