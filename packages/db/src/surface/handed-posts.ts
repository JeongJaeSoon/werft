import { type SQL, sql } from "drizzle-orm";

/** Long enough for an ask to have become work, or come to nothing. */
export const ASK_MINUTES = 10;

/** A Slack message, by where it is. */
export type HandedPost = {
  workspaceId: SQL;
  teamId: SQL;
  channelId: SQL;
  ts: SQL;
};

/** Whether what the ask `x` asked for was taken up. */
const taken = sql`EXISTS (
  SELECT 1 FROM conversation_engagements xe
  WHERE xe.agent_id = x.agent_id AND xe.team_id = x.team_id
    AND xe.channel_id = x.channel_id AND xe.ts = x.ts)`;

const asksOf = (post: HandedPost, holds: SQL) => sql`EXISTS (
  SELECT 1 FROM slack_emoji_asks x
  WHERE x.workspace_id = ${post.workspaceId} AND x.team_id = ${post.teamId}
    AND x.channel_id = ${post.channelId} AND x.post_ts = ${post.ts}
    AND ${holds})`;

/** Whether an agent took up the message a person's emoji handed it. */
export const handedPostTaken = (post: HandedPost) => asksOf(post, taken);

/**
 * Whether a person handed the message to an agent by an emoji: taken up, or
 * still on its way to it. What came to nothing hands it to no one.
 */
export const postHanded = (post: HandedPost) =>
  asksOf(
    post,
    sql`(x.created_at > now() - make_interval(mins => ${sql.raw(String(ASK_MINUTES))}) OR ${taken})`,
  );

/**
 * Outbox row `row` is an answer or a proposal no one asked for, to a message a
 * person has handed to an agent since: that agent's is the one answer.
 */
export const unaskedOfHanded = (row: SQL) => sql`(
  ${row}.conversation_turn_id IS NOT NULL
  AND ${row}.kind IN ('conversation_reply', 'task_proposal')
  AND EXISTS (
    SELECT 1 FROM conversation_judgments hj
    WHERE hj.turn_id = ${row}.conversation_turn_id
      AND ${postHanded({
        workspaceId: sql`hj.workspace_id`,
        teamId: sql`hj.slack_team_id`,
        channelId: sql`hj.slack_channel_id`,
        ts: sql`hj.target_ts`,
      })}))`;
