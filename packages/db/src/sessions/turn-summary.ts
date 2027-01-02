import {
  isCutOffTurnReason,
  knownSurface,
  type McpRefusal,
  type OwnAccountUnused,
  type TurnSummary,
  turnStatusSchema,
} from "@werft-ai/contracts";
import {
  EARLIER_POSTS_LABEL,
  publicStatus,
  type StandingFact,
  type StartPlace,
  type TurnRecord,
  turnNotices,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { type turns, users, workerLaunches } from "../schema.ts";
import { turnAnsweredUnsaved } from "./answered-cut-turn.ts";
import { cutRequestTrace } from "./cut-turn-trace.ts";
import { standingFactsOfTurn } from "./standing-facts.ts";
import {
  askedByOfTurn,
  mcpConnectedSinceTurn,
  mcpRefusalsOfTurn,
  ownAccountsUnusedOfTurn,
  workspaceToolsSkippedOfTurn,
} from "./turn-projections.ts";
import { turnContextOf, turnTimingOf } from "./turn-timing.ts";

export type TurnRead = {
  turn: typeof turns.$inferSelect;
  awaitingInput: boolean;
  creatorName: string | null;
  sourceDeletedAt: Date | null;
  /** When the worker that last took the turn was launched. */
  launchedAt: Date | null;
  /** Why it left the workspace's MCP servers unused; null when it did not. */
  toolsSkipped: NonNullable<TurnSummary["workspace_tools_skipped"]> | null;
  ownAccountsUnused: readonly OwnAccountUnused[] | null;
  mcpRefusals: readonly McpRefusal[] | null;
  /** The servers of those the person has connected their own account to since. */
  mcpConnectedSince: readonly string[] | null;
  /** What holds now of the notices about it. */
  facts: readonly StandingFact[];
  askedByUserId: string | null;
};

/** What a read of a turn takes from beside its row, its session joined. */
export const turnBeside = () => ({
  creatorName: users.displayName,
  launchedAt: workerLaunches.createdAt,
  toolsSkipped: workspaceToolsSkippedOfTurn,
  ownAccountsUnused: ownAccountsUnusedOfTurn,
  mcpRefusals: mcpRefusalsOfTurn,
  mcpConnectedSince: mcpConnectedSinceTurn(),
  facts: standingFactsOfTurn,
  askedByUserId: askedByOfTurn(),
});

// As stored: a kind or method this build does not know is shown, not dropped.
function requesterView(row: {
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: unknown;
}): TurnSummary["requester"] {
  if (!row.requesterKind || !row.requesterId) return null;
  const auth =
    row.requesterAuth !== null &&
    typeof row.requesterAuth === "object" &&
    !Array.isArray(row.requesterAuth)
      ? (row.requesterAuth as Record<string, unknown>)
      : null;
  const method = auth?.method;
  const carried = auth?.carried_from;
  return {
    kind: row.requesterKind,
    id: row.requesterId,
    auth_method: typeof method === "string" && method !== "" ? method : null,
    carried:
      carried !== null &&
      typeof carried === "object" &&
      !Array.isArray(carried),
    ...(Array.isArray(auth?.via) && auth.via.length > 0
      ? { by_agent: true as const }
      : {}),
  };
}

/** Where a Slack message started something, for naming its channel later. */
export function slackPlaceOf(
  agentId: string | null | undefined,
  message: { channel_id: string } | null | undefined,
): StartPlace | null {
  return agentId && message ? { agentId, channelId: message.channel_id } : null;
}

/**
 * Where the posts the platform carried along begin in a turn stored without
 * its person's length. The turn names those posts as sources beside its own,
 * which one whose person only typed the same words does not.
 */
function earlierPostsAt({
  message,
  slackMessage,
  sources,
}: typeof turns.$inferSelect): number | undefined {
  if ((sources?.direct.length ?? 0) <= (slackMessage === null ? 0 : 1))
    return undefined;
  // A line of a carried post is quoted, so the last one is the platform's.
  const at = message.lastIndexOf(`\n\n${EARLIER_POSTS_LABEL}\n`);
  return at === -1 ? undefined : at;
}

export async function summarizeTurn(
  db: Database,
  {
    turn: row,
    awaitingInput,
    creatorName,
    sourceDeletedAt,
    launchedAt,
    toolsSkipped,
    ownAccountsUnused,
    mcpRefusals,
    mcpConnectedSince,
    facts,
    askedByUserId,
  }: TurnRead,
  checkpointRevision: number | null,
  agentId: string | null,
): Promise<TurnRecord> {
  const cut = row.status === "failed" && isCutOffTurnReason(row.terminalReason);
  const reachedOutside = cut && (await cutRequestTrace(db, row)) !== null;
  const answerNotSaved = cut && (await turnAnsweredUnsaved(db, row));
  const status = turnStatusSchema.parse(
    publicStatus(row.status, awaitingInput),
  );
  // A reason an engine wrote may quote what the turn read.
  const terminal_reason = sourceDeletedAt === null ? row.terminalReason : null;
  // The service leaves them out for all but who asked for the turn.
  const refusals =
    mcpRefusals === null ? {} : { mcp_refusals: [...mcpRefusals] };
  const notices = turnNotices(
    {
      status,
      terminal_reason,
      mcp_refusals: (mcpRefusals ?? []).filter(
        ({ server }) => !mcpConnectedSince?.includes(server),
      ),
    },
    (fact) => facts.includes(fact),
  );
  return {
    agentId,
    askedByUserId,
    slackPlace: slackPlaceOf(agentId, row.slackMessage),
    slackBot:
      agentId && row.requesterKind === "slack_bot" && row.requesterId
        ? { agentId, userId: row.requesterId }
        : null,
    turn_id: String(row.sequence),
    session_id: row.sessionId,
    status,
    // Its instruction was deleted in Slack: withheld, not erased.
    // What the platform put under it for the agent is not its person's.
    message:
      sourceDeletedAt === null
        ? row.message.slice(0, row.ownMessageLength ?? earlierPostsAt(row))
        : "",
    source_deleted_at: sourceDeletedAt?.toISOString() ?? null,
    // One a newer build wrote reads as none.
    channel: knownSurface(row.channel),
    slack_permalink: row.slackMessage?.permalink ?? null,
    slack_channel: null,
    created_by:
      row.actorId === null || creatorName === null
        ? null
        : { user_id: row.actorId, display_name: creatorName },
    requester: requesterView(row),
    // Set by the service, which knows who may read the routine.
    routine: null,
    terminal_reason,
    error_code: sourceDeletedAt === null ? row.errorCode : null,
    prepended_turn_id:
      row.prependedTurn !== null && row.prependSkipReason === null
        ? String(row.prependedTurn)
        : null,
    ...(row.prependedTurn !== null && row.prependSkipReason === "retry"
      ? { runs_again_turn_id: String(row.prependedTurn) }
      : {}),
    ...(reachedOutside ? { may_have_reached_outside: true } : {}),
    ...(answerNotSaved ? { answer_not_saved: true as const } : {}),
    checkpoint_revision: checkpointRevision,
    created_at: row.createdAt.toISOString(),
    started_at: row.startedAt?.toISOString() ?? null,
    ended_at: row.endedAt?.toISOString() ?? null,
    context: turnContextOf(row.resultJson),
    timing: turnTimingOf(row, launchedAt),
    ...(toolsSkipped === null ? {} : { workspace_tools_skipped: toolsSkipped }),
    ...(ownAccountsUnused === null
      ? {}
      : { own_accounts_unused: [...ownAccountsUnused] }),
    ...refusals,
    ...(notices.length > 0 && { notices }),
  };
}
