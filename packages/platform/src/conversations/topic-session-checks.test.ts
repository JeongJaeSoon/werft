import {
  conversationIdSchema,
  conversationTopicIdSchema,
} from "@werft-ai/contracts";
import { topicSessionChecksContract } from "../testing/topic-session-checks-contract.ts";
import { createMemoryTopicSessionLedger } from "./memory-topic-session-ledger.ts";
import type { TopicSessionEntry } from "./ports/topic-session-ledger.ts";

const conversation = {
  workspace_id: crypto.randomUUID(),
  agent_id: crypto.randomUUID(),
  conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
};

topicSessionChecksContract("memory", async () => {
  const ledger = createMemoryTopicSessionLedger();
  const topics: TopicSessionEntry["topicId"][] = [];
  return {
    ledger,
    async topic() {
      const topic_id = conversationTopicIdSchema.parse(crypto.randomUUID());
      topics.push(topic_id);
      return { ...conversation, topic_id };
    },
    taken: async () => {},
    reported: async () => {},
    async size() {
      const entries = await Promise.all(topics.map((id) => ledger.read(id)));
      return entries.filter((entry) => entry !== null).length;
    },
  };
});
