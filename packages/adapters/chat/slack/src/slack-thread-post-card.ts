import {
  isRecord,
  SLACK_INTERACTION_ACTIONS,
  type SlackOwnAccountWord,
  slackAccountUsedLine,
  slackOwnAccountText,
  type UserLocale,
} from "@werft-ai/contracts";
import { THREAD_POST_REQUEST_TOOL } from "@werft-ai/platform";
import { holdsUnseen, showsHidden } from "@werft-ai/system";
import { slackShowsNothing } from "./outbox-delivery.ts";
import { ownAccountWordAt } from "./slack-account-ask.ts";
import {
  type SlackTextGuard,
  slackAnswerBlocks,
  slackOutboxText,
} from "./slack-outbox-render.ts";
import {
  button,
  linkOf,
  plain,
  type SlackPrompt,
  slackPromptValue,
} from "./slack-prompts.ts";

/** The longest answer the card carries whole, as Slack is sent it. */
export const THREAD_POST_CARD_TEXT_MAX = 12_000;
// A message holds 50 blocks, and the card's own are six and that line.
const ANSWER_BLOCKS_MAX = 40;

/**
 * The text as a thread would show it; "long" when a card cannot hold it
 * whole, and null for one that is not what would be posted.
 */
export function slackTextWhole(
  text: unknown,
  guard: SlackTextGuard,
): unknown[] | "long" | null {
  if (typeof text !== "string") return null;
  // As the row of a post is rendered: its text guarded, then drawn.
  // The input is the redacted copy: with a part of it hidden, it is not what
  // would be posted, and the post is refused.
  if (showsHidden(text)) return null;
  // Nor is one refused for what its reader would not see of it.
  if (holdsUnseen(text)) return null;
  if (slackShowsNothing(text, guard)) return null;
  const body = { text: guard(text) };
  if (body.text.trim() === "") return null;
  if (slackOutboxText(body, guard).length > THREAD_POST_CARD_TEXT_MAX) {
    return "long";
  }
  const blocks = slackAnswerBlocks(body, guard);
  // No blocks: a piece of it that cannot be cut is over what one block holds.
  if (blocks === null || blocks.length > ANSWER_BLOCKS_MAX) return "long";
  return blocks.length === 0 ? null : blocks;
}

/**
 * The card for a call of the post tool, to the one person who may answer it:
 * the whole post, drawn as the thread would show it, since an allow posts
 * just that. What the card cannot show whole has no button to post it and is
 * answered on the web; a line says so where a post too long for it would
 * stand. Null for any other request.
 */
export function slackThreadPostCard(
  prompt: SlackPrompt,
  options: {
    locale: UserLocale;
    /** Where an allow posts it. */
    threadTs: string;
    /** Whose accounts the post was made with, as its last line will say. */
    used: { slackUserId: string; servers: readonly string[] };
    linkUrl?: string;
    guard: SlackTextGuard;
  },
): { text: string; blocks: unknown[] } | null {
  if (prompt.kind !== "permission") return null;
  if (prompt.tool !== THREAD_POST_REQUEST_TOOL) return null;
  const say = (word: SlackOwnAccountWord) =>
    slackOwnAccountText(
      options.locale,
      ownAccountWordAt(options.threadTs, word),
    );
  const link = linkOf(options.linkUrl ?? null);
  const value = slackPromptValue(prompt);
  // An allow is good for this very input: anything beside the text would go
  // unseen.
  const { input } = prompt;
  const answer =
    isRecord(input) && Object.keys(input).length === 1
      ? slackTextWhole(input.text, options.guard)
      : null;
  const shown = Array.isArray(answer);
  const divider = { type: "divider" };
  const small = (text: string) => ({
    type: "context",
    elements: [{ type: "mrkdwn", text }],
  });
  const used =
    options.used.servers.length === 0
      ? []
      : [small(slackAccountUsedLine(options.locale, options.used))];
  const post = shown
    ? [divider, ...answer, ...used, divider]
    : answer === "long"
      ? [{ type: "section", text: { type: "mrkdwn", text: say("holdLong") } }]
      : [];
  const buttons = [
    ...(!shown
      ? []
      : [
          button(
            say("post"),
            SLACK_INTERACTION_ACTIONS.threadPostAllow,
            value,
            "primary",
          ),
          button(say("drop"), SLACK_INTERACTION_ACTIONS.threadPostDeny, value),
        ]),
    ...(link === null
      ? []
      : [
          {
            type: "button",
            action_id: SLACK_INTERACTION_ACTIONS.threadPostOpen,
            text: plain(say("reopen")),
            url: link,
          },
        ]),
  ];
  return {
    text: say("holdQ"),
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: `*${say("holdQ")}*` },
      },
      ...post,
      small(say("seen")),
      ...(buttons.length === 0 ? [] : [{ type: "actions", elements: buttons }]),
    ],
  };
}
