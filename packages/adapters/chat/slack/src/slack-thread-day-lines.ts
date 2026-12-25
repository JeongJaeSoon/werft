import type { SlackNoticeMessage, SlackUserKind } from "@werft-ai/contracts";
import {
  type LifecycleStop,
  lifecycleStopOf,
  type TableHandling,
} from "@werft-ai/platform";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";

/** The line for a mention the agent's own stop leaves unheard. */
const UNHEARD_MENTION_NOTICE: Partial<
  Record<LifecycleStop, SlackNoticeMessage>
> = {
  agent_inactive: "agentInactive",
  workspace_stopped: "workspaceStopped",
};

/**
 * The line a mention or a DM with no work bound to its thread gets for the
 * table's handling. Only where the bot may still speak: an agent stop over a
 * channel archived, left or waiting for approval says nothing there. A DM's
 * line of a stop is only for someone who may use the agent.
 */
export function unheardMentionNotice(
  dm: boolean,
  handling: TableHandling,
  place: {
    agentActive: boolean;
    channelState: string;
    workspaceStopped?: boolean;
  },
  live: { mode: string; status: string },
): SlackNoticeMessage | undefined {
  if (dm && live.mode === "off") return "dmOff";
  if (handling === "drop_with_off_notice") return "channelOff";
  const stop = lifecycleStopOf(place, live);
  if (handling !== "lifecycle_stopped" || stop === null) return undefined;
  if (stop === "pending_approval") return "pendingApproval";
  return lifecycleStopOf(
    { ...place, agentActive: true, workspaceStopped: false },
    live,
  ) === null
    ? UNHEARD_MENTION_NOTICE[stop]
    : undefined;
}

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

/** How a line said once a day is said: see `lineOnceADay`. */
export type DayLineHow = Pick<
  Parameters<typeof lineOnceADay>[1],
  "alone" | "inReaderLocale" | "agentStop"
>;

/**
 * A line once a UTC day per person and line in the channel, whichever
 * thread they write in. `alone`: said to the writer alone, for `reason`;
 * else in the thread for all there, in the writer's language when
 * `inReaderLocale`, the deployment's otherwise. With `agentStop`, the line of
 * a paused agent is said once more that day for each time it was paused.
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
    agentStop?: string | undefined;
    /** See `SlackNoticeRecord`; only an `alone` line has it. */
    aloneInChannel?: true;
  },
): Promise<void> {
  const day = new Date(Number(line.ts) * 1000).toISOString().slice(0, 10);
  const stop =
    line.message === "agentInactive" && line.agentStop !== undefined
      ? `:${line.agentStop}`
      : "";
  const place = {
    workspaceId: line.workspaceId,
    agentId: line.agentId,
    installationId: line.installationId,
    slackAppId: line.slackAppId,
    teamId: line.teamId,
    channelId: line.channelId,
    threadTs: line.threadTs,
    onceKey: `${line.installationId}:${line.channelId}:${line.slackUserId}:${line.message}:${day}${stop}`,
  };
  if (line.alone !== undefined) {
    const { reason, linkUrl } = line.alone;
    return notices.record({
      ...place,
      slackUserId: line.slackUserId,
      reason,
      ...(line.aloneInChannel ? { aloneInChannel: true as const } : {}),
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
