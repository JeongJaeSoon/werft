import type { UserLocale } from "../access-control/auth.ts";
import {
  type SlackNoticeName,
  slackLineWords,
  slackNoticeShown,
} from "../notices/slack-lines.ts";
import { type SlackNotice, slackNoticeText } from "./slack-notices.ts";

export {
  SLACK_NOTICE_SIGNS,
  type SlackNoticeSign,
} from "../notices/line.ts";
export {
  isSlackNoticeName,
  linkedWords,
  SLACK_NOTICE_NAMES,
  SLACK_STANDING_NAMES,
  type SlackLineCase,
  type SlackLineName,
  type SlackNoticeKind,
  type SlackNoticeMessage,
  type SlackNoticeName,
  type SlackNoticeShown,
  type SlackSaidOf,
  type SlackStandingName,
  type SlackStandingRule,
  type SlackWordedName,
  slackLineLink,
  slackLineSentences,
  slackLineText,
  slackLineWords,
  slackNoticeMayFallToThread,
  slackNoticeOpensSession,
  slackNoticeShown,
  slackNoticeUntil,
} from "../notices/slack-lines.ts";

/** Words with the notice they are. */
export type SlackSaid = { tells: SlackNoticeName; text: string };

export const slackNoticeSaid = (
  locale: UserLocale,
  notice: SlackNotice,
): SlackSaid => ({
  tells: notice.message,
  text: slackNoticeText(locale, notice),
});

/**
 * What the thread is told of a notice one person alone reads; null where the
 * notice leaves the thread out. For the lines with nothing to fill in.
 */
export function slackEveryoneSaid(
  locale: UserLocale,
  tells: SlackNoticeName,
): SlackSaid | null {
  const { everyone } = slackNoticeShown(tells);
  return everyone === null
    ? null
    : { tells: everyone, text: slackLineWords(everyone)[locale] };
}
