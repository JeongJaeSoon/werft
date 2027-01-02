import { type GitHubRefusal, githubRefusalStatus } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  SHARED_TOOLS_ERRORS,
  type SharedToolsRefusal,
} from "../access-control/index.ts";
import { gitHubRefusalError } from "../action/index.ts";
import { WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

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

/**
 * Why the attempt may not clone or fetch for the channel its session is in;
 * null when it may.
 */
export type ConnectedToolsRefusal = (attempt: {
  sessionId: string;
  attemptId: string;
}) => Promise<SharedToolsRefusal | null>;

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
