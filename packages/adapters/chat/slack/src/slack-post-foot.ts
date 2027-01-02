import {
  DEFAULT_USER_LOCALE,
  type SlackSaid,
  type SlackWerftWord,
  slackAccountSaid,
  slackMessageUrl,
  slackWerftWord,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceFootLine,
  SurfaceOutboxDelivery,
  SurfacePostFoot,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { slackPermalinkOf } from "./slack-permalink.ts";
import { slackUnreadFilesNote } from "./slack-progress-message.ts";
import { escapeMrkdwn, mention } from "./slack-prompts.ts";
import { slackSigned } from "./slack-werft-said.ts";

// Werft's line under an agent's reply or question: whom the work waits for,
// one way back to the post that tells the rest, and under a thread's first
// answer the way to the same work on the web.

const WAIT_WORDS: Readonly<
  Record<"question" | "review", readonly [SlackWerftWord, SlackWerftWord]>
> = {
  question: ["answerWait", "answerWaitOf"],
  review: ["reviewWait", "reviewWaitOf"],
};

// Everyone in the thread reads it: whom the work waits for and how it came out,
// never what for nor why. Under words that answered a part, it tells of the
// rest.
const ENDED = {
  working: "account.working",
  kept_private: "account.keptPrivate",
  no_reply: "account.noReply",
  post_failed: "account.postFailed",
  unposted: "account.unposted",
  not_started: "account.notStarted",
  failed: "account.failed",
  stopped: "account.stopped",
  // Goes away with the line it is.
  posted: "account.working",
} as const;

const askedSaid = (
  asked: NonNullable<SurfacePostFoot["asked"]>,
  locale: UserLocale,
): SlackSaid => {
  const name = mention(asked.slackUserId);
  return asked.state === "asked"
    ? slackAccountSaid(locale, "account.asked", { name })
    : slackAccountSaid(
        locale,
        ENDED[asked.state],
        { name },
        asked.alone ? "whole" : "rest",
      );
};

const QUOTE_LENGTH = 200;

// On one line, and with no backtick: a fence left open would take the answer
// below it into the quote's code.
const quoteOf = (words: string | null) => {
  const line = [
    ...(words ?? "").replace(/`+/g, "'").replace(/\s+/g, " ").trim(),
  ];
  return line.length > QUOTE_LENGTH
    ? `${line.slice(0, QUOTE_LENGTH).join("")}…`
    : line.join("");
};

export type SlackPostFootReader = (
  post: { id: string; channelId: string; locale: UserLocale | undefined },
  botToken: string,
) => Promise<{
  rendered: SurfacePostFoot["rendered"];
  /** Null when there is nothing to say under it. */
  foot: SurfaceFootLine | null;
  /** What Werft says in place of the post's own words. */
  instead?: SlackSaid;
  /** The post was to stand until its answer came, which it did. */
  gone?: true;
} | null>;

export function createSlackPostFoot(deps: {
  posts: Pick<SurfaceOutboxDelivery, "postFoot">;
  slack: Pick<SlackBotApi, "permalink">;
  consoleOrigin: string | null;
  logger: Pick<SlackInboxLogger, "warn">;
}): SlackPostFootReader {
  return async ({ id, channelId, locale = DEFAULT_USER_LOCALE }, botToken) => {
    const said = (await deps.posts.postFoot?.(id)) ?? null;
    if (said === null) return null;
    if (said.asked?.alone) {
      return {
        rendered: said.rendered,
        foot: null,
        instead: askedSaid(said.asked, locale),
        ...(said.asked.state === "posted" ? { gone: true } : {}),
      };
    }
    const asked = said.asked && askedSaid(said.asked, locale);
    const { waits, questionTs, progressTs } = said;
    const [word, ts] =
      waits?.for === "question" && questionTs !== null
        ? (["seeQuestion", questionTs] as const)
        : (["seeProgress", progressTs] as const);
    const [unnamed, named] = WAIT_WORDS[waits?.for ?? "question"];
    const wait =
      waits === null
        ? asked === null
          ? ""
          : slackSigned(asked.tells, asked.text)
        : waits.personName === null
          ? slackWerftWord(locale, unnamed)
          : slackWerftWord(locale, named, {
              name: escapeMrkdwn(waits.personName),
            });
    // Where the thread has a progress message, that one's line says it.
    const text =
      wait === "" || progressTs !== null
        ? wait
        : `${wait}${slackUnreadFilesNote(said.unreadFiles, locale)}`;
    const web =
      said.opensSession === null
        ? undefined
        : sessionUrl(deps.consoleOrigin, said.opensSession);
    const quote = quoteOf(said.answers);
    const line = {
      text,
      ...(web && {
        web: { url: web, label: slackWerftWord(locale, "openWeb") },
      }),
      ...(quote !== "" && { quote }),
    };
    if (ts === null) {
      const empty = text === "" && web === undefined && quote === "";
      return { rendered: said.rendered, foot: empty ? null : line };
    }
    // Slack's own link opens the post inside its thread, on a phone too.
    const url =
      (await slackPermalinkOf(deps, botToken, { channelId, ts }, { id })) ??
      slackMessageUrl(channelId, ts);
    return {
      rendered: said.rendered,
      foot: { ...line, link: { url, label: slackWerftWord(locale, word) } },
    };
  };
}
