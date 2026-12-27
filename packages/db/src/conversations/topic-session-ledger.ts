import {
  isStoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  type TopicSessionLedger,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationTurnQueue as queue } from "./schema.ts";
import { conversationTopicSessions as sessions } from "./schema-topic-sessions.ts";

/**
 * The topic sessions' ledger every API process shares. How a turn ended is
 * read off its queue row, which its report wrote: whichever process, of this
 * image or an earlier one, took that report, the next turn's lease sees it.
 */
export function createPostgresTopicSessionLedger(
  db: Database,
): TopicSessionLedger {
  return {
    async read(topicId) {
      const [row] = await db
        .select({
          entry: sessions,
          endedAt: queue.endedAt,
          completed: sql<
            boolean | null
          >`${queue.outcome} ->> 'outcome' = 'completed'`,
        })
        .from(sessions)
        .leftJoin(
          queue,
          and(eq(queue.turnId, sessions.turnId), eq(queue.state, "ended")),
        )
        .where(eq(sessions.topicId, topicId));
      if (row === undefined) return null;
      const { entry } = row;
      // Of a shape this image does not read, it may name a source that was
      // deleted since.
      if (entry.sources !== null && !isStoredSourceSet(entry.sources)) {
        return null;
      }
      const set = sourceSetOf(entry.sources);
      if (set.overflow) return null;
      return {
        topicId: entry.topicId,
        turnId: entry.turnId,
        runtimeId: entry.runtimeId,
        handedOutAt: entry.handedOutAt,
        keys: [...set.direct, ...set.inherited],
        basis: entry.basis,
        instructions: {
          digest: entry.instructionsDigest,
          sure: entry.instructionsSure,
        },
        internal: entry.internal,
        endedAt: row.completed === true ? row.endedAt : null,
      };
    },

    async write(entry) {
      const row = {
        turnId: entry.turnId,
        runtimeId: entry.runtimeId,
        sources: storedSourceSet({
          direct: [...entry.keys],
          inherited: [],
          overflow: false,
        }),
        internal: entry.internal,
        basis: entry.basis,
        instructionsDigest: entry.instructions.digest,
        instructionsSure: entry.instructions.sure,
        handedOutAt: entry.handedOutAt,
      };
      await db
        .insert(sessions)
        .values({ topicId: entry.topicId, ...row })
        .onConflictDoUpdate({ target: sessions.topicId, set: row });
    },

    async forget(topicId) {
      await db.delete(sessions).where(eq(sessions.topicId, topicId));
    },

    async forgetIdle(before) {
      const at = sql`${before.toISOString()}::timestamptz`;
      return rowsOf(
        await db.execute(sql`
          DELETE FROM conversation_topic_sessions
          WHERE topic_id IN (
            SELECT s.topic_id FROM conversation_topic_sessions s
            WHERE s.handed_out_at <= ${at}
              AND NOT EXISTS (
                SELECT 1 FROM conversation_turn_queue q
                WHERE q.turn_id = s.turn_id AND q.ended_at > ${at})
            FOR UPDATE SKIP LOCKED)
          RETURNING topic_id`),
      ).length;
    },
  };
}
