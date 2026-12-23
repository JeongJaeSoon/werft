import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackProposalValue,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  button,
  escapeMrkdwn,
  linkElements,
  linkOf,
  mention,
  plain,
} from "./slack-prompts.ts";

// Product copy: how a proposal's post reads once its task's session opened.
const PROPOSAL_STARTED: Readonly<Record<UserLocale, string>> = {
  ko: "시작됨",
  ja: "開始済み",
  en: "Started",
};

/**
 * A task the agent proposes in a thread on its own: its words as plain text,
 * escaped in the notification text too, so they mention no one, and the
 * [Start] button whoever presses asks for it, beside the one that asks the
 * channel to answer only when mentioned. A look-around's card has [Start]
 * alone: its routine runs on whatever the channel hears.
 */
export function slackTaskProposalMessage(input: {
  locale: UserLocale;
  proposalId: string;
  text: string;
  lookAround?: boolean;
}): { text: string; blocks: unknown[] } {
  const value: SlackProposalValue = { p: input.proposalId };
  const section = plain(input.text);
  return {
    text: escapeMrkdwn(section.text),
    blocks: [
      { type: "section", text: section },
      {
        type: "actions",
        elements: [
          button(
            SLACK_NOTICE_MESSAGES[input.locale].proposalStart,
            SLACK_INTERACTION_ACTIONS.proposalStart,
            JSON.stringify(value),
            "primary",
          ),
          ...(input.lookAround
            ? []
            : [
                button(
                  SLACK_NOTICE_MESSAGES[input.locale].listenMentionOnly,
                  SLACK_INTERACTION_ACTIONS.listenMentionOnly,
                  JSON.stringify(value),
                ),
              ]),
        ],
      },
    ],
  };
}

/**
 * The same post once its proposal expired: its words as they were, a line
 * saying it expired, and no [Start] left to press.
 */
export function slackExpiredTaskProposalMessage(input: {
  locale: UserLocale;
  text: string;
}): { text: string; blocks: unknown[] } {
  const section = plain(input.text);
  return {
    text: escapeMrkdwn(section.text),
    blocks: [
      { type: "section", text: section },
      {
        type: "context",
        elements: [plain(SLACK_NOTICE_MESSAGES[input.locale].proposalExpired)],
      },
    ],
  };
}

/**
 * The same post once its task's session opened: its words as they were and
 * one line of who started it and its session, as a settled card's, with no
 * [Start] left to press. A starter with no linked account goes unnamed.
 */
export function slackStartedTaskProposalMessage(input: {
  locale: UserLocale;
  text: string;
  starterSlackUserId: string | null;
  linkUrl: string | null;
}): { text: string; blocks: unknown[] } {
  const section = plain(input.text);
  return {
    text: escapeMrkdwn(section.text),
    blocks: [{ type: "section", text: section }, slackStartedLine(input)],
  };
}

/** The line a started task's post ends with: who started it, and its session. */
export function slackStartedLine(input: {
  locale: UserLocale;
  starterSlackUserId: string | null;
  linkUrl: string | null;
}) {
  const who =
    input.starterSlackUserId === null ? "" : mention(input.starterSlackUserId);
  const label = escapeMrkdwn(PROPOSAL_STARTED[input.locale]);
  return {
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `:white_check_mark: *${label}*${who === "" ? "" : ` · ${who}`}`,
      },
      ...linkElements(linkOf(input.linkUrl), input.locale),
    ],
  };
}
