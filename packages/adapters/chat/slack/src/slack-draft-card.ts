import {
  type AssistantDraft,
  draftCardWords,
  isRecord,
  SEND_DRAFT_REQUEST_TOOL,
  SLACK_INTERACTION_ACTIONS,
} from "@werft-ai/contracts";
import { isSafeLink } from "./slack-presentation.ts";
import {
  button,
  guardSlackCardBlocks,
  plain,
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackCardText,
  slackPromptMessage,
  slackPromptMeta,
  slackPromptValue,
} from "./slack-prompts.ts";
import { slackTextWhole } from "./slack-thread-post-card.ts";

/** The card a request is asked with in a thread. */
export function slackRequestCard(
  prompt: SlackPrompt,
  options: SlackPromptMessageOptions,
): { text: string; blocks: unknown[] } {
  const draft =
    prompt.kind === "permission" &&
    prompt.tool === SEND_DRAFT_REQUEST_TOOL &&
    // One auto mode refused is sent from no card.
    prompt.classifier === undefined
      ? prompt.context.draft
      : undefined;
  return prompt.kind === "question" || draft === undefined
    ? slackPromptMessage(prompt, options)
    : slackDraftCard(prompt, draft, options);
}

/**
 * The card for a text the assistant would send in its person's name: the
 * whole text, where it goes and who reads it there, since pressing send sends
 * just that. A text it cannot show whole is sent from the web.
 */
function slackDraftCard(
  prompt: Extract<SlackPrompt, { kind: "permission" }>,
  draft: AssistantDraft,
  options: SlackPromptMessageOptions,
): { text: string; blocks: unknown[] } {
  const { locale, requesterSlackUserId, linkUrl } = options;
  const guard = options.guard ?? ((text: string) => text);
  const words = draftCardWords(draft, locale);
  const copy = SLACK_PROMPT_MESSAGES[locale];
  const title = words.title ?? copy.permissionTitle;
  const link = linkUrl !== undefined && isSafeLink(linkUrl) ? linkUrl : null;
  // Anything beside these would go unseen, and be allowed with them.
  const text =
    isRecord(prompt.input) &&
    Object.keys(prompt.input).sort().join() === "draft_id,message"
      ? prompt.input.message
      : null;
  const shown = slackTextWhole(text, guard);
  const whole = Array.isArray(shown);
  const value = slackPromptValue(prompt);
  const divider = { type: "divider" };
  const small = (said: string) => ({
    type: "context",
    elements: [plain(said)],
  });
  return {
    text: slackCardText({
      locale,
      title,
      mentionSlackUserId: requesterSlackUserId,
      lines: [words.readers],
      linkUrl: link,
      guard,
    }),
    blocks: guardSlackCardBlocks(
      [
        { type: "section", text: plain(title) },
        ...(whole ? [divider, ...shown, divider] : []),
        small(words.readers),
        ...(whole ? [] : [small(copy.answerOnWeb)]),
        {
          type: "actions",
          elements: [
            ...(whole
              ? [
                  button(
                    words.send,
                    SLACK_INTERACTION_ACTIONS.permissionAllow,
                    value,
                    "primary",
                  ),
                ]
              : []),
            button(words.drop, SLACK_INTERACTION_ACTIONS.permissionDeny, value),
          ],
        },
        slackPromptMeta(prompt.expiresAt, link, locale),
      ],
      options.guard,
    ),
  };
}
