import type { SlackNoticeMessage, SlackUserKind } from "@werft-ai/contracts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";

/**
 * What a person's DM to an agent comes to by its one-to-one setting: off,
 * no turn, session or decision, whatever the rollout and any open work in
 * the thread; its writer hears one line, and someone from another
 * organization nothing.
 */
export function dmOffHandling(input: {
  dmMode: "on" | "off" | null;
  userKind: SlackUserKind;
}): "as_before" | "tell" | "silent" {
  if (input.dmMode !== "off") return "as_before";
  return input.userKind === "external" ? "silent" : "tell";
}

/**
 * A line once a UTC day per person and line in the channel, whichever
 * thread they write in. `alone`: said to the writer alone, for `reason`;
 * else in the thread for all there, in the writer's language when
 * `inReaderLocale`, the deployment's otherwise.
 */
export function lineOnceADay(
  notices: SlackNoticeSink,
  line: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    slackAppId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
    slackUserId: string;
    /** The post's ts, whose UTC day it is. */
    ts: string;
    message: SlackNoticeMessage;
    alone?: { reason: string; linkUrl?: string };
    inReaderLocale?: true;
  },
): Promise<void> {
  const day = new Date(Number(line.ts) * 1000).toISOString().slice(0, 10);
  const place = {
    workspaceId: line.workspaceId,
    agentId: line.agentId,
    installationId: line.installationId,
    slackAppId: line.slackAppId,
    teamId: line.teamId,
    channelId: line.channelId,
    threadTs: line.threadTs,
    onceKey: `${line.installationId}:${line.channelId}:${line.slackUserId}:${line.message}:${day}`,
  };
  if (line.alone !== undefined) {
    const { reason, linkUrl } = line.alone;
    return notices.record({
      ...place,
      slackUserId: line.slackUserId,
      reason,
      notice: {
        message: line.message,
        ...(linkUrl === undefined ? {} : { link_url: linkUrl }),
      },
    });
  }
  return notices.recordInThread({
    ...place,
    sessionId: null,
    sessionLinkId: null,
    notice: { message: line.message },
    ...(line.inReaderLocale ? { readerSlackUserId: line.slackUserId } : {}),
  });
}
