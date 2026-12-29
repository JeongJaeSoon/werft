import { type SQL, sql } from "drizzle-orm";

/** Long enough for an ask to have reached its agent, or come to nothing. */
export const ASK_MINUTES = 10;

/** A Slack message, by where it is. */
export type HandedPost = {
  workspaceId: SQL;
  teamId: SQL;
  channelId: SQL;
  ts: SQL;
};

/** What the ask `x` asked for is a session's, or a turn `xt` for which `holds`. */
const engaged = (session: boolean, holds: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_engagements xe
  LEFT JOIN conversation_turns xt ON xt.id = xe.conversation_turn_id
  WHERE xe.agent_id = x.agent_id AND xe.team_id = x.team_id
    AND xe.channel_id = x.channel_id AND xe.ts = x.ts
    AND (${session ? sql`xe.session_id IS NOT NULL OR` : sql``} (${holds})))`;

// A turn no budget let run, stopped before it did what it decided, or that
// chose to say nothing, took nothing up.
const taken = engaged(
  true,
  sql`xt.state = 'decided' AND xt.given_up_at IS NULL
    AND (xt.decision = 'reply'
      OR xt.task_effect IN ('opened', 'routed', 'proposed'))`,
);

const underWay = engaged(
  false,
  sql`xt.state = 'running' OR (xt.state = 'decided'
    AND xt.given_up_at IS NULL AND xt.task_effect IS NULL
    AND xt.decision NOT IN ('reply', 'no_reply'))`,
);

const asksOf = (post: HandedPost, holds: SQL) => sql`EXISTS (
  SELECT 1 FROM slack_emoji_asks x
  WHERE x.workspace_id = ${post.workspaceId} AND x.team_id = ${post.teamId}
    AND x.channel_id = ${post.channelId} AND x.post_ts = ${post.ts}
    AND ${holds})`;

/**
 * Whether an agent took up the message a person's emoji handed it: its answer
 * is the one, and any other may be ended for good.
 */
export const handedPostTaken = (post: HandedPost) => asksOf(post, taken);

/** Whether an agent is at work on the ask, which may yet come to nothing. */
export const handedPostUnderWay = (post: HandedPost) => asksOf(post, underWay);

/** What another's answer waits for: work already, or on its way to it. */
const handed = (post: HandedPost) =>
  asksOf(
    post,
    sql`(x.created_at > now() - make_interval(mins => ${sql.raw(String(ASK_MINUTES))})
      OR ${underWay} OR ${taken})`,
  );

/** Outbox row `row` is an answer or a proposal no one asked for, to a message that `is`. */
const unasked = (row: SQL, is: (post: HandedPost) => SQL) => sql`(
  ${row}.conversation_turn_id IS NOT NULL
  AND ${row}.kind IN ('conversation_reply', 'task_proposal')
  AND EXISTS (
    SELECT 1 FROM conversation_judgments hj
    WHERE hj.turn_id = ${row}.conversation_turn_id
      AND ${is({
        workspaceId: sql`hj.workspace_id`,
        teamId: sql`hj.slack_team_id`,
        channelId: sql`hj.slack_channel_id`,
        ts: sql`hj.target_ts`,
      })}))`;

/** An agent a person handed the message to took it up: the row never goes. */
export const unaskedOfTaken = (row: SQL) => unasked(row, handedPostTaken);

/** The row waits while the message may yet be taken up, and goes if it is not. */
export const unaskedOfHanded = (row: SQL) => unasked(row, handed);
