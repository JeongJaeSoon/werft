import {
  DEFAULT_USER_LOCALE,
  isSlackNoticeName,
  linkedWords,
  SLACK_NOTICE_SIGNS,
  type SlackNoticeName,
  slackLineLink,
  slackNoticeShown,
} from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { slackContextLine, slackTextSections } from "./slack-sections.ts";

/** The line a notice's definition has for its link; null where it has none. */
export function slackOwnLink({
  tells,
  locale = DEFAULT_USER_LOCALE,
  link_url = "",
}: SurfaceOutboxBody): string | null {
  if (tells === undefined || !isSlackNoticeName(tells)) return null;
  const line = slackLineLink(tells);
  return line && linkedWords(line[locale], link_url);
}

/** `text` opened with the notice's sign, for a card that draws its own blocks. */
export const slackSigned = (tells: SlackNoticeName, text: string) =>
  `${SLACK_NOTICE_SIGNS[slackNoticeShown(tells).sign]} ${text}`;

/** A fact under an answer: a grey line, with its notice's sign when it is one. */
export function slackFactLine(
  tells: SlackNoticeName | null,
  mrkdwn: string,
  guard: (text: string) => string = (text) => text,
): unknown[] {
  const text = guard(
    tells === null || !isSlackNoticeName(tells)
      ? mrkdwn
      : slackSigned(tells, mrkdwn),
  );
  const grey = slackContextLine(text);
  return grey === null ? (slackTextSections(text) ?? []) : [grey];
}

/**
 * Escaped mrkdwn Werft says, as the notice it is: opened with its sign, in one
 * grey line, or as a message when it is a person's turn. The guard reads it
 * again, as the render joined it. The sign is in the blocks alone, for the
 * post's text is what a screen reader says. A row from before notices had
 * names, or with one this release does not know, is a note.
 */
export function slackWerftSaid(
  tells: SlackNoticeName | undefined,
  mrkdwn: string,
  guard: (text: string) => string = (text) => text,
): unknown[] | null {
  const shown =
    tells === undefined || !isSlackNoticeName(tells)
      ? null
      : slackNoticeShown(tells);
  const text = guard(`${SLACK_NOTICE_SIGNS[shown?.sign ?? "note"]} ${mrkdwn}`);
  const grey = shown?.look === "message" ? null : slackContextLine(text);
  // Longer than a grey line holds, it goes as a message.
  return grey === null ? slackTextSections(text) : [grey];
}
