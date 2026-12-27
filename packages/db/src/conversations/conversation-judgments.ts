import { M1_CHANNEL_WINDOW_MS } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";

/**
 * Whether a buffered row (alias `i`) is held for a reply's judgment, not
 * for a batch: a thread the agent took part in with no session (`m1_engaged`).
 * `inputId` is the row's id column. A function declaration, so a module this
 * one's imports load first can call it before this one has run.
 */
export function heldForReply(inputId: SQL = sql`i.id`): SQL {
  return sql`EXISTS (
  SELECT 1 FROM conversation_judgments j WHERE j.input_id = ${inputId})`;
}

/**
 * Whether a buffered row (alias `i`) is a person's reply in a thread the
 * agent took part in (`m1`, `m1_engaged`) still waiting for its judgment, or a
 * post whose answer was decided on and has yet to start: a person's own
 * message, kept past the buffer's time until then. `inputId` is the row's id
 * column, `i.id` for a row aliased `i`.
 */
export function awaitingReplyJudgment(inputId: SQL = sql`i.id`): SQL {
  return sql`EXISTS (
  SELECT 1 FROM conversation_judgments j
  WHERE j.input_id = ${inputId} AND (j.answer_due_at IS NOT NULL
    OR j.outcome IS NULL AND j.grade IN ('m1', 'm1_engaged')))`;
}

/**
 * The `m1_engaged` judgments of a channel in M1's window that count against
 * its cap with the batches: taken, and called the model or may have.
 */
export function engagedJudgmentsInWindow(channel: {
  agentId: SQL;
  teamId: SQL;
  channelId: SQL;
  at: SQL;
}): SQL {
  return sql`(SELECT count(*) FROM conversation_judgments j
    WHERE j.agent_id = ${channel.agentId}
      AND j.slack_team_id = ${channel.teamId}
      AND j.slack_channel_id = ${channel.channelId}
      AND j.grade = 'm1_engaged'
      AND j.claimed_at > ${channel.at} - make_interval(secs => ${M1_CHANNEL_WINDOW_MS / 1000})
      AND (j.outcome IS NULL OR j.attempts > 0))`;
}
