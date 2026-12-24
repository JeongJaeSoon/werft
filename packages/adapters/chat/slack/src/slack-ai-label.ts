import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceAiLabel } from "@werft-ai/platform";
import { slackChannelsReadLine } from "./slack-channels-read-line.ts";

const WORDS: Readonly<
  Record<UserLocale, { agent: string; requested: (name: string) => string }>
> = {
  ko: { agent: "AI 에이전트 · Werft", requested: (name) => `${name} 님 요청` },
  ja: {
    agent: "AIエージェント · Werft",
    requested: (name) => `${name} さんの依頼`,
  },
  en: {
    agent: "AI agent · Werft",
    requested: (name) => `Requested by ${name}`,
  },
};

// A name past this is cut: the line stays one short line.
const NAME_MAX = 80;

/**
 * The line an agent's post ends with: written by AI, and for whom when a person
 * asked. The one place it is worded.
 */
export function slackAiLabelText(
  locale: UserLocale | undefined,
  requestedBy?: string,
): string {
  const words = WORDS[locale ?? DEFAULT_USER_LOCALE];
  const name = [...(requestedBy?.replace(/\s+/g, " ").trim() ?? "")];
  if (name.length === 0) return words.agent;
  const shown =
    name.length <= NAME_MAX
      ? name.join("")
      : `${name.slice(0, NAME_MAX - 1).join("")}…`;
  return `${words.agent} · ${words.requested(shown)}`;
}

/** The line as a context block: plain text, so a name is never a link or mention. */
export function slackAiLabelBlock(
  locale: UserLocale | undefined,
  requestedBy?: string,
): unknown {
  return {
    type: "context",
    elements: [
      {
        type: "plain_text",
        text: slackAiLabelText(locale, requestedBy),
        emoji: false,
      },
    ],
  };
}

/**
 * The line for a post's text, which Slack parses: without the name, as no
 * escape stops Slack linking a bare URL in one. The block carries the name.
 */
function slackAiLabelMrkdwn(locale: UserLocale | undefined): string {
  return slackAiLabelText(locale);
}

/**
 * The blocks with the AI line last, and above it the channels the answer was
 * made from; as they are without one.
 */
export function withSlackAiLabel(
  blocks: unknown[],
  locale: UserLocale | undefined,
  label: SurfaceAiLabel | undefined,
): unknown[] {
  if (label === undefined) return blocks;
  return [
    ...blocks,
    ...(label.channelsRead === undefined
      ? []
      : [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: slackChannelsReadLine(label.channelsRead, locale),
              },
            ],
          },
        ]),
    slackAiLabelBlock(locale, label.requestedBy ?? undefined),
  ];
}

/** The line as a post's text takes it after its own words; "" without one. */
export function slackAiLabelSuffix(
  locale: UserLocale | undefined,
  label: SurfaceAiLabel | undefined,
): string {
  if (label === undefined) return "";
  const read =
    label.channelsRead === undefined
      ? ""
      : `${slackChannelsReadLine(label.channelsRead, locale)}\n`;
  return `\n\n${read}${slackAiLabelMrkdwn(locale)}`;
}
