import { DEFAULT_USER_LOCALE, slackNoticeText } from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import { tellItsThread } from "./follow-up-notices.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./mention-turn-retries.ts";
import { enqueueThreadNotice } from "./model-cut-notices.ts";

const message = "returnsUnconfirmed";

/**
 * The one line a thread hears when what other agents wrote back was not
 * brought to it, as Slack never said who reads its channel.
 */
export const returnsUnconfirmedNotices = {
  tellSession: (tx: Database, sessionId: string): Promise<unknown> =>
    enqueueThreadNotice(tx, sessionId, {
      throughMute: true,
      tells: message,
      text: (locale) =>
        slackNoticeText(locale ?? DEFAULT_USER_LOCALE, { message }),
      dedupeKey: (_workspaceId, linkId) => `returns_unconfirmed:${linkId}`,
    }),
  // Under the retry line's prefix, so it is not read as the turn's own words.
  tellTopic: (
    tx: Database,
    topic: Parameters<typeof tellItsThread>[1],
  ): Promise<void> =>
    tellItsThread(tx, topic, {
      message,
      dedupeKey: `${MENTION_RETRY_NOTICE_KEY_PREFIX}returns-unconfirmed:${topic.topicId}`,
    }),
};
