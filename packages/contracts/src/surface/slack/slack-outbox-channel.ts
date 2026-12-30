/** Slack's answers that an ephemeral will not reach its person on a retry. */
export const SLACK_EPHEMERAL_UNREACHABLE: ReadonlySet<string> = new Set([
  "user_not_in_channel",
  "user_not_found",
]);

/** Why a row aimed at a person rather than a conversation was refused. */
export const SLACK_USER_CHANNEL_CODE = "user_channel";

/**
 * A Slack user id (`U…`, or `W…` on Enterprise Grid) as an outbox row's channel
 * is a direct message the person never started, and the agent opens none
 * first. The kinds below go that way, in the app's own DM with the person where
 * the sender may open it (`im:write`), each to a person
 * who is of the work: an approval wait's reminder (`approval_dm`)
 * to an approver, as the approver table has them told of a parked request,
 * the line to an agent's manager that its sessions ran at a lower level
 * (`agent_admin_dm`), and the card to the person who published an agent
 * (`publish_dm`), all with a linked Slack account, and the line to whoever put
 * the bell on a message that asked for work (`finish_dm`). A model notice goes to its session's thread; the
 * `slack_outbox_channel_check` constraint still lets one in, for the image
 * before this one, and it fails at send.
 */
export function slackOutboxChannelRefused(row: {
  kind: string;
  channelId: string;
}): boolean {
  return (
    row.kind !== "approval_dm" &&
    row.kind !== "agent_admin_dm" &&
    row.kind !== "publish_dm" &&
    row.kind !== "finish_dm" &&
    /^[UW]/.test(row.channelId)
  );
}

/** Why a row bound for the top of a direct message was refused. */
export const SLACK_DM_THREAD_REQUIRED_CODE = "dm_thread_required";

// The rows that may stand at the top of a direct message: a web input's
// mirror, which opens the thread its answers go into, and the line that the
// agent was stopped, which belongs to no thread.
const DM_TOP_LEVEL_KINDS: ReadonlySet<string> = new Set([
  "input_mirror",
  "emergency_stop_notice",
]);

/**
 * A row for a direct message (`D…`) with no thread: work's answers, progress
 * messages and reports in a DM go in the thread of the person's DM post, as
 * Slack shows and streams a bot's DM answers there alone. A line of the talk
 * itself (`in_talk`) is of no thread, and says so.
 */
export function slackOutboxDmThreadRefused(row: {
  kind: string;
  channelId: string;
  threadTs: string;
  body: { in_talk?: true };
}): boolean {
  return (
    row.channelId.startsWith("D") &&
    row.threadTs === "" &&
    row.body.in_talk !== true &&
    !DM_TOP_LEVEL_KINDS.has(row.kind)
  );
}
