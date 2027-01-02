import {
  type SlackNoticeName,
  type SlackSaid,
  slackLineText,
  type UserLocale,
} from "@werft-ai/contracts";
import { SLACK_PROMPT_MESSAGES, type SlackPrompt } from "./slack-prompts.ts";
import {
  SLACK_SETTLED_TELLS,
  type SlackPromptResult,
} from "./slack-settled-result.ts";

/** Whose words a request's card is: a question is the agent's own. */
export const slackPromptSays = (
  prompt: Pick<SlackPrompt, "kind">,
  tells: SlackNoticeName = "request.permission",
) => (prompt.kind === "question" ? { from: "agent" as const } : { tells });

/** How a request was settled, to the one who settled it. */
export const slackSettledSaid = (
  locale: UserLocale,
  result: SlackPromptResult,
): SlackSaid => ({
  tells: SLACK_SETTLED_TELLS[result],
  text: SLACK_PROMPT_MESSAGES[locale].settled[result],
});

/** That it was settled before, to one who pressed after. */
export const slackAlreadySaid = (
  locale: UserLocale,
  state: SlackPromptResult | "open",
): SlackSaid => ({
  tells: "request.already",
  text: slackLineText(
    locale,
    "request.already",
    {},
    state === "open" ? "closed" : state,
  ),
});

export const slackUnavailableSaid = (locale: UserLocale): SlackSaid => ({
  tells: "request.unavailable",
  text: slackLineText(locale, "request.unavailable", {}),
});
