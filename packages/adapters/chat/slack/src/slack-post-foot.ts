import {
  DEFAULT_USER_LOCALE,
  type SlackWerftWord,
  slackMessageUrl,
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
import { escapeMrkdwn } from "./slack-prompts.ts";

// Werft's line under an agent's reply or question: whom the work waits for,
// and one way back to the post that tells the rest.

type FootLine = NonNullable<SurfaceOutboxBody["foot"]>;

const WAIT_WORDS: Readonly<
  Record<"question" | "review", readonly [SlackWerftWord, SlackWerftWord]>
> = {
  question: ["answerWait", "answerWaitOf"],
  review: ["reviewWait", "reviewWaitOf"],
};

export type SlackPostFootReader = (
  post: { id: string; channelId: string; locale: UserLocale | undefined },
  botToken: string,
) => Promise<{
  rendered: SurfacePostFoot["rendered"];
  /** Null when there is nothing to say under it. */
  foot: FootLine | null;
} | null>;

export function createSlackPostFoot(deps: {
  posts: Pick<SurfaceOutboxDelivery, "postFoot">;
  slack: Pick<SlackBotApi, "permalink">;
  logger: Pick<SlackInboxLogger, "warn">;
}): SlackPostFootReader {
  return async ({ id, channelId, locale = DEFAULT_USER_LOCALE }, botToken) => {
    const said = (await deps.posts.postFoot?.(id)) ?? null;
    if (said === null) return null;
    const { waits, questionTs, progressTs } = said;
    const [word, ts] =
      waits?.for === "question" && questionTs !== null
        ? (["seeQuestion", questionTs] as const)
        : (["seeProgress", progressTs] as const);
    const [unnamed, named] = WAIT_WORDS[waits?.for ?? "question"];
    const wait =
      waits === null
        ? ""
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
