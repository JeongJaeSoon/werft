import type {
  SlackNoticeName,
  SlackSaid,
  UserLocale,
} from "@werft-ai/contracts";
import { SLACK_PROMPT_MESSAGES, type SlackPrompt } from "./slack-prompts.ts";
import type { SlackPromptResult } from "./slack-settled-result.ts";

/** What the line of a settled request is, by how it was settled. */
export const SLACK_SETTLED_TELLS = {
  allowed: "request.granted",
  allowedSession: "request.granted",
  answered: "request.granted",
  approved: "request.granted",
  denied: "request.refused",
  rejected: "request.refused",
  expired: "request.over",
  waitEnded: "request.over",
  closed: "request.over",
  stopped: "request.over",
  workspaceStopped: "request.over",
  notPushed: "request.over",
} as const satisfies Record<SlackPromptResult, SlackNoticeName>;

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
  text: SLACK_PROMPT_MESSAGES[locale].already[
    state === "open" ? "closed" : state
  ],
});

export const slackUnavailableSaid = (locale: UserLocale): SlackSaid => ({
  tells: "request.unavailable",
  text: SLACK_PROMPT_MESSAGES[locale].unavailable,
});
