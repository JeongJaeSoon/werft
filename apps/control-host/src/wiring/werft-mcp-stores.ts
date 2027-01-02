import {
  createPostgresLookAroundProposals,
  type Database,
  lookAroundTaskSeen,
  workspaceGitHubApps,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createWerftMcpServer,
  type GitHubConversationReadGate,
  lookAroundChangeReader,
  lookAroundTargetReader,
  onPersonsClock,
  waitEndTextIn,
  waitReadError,
  waitTimeText,
} from "@werft-ai/platform";
import {
  type WerftMcpPartDeps,
  werftMcpParts,
} from "../api/routes/extensions/builtin/werft-mcp.ts";
import type { createInstallationConfigSource } from "./installation-config.ts";
import type { wireSlackFiles } from "./session-files.ts";
import {
  type SlackTimeZoneDeps,
  turnClockNotes,
  waitAskerTimeZoneOf,
} from "./slack-time-zone.ts";
import { waitReaderOf } from "./waits.ts";
import { wireWerftMcpStores } from "./werft-mcp.ts";
import { wireDocumentPlaces } from "./workspace-mcp.ts";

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
  reads: SlackTimeZoneDeps & {
    logger: StructuredLogger;
    consoleOrigin: string | null;
    access: Pick<WerftMcpPartDeps, "authorization"> & {
      channelMembers: NonNullable<Parameters<typeof wireWerftMcpStores>[2]>;
    } & Parameters<typeof wireDocumentPlaces>[1];
    workspaceMcp: Parameters<typeof wireDocumentPlaces>[2];
    webPages: WerftMcpPartDeps["webPages"];
  },
  config: Pick<ReturnType<typeof createInstallationConfigSource>, "get">,
  github: Pick<GitHubConversationReadGate, "conversationRead"> &
    Parameters<typeof waitReaderOf>[1],
  tools: Parameters<typeof waitReaderOf>[2],
  sharing: WerftMcpPartDeps["channels"]["sharing"],
  files: ReturnType<typeof wireSlackFiles>["tool"],
): WerftMcpPartDeps {
  const { access, consoleOrigin, db, logger } = reads;
  const waitTimeZoneOf = waitAskerTimeZoneOf(reads);
  return {
    ...files,
    consoleOrigin,
    authorization: access.authorization,
    channels: { sharing },
    ...wireWerftMcpStores(db, consoleOrigin, access.channelMembers),
    documentPlaces: wireDocumentPlaces(db, access, reads.workspaceMcp, tools),
    waitReader: waitReaderOf(db, github, tools),
    waitEndTextOf: waitEndTextIn(waitTimeZoneOf),
    waitTimeZoneOf,
    timeZoneOfCall: turnClockNotes(reads).zoneOfSessionCall,
    waitTimeTextOf: waitTimeText,
    waitReadErrorOf: (error) => waitReadError(error, { consoleOrigin }),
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
    webPages: reads.webPages,
    logger,
  };
}

/**
 * The built-in `werft` MCP server every session has: what it serves is its
 * parts', and a claim trusts exactly the tools they name.
 */
export function wireWerftMcpServer(
  version: string,
  more: ReturnType<typeof werftMcpParts>,
  ...stores: Parameters<typeof werftMcpStores>
) {
  const own = werftMcpStores(...stores);
  const parts = werftMcpParts({ version }, own).concat(
    more.map(({ tools = [], ...part }) => ({
      ...part,
      tools: tools.map((tool) => onPersonsClock(tool, own.timeZoneOfCall)),
    })),
  );
  const onInternalError = werftMcpFaultLog(stores[0].logger);
  return {
    parts,
    handle: createWerftMcpServer({ parts, version, onInternalError }),
  };
}

/** Logs a failed call, without its message: that can carry what a part read. */
const werftMcpFaultLog =
  (
    logger: Pick<StructuredLogger, "error">,
  ): NonNullable<
    Parameters<typeof createWerftMcpServer>[0]["onInternalError"]
  > =>
  (error, { method, name, call }) =>
    logger.error("Werft MCP call failed", {
      session_id: call.sessionId,
      mcp_call_id: call.requestId,
      method,
      name,
      error: error instanceof Error ? error.name : "error",
    });
