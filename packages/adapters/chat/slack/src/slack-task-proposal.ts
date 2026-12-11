import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackProposalValue,
  type UserLocale,
} from "@werft-ai/contracts";
import { button, escapeMrkdwn, plain } from "./slack-prompts.ts";

/**
 * A task the agent proposes in a thread on its own: its words as plain text,
 * escaped in the notification text too, so they mention no one, and the
 * [Start] button whoever presses asks for it.
 */
export function slackTaskProposalMessage(input: {
  locale: UserLocale;
  proposalId: string;
  text: string;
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
