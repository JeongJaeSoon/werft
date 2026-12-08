import { notifyAfterCommit } from "./commit-notices.ts";
import type { Database } from "./queries.ts";

/**
 * The channel the Slack role's pass loop listens on, so a pass starts when
 * there is work for Slack rather than at its next interval. Like the
 * scheduler's wake, a notice only hurries a pass along: the tables stay the
 * source of truth, and the interval still runs passes for any notice lost.
 */
export const SLACK_WAKE_CHANNEL = "slack_wake";

/**
 * Why the Slack role was woken. `inbound`: a Slack event was recorded for it
 * to act on. `turn_ended`: a turn ended, so its thread has an answer or a
 * status to change. `outbox`: another role put a post in its outbox. No ids:
 * the pass reads its tables.
 */
export type SlackWake = "inbound" | "turn_ended" | "outbox";

/**
 * Told of the caller's transaction: it goes out once that has committed. Only
 * for work done outside the Slack role; what its own pass writes, the same
 * pass or the next one takes, and waking itself would only add a pass.
 */
export async function wakeSlack(tx: Database, why: SlackWake): Promise<void> {
  await notifyAfterCommit(tx, SLACK_WAKE_CHANNEL, why);
}
