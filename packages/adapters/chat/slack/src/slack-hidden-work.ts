import type { BoundReplyStore } from "@werft-ai/platform";
import type { SlackAudience } from "./slack-audience.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { SESSION_CLEANUP_NOTICE_KEY_PREFIX } from "./slack-outbox-enqueue.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

/**
 * The once-key of the line in the thread of work being deleted: one a deletion
 * (`noticeId`). It starts as the cleanup's keys do, so a muted thread, and one
 * told of no turns, hears it as well.
 */
export function hiddenWorkLineKey(
  place: { installationId: string; surfaceRef: string; sessionId: string },
  noticeId: string,
): string {
  return `${SESSION_CLEANUP_NOTICE_KEY_PREFIX}${place.installationId}:${place.surfaceRef}:session_hidden:${place.sessionId}:${noticeId}`;
}

/**
 * The once-key of the line a thread an owner hid is told: once a hiding, by
 * whichever of its agents hears a post first, and once in each code channel
 * its work was moved to, whatever thread there it is asked in. The outbox lets
 * a row of this key alone go to a hidden thread (packages/db
 * hidden-threads.ts).
 */
export const adminHiddenLineKey = (
  hiddenId: string,
  codeChannelId?: string,
): string =>
  `hidden_thread:${hiddenId}${codeChannelId === undefined ? "" : `:${codeChannelId}`}`;

type ThreadPost = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  slackAppId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
  surfaceRef: string;
  ts: string;
  slackUserId: string;
  fromBot: boolean;
};

/**
 * A post in a hidden thread: true when nothing more comes of it. Where a person
 * hid it or its deletion is under way, a person is asked to write in a new
 * thread, without why, and a bot hears nothing. Where its deletion is booked
 * for being unused, a person the agent hears calls that off, and their post
 * goes on as any other.
 */
export async function tellHiddenThread(
  deps: {
    boundReplies: Pick<
      BoundReplyStore,
      "deletedPosts" | "hiddenByAdmin" | "hiddenWork" | "useAgain"
    >;
    audience: Pick<SlackAudience, "unheardReason">;
    botToken: SlackSessionHandlerDeps["botToken"];
    notices: Pick<SlackNoticeSink, "recordInThread">;
    logger: Pick<SlackInboxLogger, "info">;
  },
  ids: Record<string, string>,
  post: ThreadPost,
): Promise<boolean> {
  const { installationId, channelId, threadTs } = post;
  const hiding = await deps.boundReplies.hiddenByAdmin({
    installationId,
    channelId,
    threadTs,
  });
  if (hiding !== null) {
    deps.logger.info("Slack input to a hidden thread", ids);
    if (post.fromBot) return true;
    await deps.notices.recordInThread({
      workspaceId: post.workspaceId,
      agentId: post.agentId,
      installationId,
      slackAppId: post.slackAppId,
      teamId: post.teamId,
      channelId,
      threadTs,
      sessionId: null,
      sessionLinkId: null,
      // A code channel's names no other channel: who reads it may not be in
      // the one the work came from.
      ...(hiding.inCodeChannel
        ? {
            notice: { message: "codeChannelHidden" },
            onceKey: adminHiddenLineKey(hiding.id, channelId),
          }
        : {
            notice: { message: "writeInNewThread" },
            onceKey: adminHiddenLineKey(hiding.id),
          }),
      readerSlackUserId: post.slackUserId,
    });
    return true;
  }
  const hidden = await deps.boundReplies.hiddenWork(
    installationId,
    post.surfaceRef,
  );
  if (hidden === null) return false;
  if (post.fromBot) {
    deps.logger.info("Slack input to hidden work", ids);
    return true;
  }
  const deleted = await deps.boundReplies.deletedPosts(
    { workspaceId: post.workspaceId, teamId: post.teamId, channelId },
    [post.ts],
  );
  if (deleted.length > 0) return true;
  if (hidden.returnable) {
    const unheard = await deps.audience.unheardReason({
      ...post,
      botToken: await deps.botToken(post.workspaceId, post.slackAppId),
    });
    if (unheard !== null) return true;
    if (await deps.boundReplies.useAgain(hidden.sessionId, post)) {
      deps.logger.info("Slack input keeps unused work", ids);
      return false;
    }
  }
  deps.logger.info("Slack input to hidden work", ids);
  await deps.notices.recordInThread({
    workspaceId: post.workspaceId,
    agentId: post.agentId,
    installationId,
    slackAppId: post.slackAppId,
    teamId: post.teamId,
    channelId,
    threadTs,
    sessionId: hidden.sessionId,
    sessionLinkId: hidden.sessionLinkId,
    notice: { message: "writeInNewThread" },
    ...(hidden.language === null ? {} : { locale: hidden.language }),
    onceKey: hiddenWorkLineKey(
      {
        installationId,
        surfaceRef: post.surfaceRef,
        sessionId: hidden.sessionId,
      },
      hidden.noticeId,
    ),
    readerSlackUserId: post.slackUserId,
  });
  return true;
}
