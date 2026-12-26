import {
  type ConversationRouteEffect,
  type ConversationTaskEffect,
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  TURN_EMERGENCY_STOPPED_REASON,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  SURFACE_OUTBOX_KIND_TABLE,
  SURFACE_OUTBOX_KIND_VALUES,
  SURFACE_OUTBOX_UNDER_STOP,
  type SurfaceOutboxKind,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import type { StoppedScope } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { fromSessions, sessionHiddenByAdmin } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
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

/** Which stops: one of the row's channel, or one of its agent or workspace. */
export type StopReach = "channel" | "agent_or_workspace";

const kindsWhere = (test: (kind: SurfaceOutboxKind) => boolean) =>
  sqlLiterals(SURFACE_OUTBOX_KIND_VALUES.filter(test));

const STANDS = kindsWhere(
  (kind) => SURFACE_OUTBOX_UNDER_STOP[kind] === "edits",
);
const GOES = kindsWhere((kind) => SURFACE_OUTBOX_UNDER_STOP[kind] === "goes");
const WERFT_LINES = kindsWhere(
  (kind) => SURFACE_OUTBOX_KIND_TABLE[kind].look === "notice",
);

// Row `row` updates a message Slack holds, or is being given: its own updates
// share its key, and an edit of a single line has that line's own.
const editsStanding = (row: SQL) => sql`(EXISTS (
    SELECT 1 FROM slack_outbox up
    WHERE up.installation_id = ${row}.installation_id
      AND up.progress_key = ${row}.progress_key AND up.id <> ${row}.id
      AND (up.status = 'sending' OR (up.status = 'sent' AND up.slack_ts IS NOT NULL))
  ) OR EXISTS (
    SELECT 1 FROM slack_outbox up
    WHERE up.dedupe_key = ${row}.progress_key
      AND (up.status = 'sending' OR (up.status = 'sent' AND up.slack_ts IS NOT NULL))))`;

// The mark counts on a line of Werft's own alone (surfaceOutboxLook).
const letThrough = (row: SQL) => sql`(
  ${row}.body ->> 'under_stop' IS NOT NULL
  AND (${row}.kind IN (${WERFT_LINES}) OR ${row}.body ->> 'look' IS NOT DISTINCT FROM 'notice'))`;

/**
 * Whether outbox row `row` ends under a stop that reaches it so, whether or
 * not one holds now: the one reading of SURFACE_OUTBOX_UNDER_STOP every
 * statement of a stop, a send and a turn-on shares.
 */
export const endsUnder = (reach: StopReach, row: SQL) => sql`(
  ${row}.kind NOT IN (${GOES})
  AND NOT (${row}.kind IN (${STANDS}) AND ${editsStanding(row)})
  ${reach === "channel" ? sql`` : sql`AND NOT ${letThrough(row)}`})`;

const channelStopOver = (row: SQL) => sql`EXISTS (
  SELECT 1 FROM surface_bindings b
  JOIN slack_installations bi ON bi.id = b.installation_id
  WHERE ${stopCovers(row)} AND b.emergency_stopped_at IS NOT NULL)`;

const agentOrWorkspaceStopOver = (row: SQL) => sql`(
  ${workspaceStoppedOf(sql`${row}.workspace_id`)} OR EXISTS (
    SELECT 1 FROM agents sa
    WHERE sa.id = ${row}.agent_id AND sa.emergency_stopped_at IS NOT NULL))`;

/** Whether any emergency stop holds over `row`'s channel, agent or workspace. */
const stopOver = (row: SQL) =>
  sql`(${channelStopOver(row)} OR ${agentOrWorkspaceStopOver(row)})`;

/** Whether a stop that holds now ends outbox row `row`. */
export const endedByStop = (row: SQL) => sql`(
  (${channelStopOver(row)} AND ${endsUnder("channel", row)})
  OR (${agentOrWorkspaceStopOver(row)} AND ${endsUnder("agent_or_workspace", row)}))`;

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

/**
 * Whether the thread is still to be told that a stop cancelled what `turnId`
 * asked for: one line a thread, however many of its requests the stop met and
 * however many stops came before the line went. Held to the end of the
 * transaction, so two requests of a thread judge it in turn.
 */
export async function threadOwedStopLine(
  tx: Database,
  turnId: ConversationTurnId,
  thread: {
    agentId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
  },
): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
    'stop_line:' || ${thread.agentId.toLowerCase()} || ':' || ${thread.installationId.toLowerCase()}
      || ':' || ${thread.channelId} || ':' || ${thread.threadTs}, 0))`);
  const told = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM slack_outbox o
      WHERE o.kind = 'emergency_stop_notice'
        AND NOT ${ofChannelStop("o")}
        AND o.agent_id = ${thread.agentId}::uuid
        AND o.installation_id = ${thread.installationId}::uuid
        AND o.channel_id = ${thread.channelId}
        AND o.thread_ts = ${thread.threadTs}
        AND (o.status = 'pending' OR (o.status <> 'failed'
          AND o.created_at >= (SELECT t.given_up_at FROM conversation_turns t
            WHERE t.id = ${turnId}::uuid)))
      LIMIT 1`),
  );
  return told.length === 0;
}

// Outbox row `row`, an 'emergency_stop_notice', is the channel's one line of
// its own stop (enqueueEmergencyStopNotice), not a cancelled request's.
const ofChannelStop = (row: string) =>
  sql`${sql.raw(row)}.dedupe_key LIKE 'emergency-stop:%'`;

/**
 * What the emergency stops make of the line outbox row `id` is, one that says
 * a stop stopped something, as its send begins: it goes as it was written
 * while any stop still covers it. Once all of them have ended, a channel's own
 * line is not sent, and a cancelled request's thread is told it can ask again:
 * `text`. For any other row, before it is locked, the bindings of its channel
 * are held in id order as a stop of the channel takes them, so one under way
 * is waited for; what a stop makes of the row is read with it locked
 * (`stopAtSend`).
 */
export async function stopLineAtSend(
  tx: Database,
  id: string,
): Promise<{ ends: boolean; text?: string }> {
  const [notice] = rowsOf<{
    held: boolean;
    of_channel: boolean;
    locale: UserLocale | null;
  }>(
    await tx.execute(sql`
      SELECT ${ofChannelStop("o")} AS of_channel, o.body ->> 'locale' AS locale,
        ${stopOver(sql.raw("o"))} AS held
      FROM slack_outbox o
      WHERE o.id = ${id}::uuid AND o.kind = 'emergency_stop_notice'`),
  );
  if (notice !== undefined) {
    if (notice.held) return { ends: false };
    if (notice.of_channel) return { ends: true };
    const messages =
      SLACK_NOTICE_MESSAGES[notice.locale ?? DEFAULT_USER_LOCALE];
    return { ends: false, text: messages.taskStopOver };
  }
  await tx.execute(sql`
    SELECT 1
    FROM slack_outbox o
    CROSS JOIN surface_bindings b
    JOIN slack_installations bi ON bi.id = b.installation_id
    WHERE o.id = ${id}::uuid AND ${stopCovers(sql.raw("o"))}
    ORDER BY b.id
    FOR SHARE OF b`);
  return { ends: false };
}

/**
 * The stops over outbox row `id`, which the caller holds locked: whether one
 * holds, and whether it ends the row. Read by a statement of its own after the
 * lock and with neither the agent's row nor the workspace's held: every stop
 * writes those before it takes its rows here, so a stop that got to this row
 * first has committed and is read, and one that has not waits for this send
 * and marks it. A send so never waits on an agent's row, which a stop takes
 * after sessions and a turn's start holds.
 */
export async function stopAtSend(
  tx: Database,
  id: string,
): Promise<{ held: boolean; ends: boolean }> {
  const [row] = rowsOf<{ held: boolean; ends: boolean }>(
    await tx.execute(sql`
      SELECT ${stopOver(sql.raw("o"))} AS held,
        ${endedByStop(sql.raw("o"))} AS ends
      FROM slack_outbox o WHERE o.id = ${id}::uuid`),
  );
  return row ?? { held: false, ends: false };
}

/**
 * Whether outbox row `id`, about to be put back for a retry, ends instead: a
 * stop marked it or holds over it, and it never goes out once the stop is
 * over. The row is locked first, so a stop marking it waits for this: a retry
 * put back before the mark is cancelled as the stop is ended.
 */
export async function stopEndsRetry(
  tx: Database,
  id: string,
): Promise<boolean> {
  await tx.execute(
    sql`SELECT 1 FROM slack_outbox WHERE id = ${id}::uuid FOR UPDATE`,
  );
  const ends = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM slack_outbox o
      WHERE o.id = ${id}::uuid AND o.kind <> 'emergency_stop_notice'
        AND (o.error_code = ${TURN_EMERGENCY_STOPPED_REASON}
          OR ${endedByStop(sql.raw("o"))})`),
  );
  return ends.length > 0;
}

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
 * Whether nothing goes into the session or out of it for now: an emergency
 * stop holds it, or an admin hid it.
 */
export async function sessionHeld(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ hidden: boolean }>(
    await tx.execute(
      sql`SELECT ${sessionHiddenByAdmin(sql`${sessionId}::uuid`)} AS hidden`,
    ),
  );
  return row?.hidden === true || (await emergencyStopHolds(tx, sessionId));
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
