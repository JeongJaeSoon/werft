import type { ConversationTurnId } from "@werft-ai/contracts";
import type {
  ConversationTurnSurfaceSubject,
  WokenBy,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";

// Whose request a turn may open a task for, or hand to one: the person whose
// mention it answers, or the one something they asked for woke it for. An
// overheard post's turn is no one's, and starts nothing.

/**
 * The turns woken by something an earlier one left, as rows to select from:
 * by a follow-up, by a wait whose event was delivered to the turn, or by what
 * came back from the agents it handed work to. Each with the mention it rests
 * on and whom it was asked for by.
 */
export const wokenTurns = sql`(
  SELECT f.woken_turn_id AS turn_id, 'follow_up' AS method, f.id,
    f.workspace_id, f.agent_id, f.conversation_id, f.source_ts,
    f.asked_by_kind, f.asked_by_id
  FROM conversation_follow_ups f WHERE f.woken_turn_id IS NOT NULL
  UNION ALL
  SELECT e.conversation_turn_id, 'wait', w.id,
    w.workspace_id, w.agent_id, tp.conversation_id, w.source_ts,
    w.asked_by_kind, w.asked_by_id
  FROM inbound_events e
  JOIN agent_waits w ON e.target_kind = 'wait' AND w.id = e.target_id
  JOIN conversation_topics tp ON tp.id = w.topic_id
  WHERE e.conversation_turn_id IS NOT NULL
  UNION ALL
  SELECT k.turn_id, 'handoff_turn', k.turn_id,
    h.workspace_id, h.giver_agent_id, h.conversation_id, h.giver_source_ts,
    'user', h.asked_by_user_id::text
  FROM handoff_wakes k JOIN agent_handoffs h ON h.id = k.handoff_id)`;

/**
 * The mention a woken turn goes on from, as a SQL value: what a proposal of
 * it is made from. Null for a turn nothing woke.
 */
export const wokenTurnSource = (turnId: SQL) => sql<string | null>`(
  SELECT woke.source_ts FROM ${wokenTurns} woke WHERE woke.turn_id = ${turnId})`;

/** Whether the turn was woken for a Werft user, in SQL. */
export const wokenForUser = (turnId: SQL) => sql`EXISTS (
  SELECT 1 FROM ${wokenTurns} woke
  WHERE woke.turn_id = ${turnId} AND woke.asked_by_kind = 'user')`;

/**
 * Where a topic's thread is in Slack, to join LATERAL: a DM's conversation
 * names no channel, and its threads do.
 */
export const slackPlaceOf = (topicId: SQL) => sql`LATERAL (
  SELECT pc.kind, coalesce(pc.team_id, pt.slack_team_id) AS team_id,
    coalesce(pc.channel_id, pt.slack_channel_id) AS channel_id
  FROM conversation_topics pt JOIN conversations pc ON pc.id = pt.conversation_id
  WHERE pt.id = ${topicId})`;

/**
 * The ask behind the turn aliased `t`, to join LATERAL: one row, or none for
 * a turn that hands nothing on. `ts` is the post that asked and
 * `slack_subject` what it was judged on; a woken turn's are those of the
 * mention it rests on, days old as may be: the ceiling of the channel, or of
 * DMs, is the one it has now, and the person is judged by their linked
 * accounts too.
 */
export const askOfTurn = sql`(
  SELECT e.team_id, e.channel_id, e.ts, t.requester_id AS person_id,
    t.slack_subject, NULL::jsonb AS woken_by
  FROM conversation_engagements e
  WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'
    AND t.requester_kind = 'user'
  UNION ALL
  SELECT wp.team_id, wp.channel_id, woke.source_ts, woke.asked_by_id,
    (SELECT jsonb_set(asked.slack_subject, '{subject,surface}',
        (asked.slack_subject #> '{subject,surface}') || jsonb_build_object(
          'judged_again', true,
          'ceiling', coalesce(
            (SELECT jsonb_build_object('actions', to_jsonb(sb.ceiling_actions),
                'disclosure', sb.ceiling_disclosure)
              FROM surface_bindings sb
              WHERE sb.installation_id = t.slack_installation_id
                AND sb.agent_id = t.agent_id AND sb.revoked_at IS NULL
                AND CASE wp.kind WHEN 'dm' THEN sb.surface_kind = 'dm'
                  ELSE sb.external_surface_id = wp.channel_id END),
            '{"actions": [], "disclosure": "summary"}'::jsonb)))
      FROM conversation_engagements e
      JOIN conversation_turns asked ON asked.id = e.conversation_turn_id
        AND asked.requester_id = woke.asked_by_id
      WHERE e.workspace_id = woke.workspace_id AND e.team_id = wp.team_id
        AND e.channel_id = wp.channel_id AND e.ts = woke.source_ts
        AND e.agent_id = woke.agent_id AND e.kind = 'mention'),
    jsonb_build_object('method', woke.method, woke.method || '_id', woke.id)
  FROM ${wokenTurns} woke
  JOIN ${slackPlaceOf(sql`t.topic_id`)} wp ON true
  WHERE woke.turn_id = t.id AND woke.asked_by_kind = 'user')`;

/** The columns `askOfTurn` gives, as a row reads them. */
export type AskRow = {
  team_id: string;
  channel_id: string;
  ts: string;
  person_id: string;
  slack_subject: ConversationTurnSurfaceSubject | null;
  woken_by: WokenBy | null;
};

const WOKEN_OPENER = "turn:";

/**
 * What opens a thread's link for a task a turn starts: the post that asked,
 * or the woken turn itself, as the post it goes on from may have opened a
 * task before.
 */
export const taskOpenerOf = (turnId: ConversationTurnId, ask: AskRow) =>
  ask.woken_by === null ? ask.ts : `${WOKEN_OPENER}${turnId}`;

/** The woken turn that opened a link; null for one a post opened. */
export const turnOfTaskOpener = (openedByTs: string): string | null =>
  openedByTs.startsWith(WOKEN_OPENER)
    ? openedByTs.slice(WOKEN_OPENER.length)
    : null;
