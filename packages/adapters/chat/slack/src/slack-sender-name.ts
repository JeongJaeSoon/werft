import {
  ASSISTANT_NAMES,
  DEFAULT_USER_LOCALE,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceOutboxFrom } from "@werft-ai/platform";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";

/** Slack shows no more of a post's `username` than this many characters. */
export const SLACK_USERNAME_MAX = 50;

/**
 * The face of Werft's own lines, a grey W. Slack fetches it itself, so it is on
 * the public docs site (`apps/docs/public`) and not on an installation.
 */
export const SLACK_WERFT_ICON_URL =
  "https://jeongjaesoon.github.io/werft/werft-notice-512.png";

/** What opens a line of Werft's own where the app may not set a name. */
export const SLACK_WERFT_UNNAMED: Readonly<Record<UserLocale, string>> = {
  ko: "Werft 안내 · ",
  ja: "Werft のお知らせ · ",
  en: "Werft notice · ",
};

const ASSISTANTS: ReadonlySet<string | undefined> = new Set(
  Object.values(ASSISTANT_NAMES),
);

/** One line of at most `max` characters, its cut marked with "…". */
export function slackNameWithin(value: string, max: number): string {
  const chars = [...value.replace(/\s+/g, " ").trim()];
  return chars.length <= max
    ? chars.join("")
    : `${chars.slice(0, max - 1).join("")}…`;
}

type PostedAs =
  | { agentName: string | null; taskTitle?: string | null }
  | null
  | undefined;

/**
 * The name an agent's post goes out under: "agent [task]" for a task, the
 * agent alone otherwise. A title too long to fit is cut inside its brackets;
 * a name that leaves it no room goes alone. Null with no name.
 */
export function slackAgentSender(postedAs: PostedAs): string | null {
  const name = slackNameWithin(postedAs?.agentName ?? "", SLACK_USERNAME_MAX);
  if (name === "") return null;
  const title = [...(postedAs?.taskTitle?.replace(/\s+/g, " ").trim() ?? "")];
  // " [" and "]" around the title, and "…" when it is cut.
  const room = SLACK_USERNAME_MAX - [...name].length - 3;
  // A cut title needs room for one character and its "…".
  if (title.length === 0 || (title.length > room && room < 2)) return name;
  return `${name} [${slackNameWithin(title.join(""), room)}]`;
}

/** Whose name and face a post asks for, and what it says when refused them. */
export type SlackPostSender = {
  username: string;
  iconUrl?: string;
  /** Put ahead of the words of a post that goes out as the app. */
  unnamed?: string;
};

/**
 * Who a post goes out as: the agent under its name and the app's own face, or
 * Werft as "Werft · agent [task]" with a face of its own; of the assistant's
 * work, as "Werft · 비서 [task]".
 */
export function slackPostSender(
  from: SurfaceOutboxFrom,
  postedAs: PostedAs,
  locale: UserLocale | undefined,
): SlackPostSender | null {
  if (from !== "werft") {
    const username = slackAgentSender(postedAs);
    return username === null ? null : { username };
  }
  const name = postedAs?.agentName?.trim();
  // The assistant's own name starts with Werft's.
  const agent = ASSISTANTS.has(name) ? name?.slice("Werft ".length) : name;
  return {
    username:
      slackAgentSender({
        ...postedAs,
        agentName: agent ? `Werft · ${agent}` : "Werft",
      }) ?? "Werft",
    iconUrl: SLACK_WERFT_ICON_URL,
    unnamed: SLACK_WERFT_UNNAMED[locale ?? DEFAULT_USER_LOCALE],
  };
}

export const missingScope = (response: SlackSendResponse) =>
  typeof response.body === "object" &&
  response.body !== null &&
  (response.body as { error?: unknown }).error === "missing_scope";

type Words = { text: string; blocks?: unknown[] };

/** The post with `opening` ahead of its words, in its text and first block. */
export function slackOpenedWith<Input extends Words>(
  input: Input,
  opening: string,
): Input {
  const text = `${opening}${input.text}`;
  const [first, ...rest] = input.blocks ?? [];
  if (first === undefined) return { ...input, text };
  const block = first as {
    type?: string;
    text?: { type?: string; text?: string };
    elements?: { type?: string; text?: string }[];
  };
  const opened = <T extends { text?: string }>(words: T): T => ({
    ...words,
    text: `${opening}${words.text}`,
  });
  const [lead, ...others] = block.elements ?? [];
  const at =
    block.type === "section" && block.text?.text !== undefined
      ? [{ ...block, text: opened(block.text) }]
      : block.type === "context" && lead?.text !== undefined
        ? [{ ...block, elements: [opened(lead), ...others] }]
        : [
            {
              type: "context",
              elements: [
                { type: "plain_text", text: opening.replace(/ · $/, "") },
              ],
            },
            first,
          ];
  return { ...input, text, blocks: [...at, ...rest] };
}

/**
 * Posts as `sender`. Slack posts nothing when it refuses the name to an app
 * without `chat:write.customize`; the post then goes once more as the app,
 * opened with the sender's `unnamed` words, and so do the ones after it. Null
 * posts as the app from the start.
 */
export function slackNamedPost<Input extends Words>(
  post: (
    input: Input & { username?: string; iconUrl?: string },
  ) => Promise<SlackSendResponse>,
  sender: SlackPostSender | null,
): (input: Input) => Promise<SlackSendResponse> {
  let named = sender !== null;
  return async (input) => {
    if (sender === null) return post(input);
    const { unnamed, ...as } = sender;
    if (named) {
      const response = await post({ ...input, ...as });
      if (!missingScope(response)) return response;
      named = false;
    }
    return post(
      unnamed === undefined ? input : slackOpenedWith(input, unnamed),
    );
  };
}

/** Slack's answers that an ephemeral will not reach its person on a retry. */
export const EPHEMERAL_UNREACHABLE: ReadonlySet<string> = new Set([
  "user_not_in_channel",
  "user_not_found",
]);

/** A line of Werft's own that one person alone sees. */
export async function postWerftEphemeral(
  deps: {
    slack: Pick<SlackBotSender, "postEphemeral">;
    agentName(agentId: string): Promise<string | null>;
  },
  from: { botToken: string; agentId: string; locale: UserLocale },
  input: Parameters<SlackBotSender["postEphemeral"]>[1],
): Promise<SlackSendResponse> {
  const agentName = await deps.agentName(from.agentId);
  return slackNamedPost(
    (named: typeof input) => deps.slack.postEphemeral(from.botToken, named),
    slackPostSender("werft", { agentName }, from.locale),
  )(input);
}
