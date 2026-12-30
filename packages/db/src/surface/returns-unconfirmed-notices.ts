import { DEFAULT_USER_LOCALE, slackNoticeText } from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import { tellItsThread } from "./follow-up-notices.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./mention-turn-retries.ts";
import { enqueueThreadNotice } from "./model-cut-notices.ts";

type Message = "returnsUnconfirmed" | "returnsBudget";

const tellSession = (
  tx: Database,
  sessionId: string,
  message: Message,
  dedupeKey: (linkId: string) => string,
): Promise<unknown> =>
  enqueueThreadNotice(tx, sessionId, {
    throughMute: true,
    tells: message,
    text: (locale) =>
      slackNoticeText(locale ?? DEFAULT_USER_LOCALE, { message }),
    dedupeKey: (_workspaceId, linkId) => dedupeKey(linkId),
  });

// Under the retry line's prefix, so it is not read as the turn's own words.
const tellTopic = (
  tx: Database,
  topic: Parameters<typeof tellItsThread>[1],
  message: Message,
  key: string,
): Promise<void> =>
  tellItsThread(tx, topic, {
    message,
    dedupeKey: `${MENTION_RETRY_NOTICE_KEY_PREFIX}${key}`,
  });

/**
 * The one line a thread hears when what other agents wrote back was not
 * brought to it, as Slack never said who reads its channel.
 */
export const returnsUnconfirmedNotices = {
  tellSession: (tx: Database, sessionId: string): Promise<unknown> =>
    tellSession(
      tx,
      sessionId,
      "returnsUnconfirmed",
      (linkId) => `returns_unconfirmed:${linkId}`,
    ),
  tellTopic: (
    tx: Database,
    topic: Parameters<typeof tellItsThread>[1],
  ): Promise<void> =>
    tellTopic(
      tx,
      topic,
      "returnsUnconfirmed",
      `returns-unconfirmed:${topic.topicId}`,
    ),
};

/**
 * The one line a thread hears, for each turn that handed work on, while the
 * giver's budget keeps what came back from it: it comes once there is room.
 */
export const returnsBudgetNotices = {
  tellSession: (
    tx: Database,
    { sessionId, turnSequence }: { sessionId: string; turnSequence: number },
  ): Promise<unknown> =>
    tellSession(
      tx,
      sessionId,
      "returnsBudget",
      (linkId) => `returns_budget:${linkId}:${turnSequence}`,
    ),
  tellTopic: (
    tx: Database,
    topic: Parameters<typeof tellItsThread>[1],
  ): Promise<void> =>
    tellTopic(
      tx,
      topic,
      "returnsBudget",
      `returns-budget:${topic.armedTurnId}`,
    ),
};
