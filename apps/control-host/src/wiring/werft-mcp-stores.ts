import {
  createPostgresLookAroundProposals,
  createPostgresWerftStatusStore,
  type Database,
  lookAroundTaskSeen,
  sessionResponseLanguage,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubConversationReadGate,
  lookAroundTargetReader,
} from "@werft-ai/platform";
import type { WerftMcpPartDeps } from "../api/routes/extensions/builtin/werft-mcp.ts";
import type { createInstallationConfigSource } from "./installation-config.ts";

/** How long one read of a look-around target may take before it is unknown. */
export const LOOK_AROUND_TARGET_READ_MS = 5_000;

/** A look-around target read again with the agent's own read-only token. */
export function wireLookAroundTargetReader(
  db: Database,
  github: Pick<GitHubConversationReadGate, "conversationRead">,
) {
  return lookAroundTargetReader({
    github,
    taskSeen: (workspaceId, agentId, taskId) =>
      lookAroundTaskSeen(db, workspaceId, agentId, taskId),
    timeoutMs: LOOK_AROUND_TARGET_READ_MS,
  });
}

/** What the built-in `werft` server's parts read from the database. */
export function werftMcpStores(
  db: Database,
  config: Pick<ReturnType<typeof createInstallationConfigSource>, "get">,
  github: Pick<GitHubConversationReadGate, "conversationRead">,
  logger: StructuredLogger,
): Omit<WerftMcpPartDeps, "authorization"> {
  return {
    statusStore: createPostgresWerftStatusStore(db),
    responseLanguageOf: (sessionId) => sessionResponseLanguage(db, sessionId),
    // How long a proposal opened now stays open, read as each one opens.
    lookAroundProposals: createPostgresLookAroundProposals(db, {
      openForMs: async () =>
        (await config.get("task_proposal_open_sec")) * 1000,
    }),
    lookAroundTargets: wireLookAroundTargetReader(db, github),
    logger,
  };
}
