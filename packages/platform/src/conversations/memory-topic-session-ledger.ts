import type { ConversationTopicId } from "@werft-ai/contracts";
import type {
  TopicSessionEntry,
  TopicSessionLedger,
} from "./ports/topic-session-ledger.ts";

/**
 * The topic sessions' ledger in this process's memory, seen by this API
 * process alone. For tests; the API keeps the one in the database.
 */
export function createMemoryTopicSessionLedger(): TopicSessionLedger {
  const entries = new Map<
    ConversationTopicId,
    TopicSessionEntry & { endedAt: Date | null }
  >();
  return {
    async read(topicId) {
      const entry = entries.get(topicId);
      return entry === undefined ? null : { ...entry };
    },
    async write(entry) {
      entries.set(entry.topicId, { ...entry, endedAt: null });
    },
    async forget(topicId) {
      entries.delete(topicId);
    },
    ended(turnId, completed, at) {
      for (const entry of entries.values()) {
        if (entry.turnId === turnId && completed) entry.endedAt = at;
      }
    },
    async forgetIdle(before) {
      let forgotten = 0;
      for (const [topicId, entry] of entries) {
        if ((entry.endedAt ?? entry.handedOutAt) > before) continue;
        entries.delete(topicId);
        forgotten += 1;
      }
      return forgotten;
    },
  };
}
