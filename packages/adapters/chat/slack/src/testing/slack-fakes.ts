import { DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import type { SurfaceCardSettleStore } from "@werft-ai/platform";
import {
  SLACK_CARD_SETTLE_TIMING,
  settleSlackCards,
} from "../slack-card-settle.ts";
import type { SlackEventsGate } from "../slack-events-service.ts";
import type {
  SlackNoticeRecord,
  SlackNoticeSink,
  SlackThreadNoticeRecord,
} from "../slack-notice-sink.ts";
import { slackThreadNoticeEntry } from "../slack-outbox-enqueue.ts";

export * from "./slack-store-fakes.ts";

/** Admits every request: for tests of what happens past the limits. */
export const openSlackEventsGate: SlackEventsGate = {
  lookup: () => ({ ok: true }),
  admit: async () => ({ ok: true }),
};

/**
 * Keeps one notice per `onceKey`, as the outbox delivery does: a person who
 * keeps writing into a thread they may not use hears about it once.
 */
export function createMemorySlackNoticeSink() {
  const notices: SlackNoticeRecord[] = [];
  const threadNotices: SlackThreadNoticeRecord[] = [];
  const sink: SlackNoticeSink = {
    async record(notice) {
      if (notices.some((held) => held.onceKey === notice.onceKey)) return;
      if (
        notice.unlessThreadLine &&
        threadNotices.some((held) => held.onceKey === notice.onceKey)
      ) {
        return;
      }
      notices.push(notice);
    },
    async recordInThread(notice) {
      if (
        threadNotices.some((held) => held.onceKey === notice.onceKey) ||
        notices.some(
          (held) => held.unlessThreadLine && held.onceKey === notice.onceKey,
        )
      ) {
        return;
      }
      threadNotices.push(notice);
    },
    async threadEntry(notice) {
      return slackThreadNoticeEntry(
        notice,
        notice.locale ?? DEFAULT_USER_LOCALE,
      );
    },
  };
  return { sink, notices, threadNotices };
}

/**
 * One run of the `slack` role's card step over one posted card, Slack a
 * stand-in that keeps the edits it was sent.
 */
export async function settleOneSlackCard(input: {
  store: SurfaceCardSettleStore;
  card: { channelId: string; messageTs: string };
  consoleOrigin: string | null;
}): Promise<{ text: string; blocks: unknown[] }[]> {
  const edits: { text: string; blocks: unknown[] }[] = [];
  await settleSlackCards({
    store: input.store,
    slack: {
      updateMessage: async (_token, message) => {
        edits.push({ text: message.text, blocks: message.blocks ?? [] });
      },
    } as Parameters<typeof settleSlackCards>[0]["slack"],
    botToken: async () => "bot-token-for-tests",
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: input.consoleOrigin,
    batchSize: 1,
    deadline: Date.now() + SLACK_CARD_SETTLE_TIMING.leaseMs,
    only: input.card,
  });
  return edits;
}
