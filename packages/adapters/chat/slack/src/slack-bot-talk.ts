import {
  BOT_TALK_TURNS_READ,
  BOT_TALK_WAIT_TOOLS,
  type BotTalkStore,
  type BoundReplyStore,
  botTalkVerdict,
  type SessionLinkRecord,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { slackThreadNoticeDedupeKey } from "./slack-outbox-enqueue.ts";

export type BotTalkDeps = {
  /** What the bot talk in a thread's session looks like. */
  botTalk: BotTalkStore;
};

/**
 * Whether an allowed bot's mention in a thread with a session waits for a
 * person instead of becoming a turn: the bot talk there repeated itself, or
 * went on with no person and no progress. The first mention that waits puts
 * one line in the thread; its key, the session's last turn, keeps it one
 * until a person writes and a turn runs again. The line's row is marked from
 * the earliest mention that waited (`ts`), so the next turn reads them again
 * from Slack: none is dropped.
 */
export async function botTalkWaits(
  deps: BotTalkDeps & {
    notices: SlackNoticeSink;
    boundReplies: Pick<BoundReplyStore, "holdFrom">;
    logger: SlackInboxLogger;
  },
  claim: SurfaceInboundClaim,
  link: SessionLinkRecord,
  post: { sessionId: string; ts: string },
): Promise<boolean> {
  const { sessionId } = post;
  const facts = await deps.botTalk.facts(
    sessionId,
    BOT_TALK_WAIT_TOOLS,
    BOT_TALK_TURNS_READ,
  );
  const verdict = botTalkVerdict(facts);
  if (verdict.outcome === "run") return false;
  deps.logger.info("Slack bot talk waits for a person", {
    id: claim.id,
    event_id: claim.eventId,
    reason: verdict.reason,
  });
  const onceKey = `${claim.teamId}:${link.surfaceRef}:bot_talk_wait:${facts.lastSequence}`;
  await deps.notices.recordInThread({
    workspaceId: link.workspaceId,
    agentId: link.agentId,
    installationId: link.installationId,
    slackAppId: claim.slackAppId,
    teamId: claim.teamId,
    channelId: link.channelId,
    threadTs: link.threadId,
    sessionId,
    sessionLinkId: link.id,
    notice: { message: "botTalkWaitsForPerson" },
    onceKey,
    held: { fromTs: post.ts, turns: facts.lastSequence, bots: true },
  });
  // A line said already keeps its row: the mark is moved back for a
  // mention looked at after a later one.
  await deps.boundReplies.holdFrom({
    sessionId,
    dedupeKey: slackThreadNoticeDedupeKey(onceKey),
    ts: post.ts,
    turns: facts.lastSequence,
    bots: true,
  });
  return true;
}
