import type { ThreadConversationReadable } from "@werft-ai/platform";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationTopics, conversationTurnQueue } from "../schema.ts";

/** The queue rows of the thread's topic, a turn out before any waiting. */
export function createPostgresThreadConversationReads(
  db: Database,
): ThreadConversationReadable {
  return {
    async conversationTurnOf(thread) {
      const q = conversationTurnQueue;
      const topic = conversationTopics;
      const [row] = await db
        .select({
          state: q.state,
          seconds: sql<number>`floor(extract(epoch from now() - ${q.createdAt}))::int`,
        })
        .from(q)
        .innerJoin(topic, eq(topic.id, q.topicId))
        .where(
          and(
            eq(topic.agentId, thread.agentId.toLowerCase()),
            eq(topic.slackTeamId, thread.teamId),
            eq(topic.slackChannelId, thread.channelId),
            eq(topic.slackThreadTs, thread.threadTs),
            inArray(q.state, ["queued", "leased"]),
          ),
        )
        .orderBy(sql`${q.state} = 'leased' DESC`, asc(q.seq))
        .limit(1);
      if (row === undefined) return null;
      return row.state === "leased"
        ? { state: "answering" }
        : { state: "waiting", seconds: Math.max(0, Number(row.seconds)) };
    },
  };
}
