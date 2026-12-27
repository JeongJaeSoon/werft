import {
  DEFAULT_USER_LOCALE,
  SLACK_EMOJI_ASK_SIGNS,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceAiLabel } from "@werft-ai/platform";
import { slackChannelsReadLine } from "./slack-channels-read-line.ts";
import { slackContextLine } from "./slack-sections.ts";

const WORDS: Readonly<
  Record<
    UserLocale,
    {
      agent: string;
      requested: (name: string) => string;
      /** Asked by an emoji on a message. */
      put: (name: string, sign: string) => string;
    }
  >
> = {
  ko: {
    agent: "AI 에이전트 · Werft",
    requested: (name) => `${name} 님 요청`,
    put: (name, sign) => `${name} 님이 ${sign}로 부탁`,
  },
  ja: {
    agent: "AIエージェント · Werft",
    requested: (name) => `${name} さんの依頼`,
    put: (name, sign) => `${name} さんが${sign}で依頼`,
  },
  en: {
    agent: "AI agent · Werft",
    requested: (name) => `Requested by ${name}`,
    put: (name, sign) => `Requested by ${name} with ${sign}`,
  },
};

/** The line of a post; `byWerft`: Werft's own card, which no AI wrote. */
export type SlackAiLabel = SurfaceAiLabel & { byWerft?: true };

/** The line a card of Werft's own ends with: who asked, when a person did. */
export const slackWerftCardLabel = (
  read: SurfaceAiLabel | null | undefined,
): SlackAiLabel => ({ requestedBy: null, ...read, byWerft: true });

// A name past this is cut: the line stays one short line.
const NAME_MAX = 80;

function askedText(
  locale: UserLocale | undefined,
  requestedBy: string | undefined,
  emoji: SurfaceAiLabel["emoji"],
): string {
  const words = WORDS[locale ?? DEFAULT_USER_LOCALE];
  const name = [...(requestedBy?.replace(/\s+/g, " ").trim() ?? "")];
  if (name.length === 0) return "";
  const shown =
    name.length <= NAME_MAX
      ? name.join("")
      : `${name.slice(0, NAME_MAX - 1).join("")}…`;
  return emoji === undefined
    ? words.requested(shown)
    : words.put(shown, SLACK_EMOJI_ASK_SIGNS[emoji]);
}

/**
 * The line an agent's post ends with: written by AI, and for whom when a person
 * asked. The one place it is worded.
 */
export function slackAiLabelText(
  locale: UserLocale | undefined,
  requestedBy?: string,
  emoji?: SurfaceAiLabel["emoji"],
): string {
  const asked = askedText(locale, requestedBy, emoji);
  const { agent } = WORDS[locale ?? DEFAULT_USER_LOCALE];
  return asked === "" ? agent : `${agent} · ${asked}`;
}

/** The line as a context block: plain text, so a name is never a link or mention. */
export function slackAiLabelBlock(
  locale: UserLocale | undefined,
  requestedBy?: string,
  emoji?: SurfaceAiLabel["emoji"],
): unknown {
  return plainLine(slackAiLabelText(locale, requestedBy, emoji));
}

const plainLine = (text: string, ...after: unknown[]) => ({
  type: "context",
  elements: [{ type: "plain_text", text, emoji: false }, ...after],
});

/**
 * The line for a post's text, which Slack parses: without the name, as no
 * escape stops Slack linking a bare URL in one. The block carries the name.
 */
function slackAiLabelMrkdwn(locale: UserLocale | undefined): string {
  return slackAiLabelText(locale);
}

/**
 * What Werft says of the work under a post, as a post's text takes it: after
 * the words that say an AI wrote it, never the name, as above. Under Werft's
 * own card its name says whose words they are.
 */
function slackFootText(
  foot: string,
  locale: UserLocale | undefined,
  label: SlackAiLabel | undefined,
): string {
  if (label?.byWerft) return foot;
  return `${label === undefined ? "Werft" : slackAiLabelMrkdwn(locale)} · ${foot}`;
}

/**
 * The same line as a block. Whoever asked is named beside it, in plain text
 * as above, unless their own post opened the thread and so shows it.
 */
function slackFootBlock(
  foot: string,
  locale: UserLocale | undefined,
  label: SlackAiLabel | undefined,
): unknown {
  // An emoji shows no words of theirs, wherever it was put.
  const asker =
    label?.askedAbove && label.emoji === undefined
      ? null
      : (label?.requestedBy ?? null);
  const said =
    asker === null
      ? ""
      : (label?.byWerft ? askedText : slackAiLabelText)(
          locale,
          asker,
          label?.emoji,
        );
  if (said === "") return slackContextLine(slackFootText(foot, locale, label));
  return plainLine(said, { type: "mrkdwn", text: `· ${foot}`, verbatim: true });
}

/**
 * The blocks with the AI line last, and above it the channels the answer was
 * made from; as they are without one. `foot`: what the line says of the work,
 * as escaped mrkdwn.
 */
export function withSlackAiLabel(
  blocks: unknown[],
  locale: UserLocale | undefined,
  label: SlackAiLabel | undefined,
  foot?: string,
): unknown[] {
  const said = foot === undefined ? null : slackFootBlock(foot, locale, label);
  if (label === undefined) return said === null ? blocks : [...blocks, said];
  if (label.byWerft) {
    const asked = askedText(
      locale,
      label.requestedBy ?? undefined,
      label.emoji,
    );
    const line = said ?? (asked === "" ? null : plainLine(asked));
    return line === null ? blocks : [...blocks, line];
  }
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
    said ??
      slackAiLabelBlock(locale, label.requestedBy ?? undefined, label.emoji),
  ];
}

/** The line as a post's text takes it after its own words; "" without one. */
export function slackAiLabelSuffix(
  locale: UserLocale | undefined,
  label: SlackAiLabel | undefined,
  foot?: string,
): string {
  if (label === undefined || label.byWerft) {
    return foot === undefined
      ? ""
      : `\n\n${slackFootText(foot, locale, label)}`;
  }
  const read =
    label.channelsRead === undefined
      ? ""
      : `${slackChannelsReadLine(label.channelsRead, locale)}\n`;
  return `\n\n${read}${foot === undefined ? slackAiLabelMrkdwn(locale) : slackFootText(foot, locale, label)}`;
}
