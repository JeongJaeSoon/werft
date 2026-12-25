import type {
  ConversationRouteEffect,
  ConversationTaskEffect,
  SlackNoticeMessage,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import type { StoppedScope } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { fromSessions } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// Binding `b` (its install `bi`) is one an emergency stop of outbox row
// `row`'s channel covers: its agent's in the channel in any install of the
// row's Slack team, as one stop covers them all; a revoked one only while it
// holds a stop, which outlives its binding.
export const stopCovers = (row: SQL) => sql`(
  b.external_surface_id = ${row}.channel_id
  AND (b.revoked_at IS NULL OR b.emergency_stopped_at IS NOT NULL)
  AND b.agent_id = ${row}.agent_id
  AND coalesce(bi.team_id, bi.id::text) = (
    SELECT coalesce(ri.team_id, ri.id::text) FROM slack_installations ri
    WHERE ri.id = ${row}.installation_id))`;

// Outbox row `row` is what a conversation turn no longer says: its answer, or
// a line about it, of a since deleted agent (the delete leaves the install as
// it was), or of a turn an emergency stop gave up. A row written beside the
// stop, which its cancel could not see, is found here before it is sent.
export const ofSilencedTurn = (row: SQL) => sql`(
  ${row}.conversation_turn_id IS NOT NULL AND (EXISTS (
    SELECT 1 FROM agents da
    WHERE da.id = ${row}.agent_id AND da.deleted_at IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM conversation_turns gt
    WHERE gt.id = ${row}.conversation_turn_id AND gt.given_up_at IS NOT NULL)))`;

const STOPPED_LINE = {
  agent: "taskAgentStopped",
  workspace: "taskWorkspaceStopped",
  channel: "taskChannelStopped",
} as const satisfies Record<StoppedScope, SlackNoticeMessage>;

/**
 * What a mention's thread is told of a task that did not start, or of a
 * message not handed to one, once a stop of `stoppedBy` met it first; null
 * for no stop, or an effect that says nothing or did happen.
 */
export const stoppedTaskLine = (
  effect: ConversationTaskEffect | ConversationRouteEffect,
  stoppedBy: StoppedScope | null,
): SlackNoticeMessage | null =>
  stoppedBy !== null && (effect === "refused" || effect === "failed")
    ? STOPPED_LINE[stoppedBy]
    : null;

// The session's Slack channels (one of its threads', or its parent
// conversation's) joined to `b`, a binding that holds a stop there.
const stoppedChannelOf = (
  sessionId: string,
) => sql`-- Revoked or not: a stop holds until a save turns the channel on,
        -- whatever became of the binding it marked.
        JOIN surface_bindings b
          ON b.emergency_stopped_at IS NOT NULL
        WHERE s.id = ${sessionId}::uuid
          AND (
            -- A thread's channel through any install of its Slack team: one
            -- stop covers them all, so a revoked install's link is held too.
            EXISTS (
              SELECT 1 FROM session_links l
              JOIN slack_installations li ON li.id = l.installation_id
              JOIN slack_installations bi ON bi.id = b.installation_id
              WHERE l.session_id = s.id
                AND coalesce(li.team_id, li.id::text)
                  = coalesce(bi.team_id, bi.id::text)
                AND l.channel_id = b.external_surface_id
                AND l.agent_id = b.agent_id)
            OR EXISTS (
              SELECT 1 FROM conversations c
              WHERE c.id = s.parent_conversation_id
                AND c.agent_id = b.agent_id
                AND c.channel_id = b.external_surface_id
                AND c.team_id = (SELECT i.team_id FROM slack_installations i WHERE i.id = b.installation_id))
          )`;

/**
 * Whether an emergency stop holds the session: one of its whole workspace,
 * one of its agent as a whole, or one in a Slack channel it works in (one of
 * its threads, or its parent conversation's channel). It stays paused until
 * that is turned on again.
 */
export async function emergencyStopHolds(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ held: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (
        SELECT 1 ${fromSessions("s")}
        ${stoppedChannelOf(sessionId)}
      ) OR EXISTS (
        SELECT 1 ${fromSessions("s")}
        JOIN agent_releases r ON r.id = s.agent_release_id
        JOIN agents a ON a.id = r.agent_id
        WHERE s.id = ${sessionId}::uuid
          AND a.emergency_stopped_at IS NOT NULL
      ) OR EXISTS (
        SELECT 1 ${fromSessions("s")}
        WHERE s.id = ${sessionId}::uuid
          AND ${workspaceStoppedOf(sql`s.workspace_id`)}
      ) AS held`),
  );
  return row?.held === true;
}

/**
 * The binding whose stop holds a channel the session works in, a live one
 * first: whom to ask to turn it on. Null when no stop holds it.
 */
export async function emergencyStopBindingOf(
  db: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT b.id::text AS id ${fromSessions("s")}
        ${stoppedChannelOf(sessionId)}
      ORDER BY b.revoked_at IS NOT NULL, b.id
      LIMIT 1`),
  );
  return row?.id ?? null;
}

/**
 * Whether the agent of `releaseId` is emergency-stopped in `channelId`,
 * read with the channel's binding held: the stop holds it while it stops
 * the channel's work, so work begun here either waits for the stop and
 * sees it, or is done first and is found by it.
 */
export async function channelEmergencyStopped(
  tx: Database,
  input: { releaseId: string; teamId: string; channelId: string },
): Promise<boolean> {
  const rows = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT b.emergency_stopped_at IS NOT NULL AS stopped
      FROM surface_bindings b
      JOIN agent_releases r ON r.agent_id = b.agent_id
      JOIN slack_installations i ON i.id = b.installation_id
      WHERE r.id = ${input.releaseId}
        AND i.team_id = ${input.teamId}
        AND b.external_surface_id = ${input.channelId}
        AND (b.revoked_at IS NULL OR b.emergency_stopped_at IS NOT NULL)
      ORDER BY b.id
      FOR SHARE OF b`),
  );
  return rows.some((row) => row.stopped);
}
/**
 * Takes the bindings of the session's agent in `channelId`, before the
 * session's row is taken. The M1 gate reads those bindings with the session
 * held, and an emergency stop takes them before the session: taken here
 * first, in the stop's order, the two never wait on each other in a cycle.
 */
export async function lockChannelBindingsBeforeSession(
  tx: Database,
  input: { sessionId: string; channelId: string },
): Promise<void> {
  await tx.execute(sql`
            SELECT 1 FROM surface_bindings b
            WHERE b.agent_id = (
                SELECT r.agent_id ${fromSessions("s")}
                JOIN agent_releases r ON r.id = s.agent_release_id
                WHERE s.id = ${input.sessionId}::uuid)
              AND b.surface = 'slack'
              AND b.external_surface_id = ${input.channelId}
            ORDER BY b.id
            FOR SHARE OF b`);
}
