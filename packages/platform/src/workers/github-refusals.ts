import { type GitHubRefusal, githubRefusalStatus } from "@werft-ai/contracts";
import {
  SHARED_TOOLS_HINTS,
  type SharedToolsRefusal,
} from "../access-control/index.ts";
import { WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

export function githubRefused(
  reason: GitHubRefusal | SharedToolsRefusal,
  message = `GitHub work refused: ${reason}`,
): never {
  throw new WorkerGatewayError(
    githubRefusalStatus(reason),
    "GITHUB_REFUSED",
    message,
    false,
    undefined,
    reason,
  );
}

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
  if (refused !== null) githubRefused(refused, SHARED_TOOLS_HINTS[refused]);
}
