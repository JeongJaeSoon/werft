import {
  CUT_OFF_TURN_REASONS,
  SLACK_FEATURES,
  type SlackStatusEmoji,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { leftItsThread, topicIdHidden } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { WAIT_KIND_OF_AW } from "../schema-shared.ts";
import {
  backgroundMark,
  closedReasonMark,
  expression,
  fromSessions,
  leftJoinSession,
  personStopMark,
  sessionAlias,
  sessionClosed,
  sessionHiddenByAdmin,
  sessionHoldMark,
  sessionNeedsInput,
  unfinishedTurnMark,
  workEndMark,
  worksInBackground,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { stoppedInChannel } from "./emergency-stop-hold.ts";
import { callsTurnedOff } from "./shared-channel-sql.ts";
import { slackAppCanSql } from "./slack-app-features.ts";

// The one emoji on a message that asked for work: what it should be is read
// from where the work stands now, never from the events that led there, so a
// late or repeated send cannot leave an older one behind.

/** An emoji to put on, or `none` for a message that should hold none. */
export type SlackRequestMarkWanted = SlackStatusEmoji | "none";

export type SlackRequestMarkDue = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  channelId: string;
  ts: string;
  askTs: string;
  wanted: SlackRequestMarkWanted;
  /** Slack holds just the wanted emoji already. */
  current: boolean;
  /** The agent's emoji Slack may hold on the message. */
  placed: SlackStatusEmoji[];
  tries: number;
  /** The work it was asked for is over: what goes on now stays. */
  final: boolean;
};

/**
 * Has the message that asked `askTs` show where its work stands from here on:
 * the message itself, or the one an emoji was put on.
 */
export async function openSlackRequestMark(
  tx: Database,
  ask: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    channelId: string;
    askTs: string;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO slack_request_marks AS m (
      workspace_id, agent_id, installation_id, team_id, channel_id, ts, ask_ts)
    SELECT ${ask.workspaceId}::uuid, a.agent_id, i.id, i.team_id,
      ${ask.channelId},
      COALESCE((SELECT x.post_ts FROM slack_emoji_asks x
        WHERE x.agent_id = ${ask.agentId}::uuid AND x.team_id = ${ask.teamId}
          AND x.channel_id = ${ask.channelId} AND x.ts = ${ask.askTs}
        LIMIT 1), ${ask.askTs}::text), ${ask.askTs}::text
    FROM slack_apps a
    JOIN slack_installations i ON i.app_id = a.app_id
      AND i.team_id = ${ask.teamId} AND i.status = 'verified'
    WHERE a.agent_id = ${ask.agentId}::uuid
      AND ${slackAppCanSql(sql`a.bot_scopes`, SLACK_FEATURES.reactions)}
    LIMIT 1
    ON CONFLICT (agent_id, team_id, channel_id, ts) DO UPDATE
      SET ask_ts = EXCLUDED.ask_ts, settled_at = NULL, tries = 0,
        next_at = now()
      WHERE m.ask_ts IS DISTINCT FROM EXCLUDED.ask_ts`);
}

/**
 * Has each message that calls an agent, a mention or a person's own message in
 * a DM, show that it came in, before it is read: what it asks may be turned
 * down yet, and the emoji goes off again then.
 */
export async function openCalledRequestMarks(db: Database): Promise<void> {
  await db.execute(sql`
    INSERT INTO slack_request_marks (
      workspace_id, agent_id, installation_id, team_id, channel_id, ts, ask_ts)
    SELECT DISTINCT e.workspace_id, e.agent_id, i.id, e.team_id,
      e.payload->'event'->>'channel', e.payload->'event'->>'ts',
      e.payload->'event'->>'ts'
    FROM slack_inbound_events e
    JOIN slack_apps a ON a.id = e.slack_app_id AND a.agent_id = e.agent_id
    JOIN slack_installations i ON i.app_id = a.app_id
      AND i.team_id = e.team_id AND i.status = 'verified'
    WHERE e.status = 'received' AND e.from_bot IS NOT TRUE
      AND e.stop_word IS NOT TRUE
      AND (e.event_type = 'app_mention' OR (e.event_type = 'message'
        AND e.payload->'event'->>'channel_type' = 'im'))
      AND coalesce(e.event_subtype, 'file_share')
        IN ('file_share', 'thread_broadcast')
      AND ${slackAppCanSql(sql`a.bot_scopes`, SLACK_FEATURES.reactions)}
    ON CONFLICT DO NOTHING`);
}

/** Whether the message that opened `session_links` under install `i` has one. */
export const LINK_ASK_MARKED = sql`EXISTS (
  SELECT 1 FROM slack_request_marks m
  WHERE m.agent_id = session_links.agent_id AND m.team_id = i.team_id
    AND m.channel_id = session_links.channel_id
    AND m.ask_ts = session_links.opened_by_ts)`;

/**
 * The session the engagement `e` of an ask led to: the one it is of, the one
 * its conversation turn handed it to, or the one opened from it.
 */
export const askedSession = (installationId: SQL) => sql`COALESCE(e.session_id,
  (SELECT ht.routed_session_id FROM conversation_turns ht
    WHERE ht.id = e.conversation_turn_id AND ht.task_effect = 'routed'),
  (SELECT ol.session_id FROM session_links ol
    JOIN conversation_turns ot ON ot.id = e.conversation_turn_id
    JOIN conversation_topics otp ON otp.id = ot.topic_id
    WHERE ol.installation_id = ${installationId}
      -- A message of a DM's talk opens the thread under itself.
      AND ol.surface_ref = e.channel_id || ':'
        || coalesce(otp.slack_thread_ts, e.ts)
      AND ol.opened_by_ts = e.ts AND ol.session_id IS NOT NULL
    LIMIT 1))`;

/**
 * Has the emoji on the messages that asked for the sessions of `linkIds` looked
 * at again, those that were to change no more too, as their thread is
 * detached. A try read before then is no longer the mark's: it puts none on,
 * and what it says of one it had begun is not kept.
 */
export async function reopenSlackRequestMarks(
  tx: Database,
  linkIds: readonly string[],
): Promise<void> {
  await tx.execute(sql`
    UPDATE slack_request_marks m SET settled_at = NULL, tries = m.tries + 1,
      -- One under way still has the mark to itself for as long as it took it.
      next_at = CASE WHEN m.settled_at IS NULL THEN m.next_at ELSE now() END
    FROM session_links l
    JOIN slack_installations i ON i.id = l.installation_id
    WHERE l.id IN (${sql.join(
      linkIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
      AND m.agent_id = l.agent_id AND m.team_id = i.team_id
      AND m.channel_id = l.channel_id AND m.installation_id = i.id
      AND (m.settled_at IS NULL OR m.placed <> '{}')
      AND EXISTS (SELECT 1 FROM conversation_engagements e
        WHERE e.agent_id = m.agent_id AND e.team_id = m.team_id
          AND e.channel_id = m.channel_id AND e.ts = m.ask_ts
          AND ${askedSession(sql`l.installation_id`)} = l.session_id)`);
}

/**
 * Where a session stands whose work is done and that has only a wait no person
 * asked for: done, and looked at yet, as a review puts it back to work.
 */
export const FOLLOWING = sql.raw("following");

// Where a session stands, in the words its progress message is told by.
const standing = (db: Database) => {
  const id = expression(sql`e.session_id`);
  const session = sessionAlias("s");
  return sql`coalesce(
    CASE WHEN ${sessionClosed(session)}
      THEN 'closed:0' || ${closedReasonMark(session, id)} END,
    ${sessionHoldMark(session, id)},
    CASE WHEN NOT ${worksInBackground(session)} THEN ${personStopMark(id)} END,
    CASE WHEN EXISTS (SELECT 1 ${fromSessions("sessions")}
      WHERE sessions.id = e.session_id AND ${sessionNeedsInput(db)})
      THEN 'needs_input' END,
    ${unfinishedTurnMark(id)},
    ${backgroundMark(session, id)},
    (SELECT CASE WHEN NOT (aw.follows_reviews AND aw.note IS NULL)
          THEN 'waiting:0:' || ${WAIT_KIND_OF_AW}
        WHEN ${workEndMark(session, id)} NOT LIKE '%:cut' THEN '${FOLLOWING}' END
      FROM agent_waits aw
      WHERE aw.session_id = e.session_id AND aw.state <> 'ended'
      ORDER BY aw.follows_reviews AND aw.note IS NULL, aw.created_at DESC
      LIMIT 1),
    ${workEndMark(session, id)}, 'queued')`;
};

/** How long an ask stopped or cut short is looked at, should it go on. */
const LEFT_DAYS = 7;
/** How long a message read and not taken on is looked at, should it be. */
const UNTAKEN_MINUTES = 10;
/** How long a turn that decided nothing may still be tried again. */
const UNDECIDED_MINUTES = 60;

const UNFINISHED = sqlLiterals(UNFINISHED_TURN_STATUSES);
const EYES = sql.raw("'eyes'");
const HAND = sql.raw("'raising_hand'");
const DONE = sql.raw("'white_check_mark'");
const STUCK = sql.raw("'warning'");
const NONE = sql.raw("'none'");

// The emoji of a standing. One a person stopped, paused or cancelled, or whose
// message is gone, is neither at work nor stuck.
const emojiOf = (state: SQL) => sql`CASE
  WHEN ${state} LIKE 'closed:%:cancelled' THEN ${NONE}
  WHEN ${state} LIKE 'closed:%:abandoned' THEN ${STUCK}
  WHEN ${state} LIKE 'closed:%' THEN ${DONE}
  WHEN ${state} LIKE 'idle:%:cut' THEN ${STUCK}
  WHEN ${state} LIKE 'idle:%' OR ${state} = '${FOLLOWING}' THEN ${DONE}
  WHEN ${state} LIKE 'recovery:%' OR ${state} LIKE 'halted:%' THEN ${STUCK}
  WHEN ${state} LIKE 'source_deleted:%' OR ${state} LIKE 'paused:%'
    OR ${state} LIKE 'stopped:%' THEN ${NONE}
  WHEN ${state} = 'needs_input' OR ${state} = 'waiting:0:slack_reply' THEN ${HAND}
  ELSE ${EYES} END`;

// An emergency stop gave the turn up with its answer not posted.
const GIVEN_UP = sql.raw(
  "(marks.given_up AND marks.said IS DISTINCT FROM 'sent')",
);

/**
 * The marks `m` that `which` takes, each with the emoji its work is at now
 * (`wanted`) and whether that changes no more (`final`). A message not read yet
 * and a turn not decided yet are at work; one read and turned down shows
 * nothing. A turn with no session shows its answer's way out. A session that
 * left the thread it was asked in shows nothing there for good.
 *
 * Each OFFSET 0 keeps the planner from writing `state`, a long query of its
 * own, out again wherever `wanted` and `final` name it, and those again
 * wherever the caller does: planned so, one read takes PostgreSQL over 30 s.
 */
export const marksAsTheyStand = (db: Database, which: SQL) => sql`
  SELECT marks.*, CASE
      -- Before the stop: it keeps an emoji there that calls turned off take off.
      WHEN marks.calls_off THEN ${NONE}
      -- Stopped in an emergency there, the agent puts none on, and nothing it
      -- was at is at work.
      WHEN marks.held THEN CASE WHEN ${EYES} = ANY(marks.placed)
        THEN ${NONE} END
      WHEN marks.gone OR marks.left_thread THEN ${NONE}
      WHEN marks.newer THEN CASE marks.asked_turn
        WHEN 'completed' THEN ${DONE}
        WHEN 'interrupted' THEN ${NONE}
        ELSE CASE WHEN marks.asked_turn IN (${UNFINISHED})
          THEN ${EYES} ELSE ${STUCK} END END
      WHEN marks.session_id IS NOT NULL THEN ${emojiOf(sql`marks.state`)}
      WHEN ${GIVEN_UP} OR marks.turn_state = 'voided_by_delete'
        OR marks.untaken OR marks.undecided THEN ${NONE}
      WHEN marks.turn_state = 'no_decision' AND marks.said IS NOT NULL
        THEN ${STUCK}
      WHEN marks.turn_state IS NULL OR marks.turn_state <> 'decided'
        THEN ${EYES}
      WHEN marks.turn_state = 'decided' THEN CASE
        WHEN marks.said = 'sent' THEN ${DONE}
        WHEN marks.said IN ('failed', 'voided_by_delete') THEN ${STUCK}
        -- Answered on the web alone, its thread being muted.
        WHEN marks.kept_quiet THEN ${DONE}
        -- Read, and nothing to answer: all its person sees of it.
        WHEN marks.decision = 'no_reply' THEN ${DONE}
        WHEN marks.decision IN ('reply', 'spawn_task', 'route_to_task')
          THEN ${EYES}
        ELSE ${NONE} END
    END AS wanted,
    CASE
      WHEN marks.held THEN false
      WHEN marks.gone OR marks.left_thread THEN true
      -- A cut-off one may be taken on again for as long as it is looked at.
      WHEN marks.newer THEN marks.asked_turn NOT IN (${UNFINISHED})
        AND (marks.asked_turn = 'completed' OR NOT marks.asked_cut
          OR marks.created_at < now() - make_interval(days => ${LEFT_DAYS}))
      -- Asked for and done, or left as it is for long: looked at no more.
      WHEN marks.session_id IS NOT NULL THEN marks.state LIKE 'closed:%'
        OR marks.state LIKE 'source_deleted:%'
        OR (marks.state LIKE 'idle:%' AND marks.state NOT LIKE '%:cut')
        OR (marks.created_at < now() - make_interval(days => ${LEFT_DAYS})
          AND ${emojiOf(sql`marks.state`)} IN (${NONE}, ${STUCK}))
      WHEN marks.untaken THEN marks.created_at
        < now() - make_interval(mins => ${UNTAKEN_MINUTES})
      WHEN marks.turn_state IS NULL THEN false
      ELSE ${GIVEN_UP} OR marks.turn_state = 'voided_by_delete'
        OR marks.undecided OR (marks.turn_state = 'no_decision' AND marks.said IS NOT NULL)
        OR (marks.turn_state = 'decided' AND (
          marks.said IN ('sent', 'failed', 'voided_by_delete')
          OR marks.kept_quiet
          OR marks.decision NOT IN ('reply', 'spawn_task', 'route_to_task')))
    END AS final
  FROM (
    SELECT m.workspace_id, m.agent_id, a.id AS slack_app_id,
      m.installation_id, m.team_id, m.channel_id, m.ts, m.ask_ts,
      m.shown, m.placed, m.tries, m.next_at, m.created_at, e.session_id,
      ${stoppedInChannel(sql.raw("m"))} AS held,
      ct.id AS conversation_turn_id, ct.state AS turn_state, ct.decision,
      ct.given_up_at IS NOT NULL AS given_up,
      ct.state = 'no_decision' AND ct.ended_at
          < now() - make_interval(mins => ${UNDECIDED_MINUTES})
        AND NOT EXISTS (SELECT 1 FROM slack_outbox o
          WHERE o.conversation_turn_id = ct.id) AS undecided,
      -- Read, and no work came of it: turned down, or a word for Werft itself.
      e.ts IS NULL AND NOT EXISTS (SELECT 1 FROM slack_inbound_events q
        WHERE q.status = 'received' AND q.agent_id = m.agent_id
          AND q.team_id = m.team_id
          AND q.payload->'event'->>'channel' = m.channel_id
          AND q.payload->'event'->>'ts' = m.ts) AS untaken,
      (SELECT o.status FROM slack_outbox o
        WHERE o.conversation_turn_id = ct.id
        ORDER BY o.seq DESC LIMIT 1) AS said,
      ct.decision = 'reply' AND (SELECT tp.muted_at IS NOT NULL
        FROM conversation_topics tp WHERE tp.id = ct.topic_id)
        AND NOT EXISTS (SELECT 1 FROM slack_outbox o
          WHERE o.conversation_turn_id = ct.id) AS kept_quiet,
      EXISTS (SELECT 1 FROM deleted_sources d
        WHERE d.workspace_id = m.workspace_id AND d.team_id = m.team_id
          AND d.channel_id = m.channel_id AND d.ts IN (m.ts, m.ask_ts)
          AND d.reason = 'slack_deleted')
        OR ${topicIdHidden(sql`ct.topic_id`)}
        OR ${sessionHiddenByAdmin(sql`e.session_id`)} AS gone,
      -- A DM's thread is its person's alone, whoever else sees the session.
      m.channel_id NOT LIKE 'D%'
        AND ${leftItsThread(sessionAlias("s"))} AS left_thread,
      ${callsTurnedOff(sql`m.installation_id`, sql`m.channel_id`)} AS calls_off,
      CASE WHEN e.session_id IS NOT NULL THEN ${standing(db)} END AS state,
      asked.cut AS asked_cut, coalesce(went_on.status, asked.status) AS asked_turn,
      coalesce(went_on.sequence, asked.sequence) AS asked_sequence,
      -- Asked for again in the session since, by another message.
      asked.sequence IS NOT NULL AND EXISTS (
        SELECT 1 FROM turns later
        WHERE later.session_id = e.session_id
          AND later.sequence > asked.sequence
          AND later.slack_message IS NOT NULL) AS newer
    FROM slack_request_marks m
    JOIN slack_installations i ON i.id = m.installation_id
      AND i.status <> 'revoked'
    JOIN slack_apps a ON a.app_id = i.app_id AND a.agent_id = m.agent_id
    LEFT JOIN LATERAL (
      SELECT ${askedSession(sql`m.installation_id`)} AS session_id,
        e.conversation_turn_id, e.ts
      FROM conversation_engagements e
      WHERE e.agent_id = m.agent_id AND e.team_id = m.team_id
        AND e.channel_id = m.channel_id AND e.ts = m.ask_ts) e ON true
    ${leftJoinSession("e.session_id")}
    LEFT JOIN conversation_turns ct ON ct.id = e.conversation_turn_id
    LEFT JOIN LATERAL (
      SELECT t.sequence, t.status, t.status = 'outcome_unknown'
        OR (t.status = 'failed' AND coalesce(t.terminal_reason, '')
          IN (${sqlLiterals(CUT_OFF_TURN_REASONS)})) AS cut
      FROM turns t
      WHERE t.session_id = e.session_id
        AND t.slack_message->>'ts' = m.ask_ts
      ORDER BY t.sequence LIMIT 1) asked ON true
    -- What took a cut-off turn on, by the rule its notice stands by.
    LEFT JOIN LATERAL (
      SELECT t.sequence, t.status FROM turns t
      WHERE asked.cut AND t.session_id = e.session_id
        AND t.sequence > asked.sequence
        AND t.status IN ('completed', ${UNFINISHED})
      ORDER BY t.status = 'completed' DESC, t.sequence DESC
      LIMIT 1) went_on ON true
    WHERE ${which}
    OFFSET 0
  ) marks
  OFFSET 0`;

/**
 * The marks that do not show where their work stands, and the ones that will
 * change no more, up to `limit`.
 */
export async function slackRequestMarksDue(
  db: Database,
  limit: number,
): Promise<SlackRequestMarkDue[]> {
  return rowsOf<{
    workspace_id: string;
    agent_id: string;
    slack_app_id: string;
    installation_id: string;
    team_id: string;
    channel_id: string;
    ts: string;
    ask_ts: string;
    wanted: SlackRequestMarkWanted;
    current: boolean;
    placed: SlackStatusEmoji[];
    tries: number;
    final: boolean;
  }>(
    await db.execute(sql`
      SELECT due.*, due.wanted = coalesce(due.shown, 'none')
        AND due.placed = array_remove(ARRAY[due.wanted], 'none') AS current
      FROM (
        ${marksAsTheyStand(db, sql`m.settled_at IS NULL AND m.next_at <= now()`)}
      ) due
      WHERE due.wanted IS NOT NULL AND (due.final
        OR due.wanted IS DISTINCT FROM coalesce(due.shown, 'none')
        OR due.placed <> array_remove(ARRAY[due.wanted], 'none'))
      ORDER BY due.next_at
      LIMIT ${limit}`),
  ).map((row) => ({
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    slackAppId: row.slack_app_id,
    installationId: row.installation_id,
    teamId: row.team_id,
    channelId: row.channel_id,
    ts: row.ts,
    askTs: row.ask_ts,
    wanted: row.wanted,
    current: row.current === true,
    placed: row.placed,
    tries: Number(row.tries),
    final: row.final === true,
  }));
}

const markAt = (mark: SlackRequestMarkDue, tries: number) => sql`
  agent_id = ${mark.agentId}::uuid AND team_id = ${mark.teamId}
  AND channel_id = ${mark.channelId} AND ts = ${mark.ts}
  AND ask_ts = ${mark.askTs} AND tries = ${tries} AND settled_at IS NULL`;

/** How long one try has a mark to itself. */
const TRY_SECONDS = 60;

/**
 * Takes the mark for one try, the emoji it is about to put on written down
 * first. False when another pass has it, or it was asked for again.
 */
export async function holdSlackRequestMark(
  db: Database,
  mark: SlackRequestMarkDue,
): Promise<boolean> {
  const added =
    mark.wanted === "none" || mark.placed.includes(mark.wanted)
      ? sql`placed`
      : sql`array_append(placed, ${mark.wanted}::text)`;
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE slack_request_marks SET placed = ${added}, tries = tries + 1,
          next_at = now() + make_interval(secs => ${TRY_SECONDS})
        WHERE ${markAt(mark, mark.tries)} AND next_at <= now()
        RETURNING ts`),
    ).length > 0
  );
}

/**
 * What came of the try: `shown`, the message holds just the wanted emoji;
 * `again`, looked at again after the wait; `refused`, Slack takes none there.
 */
export async function settleSlackRequestMark(
  db: Database,
  mark: SlackRequestMarkDue,
  outcome: { kind: "shown" | "refused" } | { kind: "again"; afterMs: number },
): Promise<void> {
  const set =
    outcome.kind === "again"
      ? sql`next_at = now() + make_interval(secs => ${outcome.afterMs / 1000})`
      : outcome.kind === "refused"
        ? sql`settled_at = now()`
        : sql`shown = ${mark.wanted === "none" ? null : mark.wanted},
            placed = ${mark.wanted === "none" ? sql`'{}'::text[]` : sql`ARRAY[${mark.wanted}::text]`},
            tries = 0, next_at = now(),
            settled_at = ${mark.final ? sql`now()` : sql`NULL`}`;
  await db.execute(sql`
    UPDATE slack_request_marks SET ${set} WHERE ${markAt(mark, mark.tries + 1)}`);
}
