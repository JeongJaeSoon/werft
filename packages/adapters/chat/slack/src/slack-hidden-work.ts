import type { SlackNotice } from "@werft-ai/contracts";
import type { BoundReplyStore, HiddenWork } from "@werft-ai/platform";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import {
  SESSION_CLEANUP_NOTICE_KEY_PREFIX,
  slackThreadNoticeDedupeKey,
} from "./slack-outbox-enqueue.ts";
import { slackTsBefore } from "./slack-stopped-work.ts";

/**
 * The thread line's once-key: one line a deletion (`noticeId`), so a session
 * restored and deleted again is told again. It starts as the cleanup's keys
 * do, so a muted thread, and one told of no turns, hears it as well.
 */
export function hiddenWorkLineKey(
  place: { installationId: string; surfaceRef: string; sessionId: string },
  noticeId: string,
): string {
  return `${SESSION_CLEANUP_NOTICE_KEY_PREFIX}${place.installationId}:${place.surfaceRef}:session_hidden:${place.sessionId}:${noticeId}`;
}

/** The line: deleted, and the last moment an admin may restore it. */
export function hiddenWorkNotice(
  hidden: Pick<HiddenWork, "task" | "purgeAfter">,
): SlackNotice {
  return {
    message: hidden.task ? "cleanupHiddenTask" : "cleanupHiddenSession",
    time: hidden.purgeAfter,
  };
}

/**
 * The once-key of the line a thread an admin hid is told: once a hiding, by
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

/** The earliest of a post's ts and those of the posts it goes with. */
export function earliestTs(ts: string, others: readonly string[]): string {
  return others.reduce(
    (first, other) => (slackTsBefore(other, first) ? other : first),
    ts,
  );
}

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
  /** The posts this one goes with, as one batch. */
  batchTs: readonly string[];
  slackUserId: string;
  fromBot: boolean;
};

/**
 * A post in a hidden thread, told of it: true when it is one. Where an admin
 * hid it, a person is asked to write in a new thread, without why, and a bot
 * hears nothing; the cleanup's is `tellHiddenWork`.
 */
export async function tellHiddenThread(
  deps: Parameters<typeof tellHiddenWork>[0] & {
    boundReplies: Pick<BoundReplyStore, "hiddenByAdmin" | "hiddenWork">;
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
  deps.logger.info("Slack input to hidden work", ids);
  await tellHiddenWork(deps, { ...post, hidden });
  return true;
}

/**
 * A post in the thread of work the cleanup hides: no turn, judgment, resume
 * or stop is made of it, so nothing of it reaches the session or a
 * conversation turn. A person's post has one line enqueued for the thread, a
 * deletion, marked with where the posts since begin, for the first turn
 * after a restore to read again from Slack; a bot's post, and one with a
 * delete mark, has nothing.
 */
export async function tellHiddenWork(
  deps: {
    boundReplies: Pick<BoundReplyStore, "deletedPosts" | "holdFrom">;
    notices: Pick<SlackNoticeSink, "recordInThread">;
  },
  post: ThreadPost & { hidden: HiddenWork },
): Promise<void> {
  if (post.fromBot) return;
  const deleted = await deps.boundReplies.deletedPosts(
    {
      workspaceId: post.workspaceId,
      teamId: post.teamId,
      channelId: post.channelId,
    },
    [post.ts],
  );
  if (deleted.length > 0) return;
  const { hidden } = post;
  const onceKey = hiddenWorkLineKey(
    {
      installationId: post.installationId,
      surfaceRef: post.surfaceRef,
      sessionId: hidden.sessionId,
    },
    hidden.noticeId,
  );
  const held = {
    fromTs: earliestTs(post.ts, post.batchTs),
    turns: hidden.turns,
    hidden: true as const,
  };
  await deps.notices.recordInThread({
    workspaceId: post.workspaceId,
    agentId: post.agentId,
    installationId: post.installationId,
    slackAppId: post.slackAppId,
    teamId: post.teamId,
    channelId: post.channelId,
    threadTs: post.threadTs,
    sessionId: hidden.sessionId,
    sessionLinkId: hidden.sessionLinkId,
    notice: hiddenWorkNotice(hidden),
    ...(hidden.language === null ? {} : { locale: hidden.language }),
    onceKey,
    readerSlackUserId: post.slackUserId,
    held,
  });
  // A line said already keeps its row: the mark is moved back for a post
  // looked at after a later one.
  await deps.boundReplies.holdFrom({
    sessionId: hidden.sessionId,
    dedupeKey: slackThreadNoticeDedupeKey(onceKey),
    ts: held.fromTs,
    turns: held.turns,
    hidden: true,
  });
}
