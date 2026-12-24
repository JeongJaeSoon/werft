import {
  CHANNEL_INTRODUCTION_HISTORY_MAX,
  CHANNEL_INTRODUCTION_HISTORY_MS,
  type ChannelIntroductionAbout,
  type ChannelIntroductionMessage,
} from "@werft-ai/platform";
import type {
  SlackChannelHistoryApi,
  SlackChannelMessage,
} from "./slack-config-api.ts";

// A Slack ts of an epoch millisecond: its second, and the rest as micros.
const tsOf = (at: number) => (at / 1000).toFixed(6);

/**
 * Whether a channel's top message is a person's own words: written by a
 * user, not by an app or a bot, not a join or any other event Slack posts,
 * and not a thread's reply sent to the channel too.
 */
export function slackPersonMessage(message: SlackChannelMessage): boolean {
  return (
    message.user !== undefined &&
    message.botId === undefined &&
    message.subtype === undefined &&
    (message.threadTs === undefined || message.threadTs === message.ts) &&
    message.text.trim() !== ""
  );
}

/**
 * What a channel is, and its people's messages from the week before the
 * invite, the newest `CHANNEL_INTRODUCTION_HISTORY_MAX` of them, oldest
 * first. Read for one turn's input and never stored.
 */
export async function readIntroductionChannel(
  slack: SlackChannelHistoryApi,
  token: string,
  input: { channelId: string; invitedAt: number },
): Promise<{
  about: ChannelIntroductionAbout;
  messages: ChannelIntroductionMessage[];
}> {
  const about = await slack.channelAbout(token, input.channelId);
  const page = await slack.channelHistory(token, {
    channelId: input.channelId,
    oldest: tsOf(input.invitedAt - CHANNEL_INTRODUCTION_HISTORY_MS),
    latest: tsOf(input.invitedAt),
    limit: CHANNEL_INTRODUCTION_HISTORY_MAX,
  });
  const messages = page.messages
    .filter(slackPersonMessage)
    .map((message) => ({
      ts: message.ts,
      slackUserId: message.user as string,
      text: message.text,
    }))
    .sort((a, b) => Number(a.ts) - Number(b.ts));
  return { about, messages };
}
