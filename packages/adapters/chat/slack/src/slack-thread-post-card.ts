import {
  isRecord,
  MCP_TOOL_PREFIX,
  SLACK_INTERACTION_ACTIONS,
  type SlackOwnAccountWord,
  slackOwnAccountText,
  type UserLocale,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import { THREAD_POST_TOOL, type ThreadPostHold } from "@werft-ai/platform";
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

/** The post tool as a request names it. */
export const THREAD_POST_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${THREAD_POST_TOOL}`;

/** The longest answer the card carries whole, as Slack is sent it. */
export const THREAD_POST_CARD_TEXT_MAX = 12_000;
// A message holds 50 blocks, and the card's own are six.
const ANSWER_BLOCKS_MAX = 40;

const WHY: Readonly<Record<ThreadPostHold, SlackOwnAccountWord>> = {
  guest: "holdGuest",
  admin: "holdAdmin",
  chosen: "holdAll",
  sensitive: "holdWhy",
};

/** The post as the thread would show it; null when the card cannot hold it whole. */
function answerBlocks(input: unknown, guard: SlackTextGuard): unknown[] | null {
  // An allow is good for this very input: anything beside the text would go
  // unseen.
  if (!isRecord(input) || Object.keys(input).length !== 1) return null;
  if (typeof input.text !== "string") return null;
  // As the row of a post is rendered: its text guarded, then drawn.
  const body = { text: guard(input.text) };
  if (body.text.trim() === "") return null;
  if (slackOutboxText(body, guard).length > THREAD_POST_CARD_TEXT_MAX) {
    return null;
  }
  const blocks = slackAnswerBlocks(body, guard);
  return blocks !== null &&
    blocks.length > 0 &&
    blocks.length <= ANSWER_BLOCKS_MAX
    ? blocks
    : null;
}

/**
 * The card for a call of the post tool, to the one person who may answer it:
 * the whole post, drawn as the thread would show it, since an allow posts
 * just that. One the card cannot hold whole has no button to post it: it is
 * answered on the web, where all of it is shown. Null for any other request.
 */
export function slackThreadPostCard(
  prompt: SlackPrompt,
  options: {
    locale: UserLocale;
    hold: ThreadPostHold;
    linkUrl?: string;
    guard: SlackTextGuard;
  },
): { text: string; blocks: unknown[] } | null {
  if (prompt.kind !== "permission") return null;
  if (prompt.tool !== THREAD_POST_REQUEST_TOOL) return null;
  const say = (word: SlackOwnAccountWord) =>
    slackOwnAccountText(options.locale, word);
  const link = linkOf(options.linkUrl ?? null);
  const value = slackPromptValue(prompt);
  const answer = answerBlocks(prompt.input, options.guard);
  const buttons = [
    ...(answer === null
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
  const why = say(WHY[options.hold]);
  const divider = { type: "divider" };
  return {
    text: `${say("holdQ")}\n${why}`,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: `*${say("holdQ")}*\n${why}` },
      },
      ...(answer === null ? [] : [divider, ...answer, divider]),
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: say("seen") }],
      },
      ...(buttons.length === 0 ? [] : [{ type: "actions", elements: buttons }]),
    ],
  };
}
