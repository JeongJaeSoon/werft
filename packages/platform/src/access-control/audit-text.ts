/** Where a text an audit read shows was written. */
export type AuditTextOrigin =
  | "slack_message"
  | "slack_instruction"
  | "web_text"
  | "agent_answer"
  | "session_record";

/**
 * Whether an audit read leaves a text out. With the workspace's
 * `audit_slack_text_hidden` on, what a person wrote in Slack is left out and
 * everything else still shows.
 */
export const hiddenFromAudit = (
  slackTextHidden: boolean,
  origin: AuditTextOrigin,
): boolean =>
  slackTextHidden &&
  (origin === "slack_message" || origin === "slack_instruction");
