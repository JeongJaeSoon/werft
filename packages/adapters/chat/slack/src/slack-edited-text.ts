import type { SlackEventCallback } from "@werft-ai/contracts";
import { isStopRequest } from "@werft-ai/platform";
import { mentionsBot, withoutBotMention } from "./slack-mention.ts";
import { slackThreadCommand } from "./slack-thread-commands.ts";

type SlackEvent = SlackEventCallback["event"];

/**
 * Whether the message stops work: a stop word, or `!restart` put to the
 * agent. A bot's is no stop: it keeps its place in its thread.
 */
export function asksStop(event: SlackEvent, botUserId: string): boolean {
  const { text } = event;
  return (
    (event.type === "message" || event.type === "app_mention") &&
    event.bot_id === undefined &&
    typeof text === "string" &&
    (isStopRequest(withoutBotMention(text, botUserId)) ||
      slackThreadCommand(
        { text },
        botUserId,
        event.channel_type === "im" || mentionsBot(text, botUserId),
      )?.name === "restart")
  );
}

/**
 * A stored message with the text of an edit that came before it was taken.
 * Whom it speaks to and what it asks are the edited text's: an app_mention
 * that names the agent no more is a plain message.
 */
export function withEditedText(
  payload: Record<string, unknown>,
  edit: { text: string; at: Date },
  botUserId: string | null,
): {
  payload: Record<string, unknown> & { event: SlackEvent };
  stopWord: boolean;
} {
  // `blocks` hold the words before the edit.
  const { blocks: _, ...stored } = payload.event as SlackEvent;
  const event = {
    ...stored,
    text: edit.text,
    text_edited_at: edit.at.toISOString(),
    ...(stored.type === "app_mention" &&
    botUserId !== null &&
    !mentionsBot(edit.text, botUserId)
      ? { type: "message" }
      : {}),
  } as SlackEvent;
  return {
    payload: { ...payload, event },
    stopWord: botUserId !== null && asksStop(event, botUserId),
  };
}
