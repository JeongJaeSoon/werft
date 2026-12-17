import {
  isRecord,
  MCP_TOOL_PREFIX,
  SLACK_INTERACTION_ACTIONS,
  type UserLocale,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import { THREAD_POST_TOOL } from "@werft-ai/platform";
import {
  button,
  guardSlackCardBlocks,
  keptBy,
  linkOf,
  mention,
  PROMPT_META_BLOCK,
  plain,
  SLACK_OPEN_WEB_ACTION,
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackCardText,
  slackDate,
  slackPromptValue,
} from "./slack-prompts.ts";

/** The post tool as a request names it. */
export const THREAD_POST_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${THREAD_POST_TOOL}`;

// What one plain text holds, and how many of them the card gives the text.
const PIECE_MAX = 3000;
const PIECES_MAX = 4;
/** The longest text the card carries whole. */
export const THREAD_POST_CARD_TEXT_MAX = PIECE_MAX * PIECES_MAX;

const COPY: Readonly<Record<UserLocale, { label: string; onWeb: string }>> = {
  ko: {
    label: "스레드에 올릴 글",
    onWeb:
      "글이 길거나 여기에 그대로 보일 수 없어 Slack에서는 답할 수 없어요. 웹에서 글 전체를 보고 답해 주세요",
  },
  ja: {
    label: "スレッドに投稿する文章",
    onWeb:
      "文章が長いか、ここにそのまま表示できないため、Slackでは回答できません。Webで全文を確認して回答してください",
  },
  en: {
    label: "Text to post to the thread",
    onWeb:
      "This text is too long, or cannot be shown here as it is, to answer in Slack. Read the whole text on the web and answer there",
  },
};

/**
 * The text in pieces one plain text each holds, cut at line ends where it
 * can; null when the card cannot carry all of it as it is.
 */
function wholeText(text: string): string[] | null {
  const chars = [...text];
  const pieces: string[] = [];
  for (let from = 0; from < chars.length; ) {
    const window = chars.slice(from, from + PIECE_MAX);
    // The break between two pieces stands for the line end it was cut at.
    const end =
      from + window.length < chars.length ? window.lastIndexOf("\n") : -1;
    const piece = end > 0 ? window.slice(0, end) : window;
    from += end > 0 ? end + 1 : window.length;
    // Slack refuses a text of nothing but space.
    if (piece.join("").trim() === "" || pieces.length === PIECES_MAX) {
      return null;
    }
    pieces.push(piece.join(""));
  }
  return pieces.length === 0 ? null : pieces;
}

/**
 * The card for a call of the post tool, to the one person who may answer it:
 * the whole text that an allow posts, since an allow is good for that very
 * input alone. A text the card cannot carry whole and as written (too long,
 * changed by the guard, or an input that is not a text) gets no button: it
 * is answered on the web, where all of it is shown. Never allowed for the
 * session. Null for any other request.
 */
export function slackThreadPostCard(
  prompt: SlackPrompt,
  options: SlackPromptMessageOptions,
): { text: string; blocks: unknown[] } | null {
  if (prompt.kind !== "permission") return null;
  if (prompt.tool !== THREAD_POST_REQUEST_TOOL) return null;
  const prompts = SLACK_PROMPT_MESSAGES[options.locale];
  const copy = COPY[options.locale];
  const kept =
    options.guard === undefined
      ? (text: string) => text
      : keptBy(options.guard);
  const { input, classifier } = prompt;
  const text =
    isRecord(input) &&
    Object.keys(input).length === 1 &&
    typeof input.text === "string"
      ? input.text
      : null;
  const pieces = text === null || kept(text) !== text ? null : wholeText(text);
  const whole = pieces?.every((piece) => kept(piece) === piece) ? pieces : null;
  const title =
    classifier === undefined
      ? prompts.permissionTitle
      : prompts.classifierTitle[classifier.verdict];
  const who =
    options.requesterSlackUserId === null
      ? ""
      : mention(options.requesterSlackUserId);
  const link = linkOf(options.linkUrl ?? null);
  const value = slackPromptValue(prompt);
  const blocks: unknown[] = [
    {
      type: "section",
      text: { type: "mrkdwn", text: `${who ? `${who} ` : ""}*${title}*` },
    },
    { type: "section", text: plain(copy.label) },
    ...(whole === null
      ? [{ type: "section", text: plain(copy.onWeb) }]
      : whole.map((piece) => ({ type: "section", text: plain(piece) }))),
  ];
  if (classifier !== undefined) {
    blocks.push(
      {
        type: "section",
        text: plain(
          classifier.verdict === "blocked"
            ? prompts.classifierReason.replace(
                "{reason}",
                () => classifier.reason,
              )
            : prompts.classifierUnavailableReason,
        ),
      },
      { type: "context", elements: [plain(prompts.classifierOnce)] },
    );
  }
  if (whole !== null) {
    blocks.push({
      type: "actions",
      elements: [
        button(
          prompts.allow,
          SLACK_INTERACTION_ACTIONS.permissionAllow,
          value,
          "primary",
        ),
        button(
          prompts.deny,
          SLACK_INTERACTION_ACTIONS.permissionDeny,
          value,
          "danger",
        ),
      ],
    });
  } else if (link !== null) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: SLACK_OPEN_WEB_ACTION,
          text: plain(prompts.link, 75),
          url: link,
        },
      ],
    });
  }
  const meta = [
    prompts.expires.replace("{time}", slackDate(prompt.expiresAt)),
    ...(link === null ? [] : [`<${link}|${prompts.link}>`]),
  ];
  blocks.push({
    type: "context",
    block_id: PROMPT_META_BLOCK,
    elements: [{ type: "mrkdwn", text: meta.join(" · ") }],
  });
  return {
    text: slackCardText({
      locale: options.locale,
      title,
      mentionSlackUserId: options.requesterSlackUserId,
      lines: [copy.label],
      linkUrl: link,
      ...(options.guard === undefined ? {} : { guard: options.guard }),
    }),
    blocks: guardSlackCardBlocks(blocks, options.guard),
  };
}
