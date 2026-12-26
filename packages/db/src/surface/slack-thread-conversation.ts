import { randomUUID } from "node:crypto";
import type {
  AgentThread,
  ThreadConversationMutable,
  ThreadConversationReadable,
  ThreadHandoffsStoppable,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/index.ts";
import { stopTopicHandoffs } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  conversationTopics,
  conversationTurnQueue,
  linkedAccounts,
  slackOutbox,
} from "../schema.ts";
import { closeProgressLines } from "./muted-lines.ts";
import {
  cameInLate,
  mentionOf,
  retryLineWritten,
} from "./ports/mentions-waiting.ts";
import { rowOf } from "./slack-outbox-entry.ts";

const topic = conversationTopics;

const ofThread = (thread: AgentThread) =>
  and(
    eq(topic.agentId, thread.agentId.toLowerCase()),
    eq(topic.slackTeamId, thread.teamId),
    eq(topic.slackChannelId, thread.channelId),
    eq(topic.slackThreadTs, thread.threadTs),
  );

/**
 * The thread's topic: its queue rows, a turn out before any waiting, and
 * whether it is muted.
 */
export function createPostgresThreadConversationReads(
  db: Database,
): ThreadConversationReadable &
  ThreadConversationMutable &
  ThreadHandoffsStoppable {
  return {
    async conversationOf(thread) {
      const [found] = await db
        .select({ id: topic.id, mutedAt: topic.mutedAt })
        .from(topic)
        .where(ofThread(thread))
        .limit(1);
      if (found === undefined) return { turn: null, muted: false };
      const q = conversationTurnQueue;
      const [row] = await db
        .select({
          state: q.state,
          seconds: sql<number>`floor(extract(epoch from now() - ${q.createdAt}))::int`,
          attempt: q.attempt,
          // Its "trying again" line was written, whether or not it went.
          retried: sql<boolean>`${retryLineWritten(sql`${q.inputId}`)}`,
          late: sql<boolean>`${mentionOf(sql`${q.turnId}`)}
            AND ${cameInLate(sql`${q.inputId}`)}`,
        })
        .from(q)
        .innerJoin(topic, eq(topic.id, q.topicId))
        .where(
          and(eq(topic.id, found.id), inArray(q.state, ["queued", "leased"])),
        )
        .orderBy(sql`${q.state} = 'leased' DESC`, asc(q.seq))
        .limit(1);
      const retrying = row?.retried ? { retrying: row.attempt } : {};
      return {
        turn:
          row === undefined
            ? null
            : row.state === "leased"
              ? { state: "answering", ...retrying }
              : {
                  state: "waiting",
                  seconds: Math.max(0, Number(row.seconds)),
                  ...(row.late ? { late: true as const } : {}),
                  ...retrying,
                },
        muted: found.mutedAt !== null,
      };
    },

    async setConversationMuted(thread, muted) {
      const [found] = await db
        .select({ id: topic.id })
        .from(topic)
        .where(ofThread(thread))
        .limit(1);
      let id = found?.id;
      if (id === undefined) {
        if (!muted) return "same";
        if (thread.dm) return "no_topic";
        const conversations = createPostgresConversationStore(db);
        const conversation = await conversations.findOrCreateConversation({
          kind: "channel",
          workspaceId: thread.workspaceId,
          agentId: thread.agentId,
          teamId: thread.teamId,
          channelId: thread.channelId,
        });
        id = (
          await conversations.findOrCreateThreadTopic(conversation.id, {
            teamId: thread.teamId,
            channelId: thread.channelId,
            threadTs: thread.threadTs,
          })
        ).id;
      }
      return db.transaction(async (tx) => {
        const changed = await tx
          .update(topic)
          .set({ mutedAt: muted ? sql`now()` : null })
          .where(
            and(
              eq(topic.id, id),
              muted ? isNull(topic.mutedAt) : isNotNull(topic.mutedAt),
            ),
          )
          .returning({ id: topic.id });
        if (changed.length === 0) return "same";
        if (muted) await closeProgressLines(tx, thread);
        return "changed";
      });
    },

    stopHandedOn(thread, slackUserId, line) {
      return db.transaction(async (tx) => {
        const [asked] = await tx
          .select({ topicId: topic.id, askedBy: linkedAccounts.userId })
          .from(topic)
          .innerJoin(
            linkedAccounts,
            and(
              eq(linkedAccounts.workspaceId, topic.workspaceId),
              eq(linkedAccounts.provider, "slack"),
              eq(linkedAccounts.externalTenant, thread.teamId),
              eq(linkedAccounts.externalUserId, slackUserId),
              ne(linkedAccounts.status, "revoked"),
            ),
          )
          .where(ofThread(thread))
          .limit(1);
        if (asked === undefined) return false;
        if (line !== null) {
          // Asked first: what the thread hands on after its stop goes on.
          const [said] = await tx
            .select({ id: slackOutbox.id })
            .from(slackOutbox)
            .where(eq(slackOutbox.dedupeKey, line.dedupeKey));
          if (said !== undefined) return true;
        }
        const stopped = await stopTopicHandoffs(tx, asked);
        if (stopped && line !== null) {
          await tx
            .insert(slackOutbox)
            .values({ ...rowOf(line), id: randomUUID() })
            .onConflictDoNothing({ target: slackOutbox.dedupeKey });
        }
        return stopped;
      });
    },
  };
}
