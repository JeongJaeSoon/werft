import {
  DEFAULT_USER_LOCALE,
  listenUndoneText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  slackOutboxGuard,
  slackOutboxText,
  slackWerftNoticeLine,
} from "./slack-outbox-render.ts";
import { slackContextLine, slackTextSections } from "./slack-sections.ts";

/**
 * The line a channel's "only when mentioned" change left, once it is changed
 * back: its words as they were, who changed it back, and no [Undo].
 */
export function slackListenUndone(input: {
  channelId: string;
  line: { text: string; locale?: UserLocale; mentionUserIds: string[] };
  /** The Slack user who changed it back. */
  slackUserId: string;
  agentOff: boolean;
}): { text: string; blocks: unknown[] } {
  const locale = input.line.locale ?? DEFAULT_USER_LOCALE;
  const { guard } = slackOutboxGuard({
    kind: "listen_change",
    channelId: input.channelId,
  });
  const mention_user_ids = [...input.line.mentionUserIds, input.slackUserId];
  const text = slackOutboxText(
    { text: input.line.text, locale, mention_user_ids },
    guard,
  );
  const said = slackWerftNoticeLine(text, locale, guard);
  const undone = slackContextLine(
    slackOutboxText(
      {
        text: listenUndoneText(locale, {
          person: `<@${input.slackUserId}>`,
          agentOff: input.agentOff,
        }),
        locale,
        mention_user_ids,
      },
      guard,
    ),
  );
  return {
    text,
    blocks: [
      ...(said === null ? (slackTextSections(text) ?? []) : [said]),
      ...(undone === null ? [] : [undone]),
    ],
  };
}
