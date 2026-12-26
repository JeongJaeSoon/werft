/**
 * What a `reaction` outbox row puts on a message. Nothing writes one any more:
 * the emoji follows where the work stands (`sweepSlackRequestMarks`).
 */
export const SLACK_REACTION_NAME = "eyes";

/**
 * One reaction per message: a Slack team's channel and the message's ts,
 * whichever agent, installation or session asked for it.
 */
export function slackReactionDedupeKey(target: {
  teamId: string;
  channelId: string;
  ts: string;
}): string {
  return `reaction:${target.teamId}:${target.channelId}:${target.ts}`;
}
