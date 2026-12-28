import {
  DEFAULT_USER_LOCALE,
  type SlackSaid,
  type SlackWerftWord,
  slackMessageUrl,
  slackOwnAccountText,
  slackWerftWord,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceOutboxBody,
  SurfaceOutboxDelivery,
  SurfacePostFoot,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { slackPermalinkOf } from "./slack-permalink.ts";
import { slackUnreadFilesNote } from "./slack-progress-message.ts";
import { escapeMrkdwn, mention } from "./slack-prompts.ts";

// Werft's line under an agent's reply or question: whom the work waits for,
// and one way back to the post that tells the rest.

type FootLine = NonNullable<SurfaceOutboxBody["foot"]>;

const WAIT_WORDS: Readonly<
  Record<"question" | "review", readonly [SlackWerftWord, SlackWerftWord]>
> = {
  question: ["answerWait", "answerWaitOf"],
  review: ["reviewWait", "reviewWaitOf"],
};

// Everyone in the thread reads it: whom the work waits for, never what for or
// what they chose.
const askedLine = (asked: SurfacePostFoot["asked"], locale: UserLocale) =>
  asked === null
    ? ""
    : slackOwnAccountText(
        locale,
        asked.state === "stopped" ? "stopped" : "waiting",
        { name: mention(asked.slackUserId) },
      );

export type SlackPostFootReader = (
  post: { id: string; channelId: string; locale: UserLocale | undefined },
  botToken: string,
) => Promise<{
  rendered: SurfacePostFoot["rendered"];
  /** Null when there is nothing to say under it. */
  foot: FootLine | null;
  /** What Werft says in place of the post's own words. */
  instead?: SlackSaid;
  /** The post was to stand until its answer came, which it did. */
  gone?: true;
} | null>;

export function createSlackPostFoot(deps: {
  posts: Pick<SurfaceOutboxDelivery, "postFoot">;
  slack: Pick<SlackBotApi, "permalink">;
  logger: Pick<SlackInboxLogger, "warn">;
}): SlackPostFootReader {
  return async ({ id, channelId, locale = DEFAULT_USER_LOCALE }, botToken) => {
    const said = (await deps.posts.postFoot?.(id)) ?? null;
    if (said === null) return null;
    if (said.asked?.alone) {
      return {
        rendered: said.rendered,
        foot: null,
        instead: {
          tells:
            said.asked.state === "stopped"
              ? "account.stopped"
              : "account.asked",
          text: askedLine(said.asked, locale),
        },
        ...(said.asked.state === "done" ? { gone: true } : {}),
      };
    }
    const { waits, questionTs, progressTs } = said;
    const [word, ts] =
      waits?.for === "question" && questionTs !== null
        ? (["seeQuestion", questionTs] as const)
        : (["seeProgress", progressTs] as const);
    const [unnamed, named] = WAIT_WORDS[waits?.for ?? "question"];
    const wait =
      waits === null
        ? askedLine(said.asked, locale)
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
    if (ts === null) {
      return { rendered: said.rendered, foot: text === "" ? null : { text } };
    }
    // Slack's own link opens the post inside its thread, on a phone too.
    const url =
      (await slackPermalinkOf(deps, botToken, { channelId, ts }, { id })) ??
      slackMessageUrl(channelId, ts);
    return {
      rendered: said.rendered,
      foot: { text, link: { url, label: slackWerftWord(locale, word) } },
    };
  };
}
