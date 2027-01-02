import { formatSurfaceRef, type SlackNotice } from "@werft-ai/contracts";
import type { PendingConversationTask } from "@werft-ai/platform";
import type { SlackNoticeSink } from "../wiring/chat-slack.ts";

/**
 * The receive path's own notice for a DM from an unlinked person: the same
 * once key, so a thread told it already is not told again.
 */
export const linkToldInDm =
  (notices: SlackNoticeSink) =>
  async (
    task: PendingConversationTask,
    notice: SlackNotice,
    reason: string,
  ): Promise<void> => {
    const slackUserId = task.subject?.slackUserId;
    if (slackUserId === undefined || task.thread.appId === null) return;
    await notices.record({
      workspaceId: task.workspaceId,
      agentId: task.agentId,
      installationId: task.thread.installationId,
      slackAppId: task.thread.appId,
      teamId: task.thread.teamId,
      channelId: task.thread.channelId,
      threadTs: task.thread.threadTs,
      slackUserId,
      reason,
      notice,
      unasked: true,
      onceKey: `${task.thread.installationId}:${formatSurfaceRef(task.thread.channelId, task.thread.threadTs)}:${slackUserId}:${notice.message}`,
    });
  };
