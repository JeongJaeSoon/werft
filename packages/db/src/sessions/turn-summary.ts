import {
  knownSurface,
  type TurnSummary,
  turnStatusSchema,
  type WorkspaceToolsSkippedReason,
} from "@werft-ai/contracts";
import {
  publicStatus,
  type StartPlace,
  type TurnRecord,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns, users, workerLaunches } from "../schema.ts";
import { actionableOfTurn } from "./pending-status.ts";
import { workspaceToolsSkippedOfListedTurn } from "./turn-projections.ts";
import { turnContextOf, turnTimingOf } from "./turn-timing.ts";

export type TurnRead = {
  turn: typeof turns.$inferSelect;
  awaitingInput: boolean;
  creatorName: string | null;
  sourceDeletedAt: Date | null;
  /** When the worker that last took the turn was launched. */
  launchedAt: Date | null;
  workspaceToolsSkipped: WorkspaceToolsSkippedReason | null;
};

/** Reads turns, each with whether it is waiting on a person, in one statement. */
export const selectTurnReads = (
  db: Database,
  sourceDeletedAt: SQL<Date | null>,
) =>
  db
    .select({
      turn: turns,
      awaitingInput: sql<boolean>`exists (${actionableOfTurn(db)})`,
      creatorName: users.displayName,
      sourceDeletedAt,
      launchedAt: workerLaunches.createdAt,
      workspaceToolsSkipped: workspaceToolsSkippedOfListedTurn,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(users, eq(users.id, turns.actorId))
    .leftJoin(attempts, eq(attempts.id, turns.attemptId))
    .leftJoin(
      workerLaunches,
      eq(workerLaunches.executionId, attempts.executionId),
    );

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
  };
}

/** Where a Slack message started something, for naming its channel later. */
export function slackPlaceOf(
  agentId: string | null | undefined,
  message: { channel_id: string } | null | undefined,
): StartPlace | null {
  return agentId && message ? { agentId, channelId: message.channel_id } : null;
}

export function summarizeTurn(
  {
    turn: row,
    awaitingInput,
    creatorName,
    sourceDeletedAt,
    launchedAt,
    workspaceToolsSkipped,
  }: TurnRead,
  checkpointRevision: number | null,
  agentId: string | null,
): TurnRecord {
  return {
    slackPlace: slackPlaceOf(agentId, row.slackMessage),
    turn_id: String(row.sequence),
    session_id: row.sessionId,
    status: turnStatusSchema.parse(publicStatus(row.status, awaitingInput)),
    // Its instruction was deleted in Slack: withheld, not erased.
    message: sourceDeletedAt === null ? row.message : "",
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
    // A reason an engine wrote may quote what the turn read.
    terminal_reason: sourceDeletedAt === null ? row.terminalReason : null,
    ...(workspaceToolsSkipped === null
      ? {}
      : { workspace_tools_skipped: workspaceToolsSkipped }),
    prepended_turn_id:
      row.prependedTurn !== null && row.prependSkipReason === null
        ? String(row.prependedTurn)
        : null,
    checkpoint_revision: checkpointRevision,
    created_at: row.createdAt.toISOString(),
    started_at: row.startedAt?.toISOString() ?? null,
    ended_at: row.endedAt?.toISOString() ?? null,
    context: turnContextOf(row.resultJson),
    timing: turnTimingOf(row, launchedAt),
  };
}
