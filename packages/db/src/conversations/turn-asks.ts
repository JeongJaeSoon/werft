import {
  type AgentId,
  type ConversationTurnId,
  INSTALLATION_SESSION_SCOPE_VALUES,
  type SlackUserKind,
  type SurfaceCeiling,
  type SurfaceChannelKind,
} from "@werft-ai/contracts";
import type {
  ConversationTurnSurfaceSubject,
  WokenBy,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { slackAccountOf } from "../access-control/index.ts";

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

/** Whom a woken turn is for, and its channel, as both are now. */
type AskerNow = {
  account_id: string;
  revision: number;
  slack_user_id: string;
  kind: SlackUserKind | null;
  /** Null when the agent is out of the channel. */
  binding: {
    id: string;
    channel_kind: SurfaceChannelKind;
    ceiling: SurfaceCeiling;
  } | null;
};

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
 * a turn that hands nothing on. `ts` is the post that asked, for a woken turn
 * the mention it rests on, which may be another person's than the one the
 * turn is for: `askSubjectOf` says what the ask is judged on.
 */
export const askOfTurn = () => sql`(
  SELECT e.team_id, e.channel_id, e.ts, t.requester_id AS person_id,
    t.slack_subject, NULL::jsonb AS asker_now, NULL::jsonb AS woken_by
  FROM conversation_engagements e
  WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'
    AND t.requester_kind = 'user'
  UNION ALL
  SELECT wp.team_id, wp.channel_id, woke.source_ts, woke.asked_by_id, NULL::jsonb,
    (SELECT to_jsonb(account) || jsonb_build_object('binding',
        (SELECT jsonb_build_object('id', sb.id, 'channel_kind', sb.surface_kind,
            'ceiling', jsonb_build_object(
              'actions', to_jsonb(sb.ceiling_actions),
              'disclosure', sb.ceiling_disclosure))
          FROM surface_bindings sb
          WHERE sb.installation_id = t.slack_installation_id
            AND sb.agent_id = t.agent_id AND sb.revoked_at IS NULL
            AND CASE wp.kind WHEN 'dm' THEN sb.surface_kind = 'dm'
              ELSE sb.external_surface_id = wp.channel_id END))
      FROM ${slackAccountOf({
        workspaceId: sql`woke.workspace_id`,
        teamId: sql`wp.team_id`,
        userId: sql`woke.asked_by_id`,
      })} account),
    jsonb_build_object('method', woke.method, woke.method || '_id', woke.id)
  FROM ${wokenTurns} woke
  JOIN ${slackPlaceOf(sql`t.topic_id`)} wp ON true
  WHERE woke.turn_id = t.id AND woke.asked_by_kind = 'user')`;

/**
 * The Slack thread the ask `e` of a turn in the topic `tp` is about: its
 * topic's, or for one made in a DM's own talk, the one its post opens.
 */
export const askedThreadTs = sql`(CASE WHEN tp.floor THEN e.ts
  ELSE tp.slack_thread_ts END)`;

/** The columns `askOfTurn` gives, as a row reads them. */
export type AskRow = {
  team_id: string;
  channel_id: string;
  ts: string;
  person_id: string;
  slack_subject: ConversationTurnSurfaceSubject | null;
  asker_now: AskerNow | null;
  woken_by: WokenBy | null;
};

/**
 * What an ask is judged on: what its post was, or for a woken turn, the Slack
 * account of the person it is for, never of whoever wrote the post it goes on
 * from. Null when they have had no account in the team.
 */
export function askSubjectOf(
  turn: AskRow & { workspace_id: string; agent_id: string },
  installationId: string,
): ConversationTurnSurfaceSubject | null {
  if (turn.woken_by === null) return turn.slack_subject;
  const { asker_now: asker, workspace_id: workspaceId } = turn;
  if (asker === null) return null;
  const { binding, kind } = asker;
  return {
    slackUserId: asker.slack_user_id,
    subject: {
      principal: {
        kind: "installation",
        id: installationId,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...INSTALLATION_SESSION_SCOPE_VALUES],
      },
      actor_user_id: turn.person_id,
      linked_account: { id: asker.account_id, revision: asker.revision },
      surface: {
        kind: "slack",
        ...(binding && {
          binding_id: binding.id,
          channel_kind: binding.channel_kind,
        }),
        // One Slack has not told of is refused.
        ...(kind && { slack_user_kind: kind }),
        ceiling: binding?.ceiling ?? { actions: [], disclosure: "summary" },
        agent_id: turn.agent_id as AgentId,
        channel_id: turn.channel_id,
        judged_again: true,
      },
    },
  };
}

const WOKEN_OPENER = "turn:";

/** What opens a thread's link for work no post in the thread asked for. */
export const turnOpener = (turnId: ConversationTurnId) =>
  `${WOKEN_OPENER}${turnId}`;

/** Whether the link aliased `link` was opened by a turn, not by a post. */
export const openedByTurn = (link: SQL) =>
  sql`starts_with(${link}.opened_by_ts, ${WOKEN_OPENER})`;

/**
 * What opens a thread's link for a task a turn starts: the post that asked,
 * or the woken turn itself, as the post it goes on from may have opened a
 * task before.
 */
export const taskOpenerOf = (turnId: ConversationTurnId, ask: AskRow) =>
  ask.woken_by === null ? ask.ts : turnOpener(turnId);

/** The woken turn that opened a link; null for one a post opened. */
export const turnOfTaskOpener = (openedByTs: string): string | null =>
  openedByTs.startsWith(WOKEN_OPENER)
    ? openedByTs.slice(WOKEN_OPENER.length)
    : null;
