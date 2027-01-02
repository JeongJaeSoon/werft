import type { SlackNoticeVersion, UserLocale } from "@werft-ai/contracts";
import type {
  SurfaceChannelNoticeTarget,
  SurfaceOutboxDue,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import {
  endedRow,
  enqueueEachOrThrow,
  type SlackEnqueueEach,
} from "./slack-enqueue-each.ts";

/**
 * The line a channel hears when the agent starts reading every message of
 * it. It names no agent: the post goes out under the agent's own Slack name
 * and icon. The outbox escapes it, so it notifies no one.
 */
const LINES: Readonly<Record<UserLocale, string>> = {
  ko: "이 채널의 글을 에이전트가 짧게 읽고 판단합니다. 관여한 것만 남깁니다.",
  en: "The agent briefly reads what is posted in this channel to decide what to do. It keeps only what it took part in.",
  ja: "このチャンネルの投稿をエージェントが短時間読んで判断します。関わったものだけを残します。",
};

/** The line under an introduction, in the introduction's own language. */
export const slackChannelNoticeLine = (locale: UserLocale): string =>
  LINES[locale];

/** The line of a post of its own, Korean first, then Japanese. */
export function slackChannelNoticeText(): string {
  return `${LINES.ko}\n${LINES.ja}`;
}

/**
 * Once per agent, channel and notice version that asked for approval: a
 * version that only rewords one, listening turned off and on, or a switch
 * lowered and raised again finds it taken. Channel ids are only unique
 * within a Slack team. A later `attempt`, after rows that failed unsent,
 * takes a key of its own.
 */
export function slackChannelNoticeDedupeKey(target: {
  agentId: string;
  teamId: string;
  channelId: string;
  noticeVersion: SlackNoticeVersion;
  attempt: number;
}): string {
  const key = `channel-notice:${target.agentId.toLowerCase()}:${target.teamId}:${target.channelId}:${target.noticeVersion}`;
  return target.attempt === 0 ? key : `${key}:${target.attempt}`;
}

/**
 * Tells each channel the agent has started reading every message of, once;
 * the one post the agent makes in `shadow`. Returns the channels found.
 */
export async function enqueueSlackChannelNotices(deps: {
  outbox: Pick<SurfaceOutboxDue, "unnoticedChannels"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  limit: number;
}): Promise<number> {
  const unnoticedChannels = deps.outbox.unnoticedChannels;
  if (unnoticedChannels === undefined) return 0;
  const put = async (target: SurfaceChannelNoticeTarget) => {
    await deps.outbox.enqueue({
      workspaceId: target.workspaceId,
      agentId: target.agentId.toLowerCase(),
      appId: target.slackAppId,
      installationId: target.installationId,
      kind: "channel_notice",
      channelId: target.channelId,
      threadTs: "",
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: {
        tells: "channel.reads",
        text: slackChannelNoticeText(),
        locale: "ko",
      },
      dedupeKey: slackChannelNoticeDedupeKey(target),
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "channel_notices",
    limit: deps.limit,
    read: (limit) => unnoticedChannels.call(deps.outbox, limit),
    endsAs: (target) =>
      endedRow(target, {
        kind: "channel_notice",
        dedupeKey: slackChannelNoticeDedupeKey(target),
      }),
    put,
  });
}
