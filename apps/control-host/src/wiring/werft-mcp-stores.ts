import {
  createPostgresLookAroundProposals,
  type Database,
  lookAroundTaskSeen,
  workspaceGitHubApps,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubConversationReadGate,
  lookAroundChangeReader,
  lookAroundTargetReader,
  waitEndTextIn,
} from "@werft-ai/platform";
import type { WerftMcpPartDeps } from "../api/routes/extensions/builtin/werft-mcp.ts";
import type { createInstallationConfigSource } from "./installation-config.ts";
import {
  type SlackTimeZoneDeps,
  waitAskerTimeZoneOf,
} from "./slack-time-zone.ts";
import { waitReaderOf } from "./waits.ts";
import { wireWerftMcpStores } from "./werft-mcp.ts";

/** How long one read of a look-around target may take before it is unknown. */
const LOOK_AROUND_TARGET_READ_MS = 5_000;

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

/** What the built-in `werft` server's parts read, and who allows a call. */
export function werftMcpStores(
  reads: SlackTimeZoneDeps &
    Pick<WerftMcpPartDeps, "fileSender"> & {
      logger: StructuredLogger;
      access: Pick<WerftMcpPartDeps, "authorization">;
    },
  config: Pick<ReturnType<typeof createInstallationConfigSource>, "get">,
  github: Pick<GitHubConversationReadGate, "conversationRead"> &
    Parameters<typeof waitReaderOf>[1],
): WerftMcpPartDeps {
  const { access, db, fileSender, logger } = reads;
  return {
    authorization: access.authorization,
    ...(fileSender === undefined ? {} : { fileSender }),
    ...wireWerftMcpStores(db),
    waitReader: waitReaderOf(db, github),
    waitEndTextOf: waitEndTextIn(waitAskerTimeZoneOf(reads)),
    // How long a proposal opened now stays open, read as each one opens.
    lookAroundProposals: createPostgresLookAroundProposals(db, {
      openForMs: async () =>
        (await config.get("task_proposal_open_sec")) * 1000,
    }),
    lookAroundTargets: wireLookAroundTargetReader(db, github),
    lookAroundChanges: lookAroundChangeReader({
      github,
      apps: (workspaceId) => workspaceGitHubApps(db, workspaceId),
      timeoutMs: LOOK_AROUND_TARGET_READ_MS,
    }),
    logger,
  };
}
