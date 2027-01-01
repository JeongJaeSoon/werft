import { randomUUID } from "node:crypto";
import type { ConversationTopicId, TopicSummaryId } from "@werft-ai/contracts";
import {
  type HeldTalk,
  storedSourceSet,
  type TalkFoldStore,
  type TalkMessage,
  type TalkStretch,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  directSourceEditedSince,
  lockedDeletedSource,
} from "./deleted-sources.ts";
import { topicHidden, topicIdHidden } from "./hidden-conversations.ts";
import { talkMessages } from "./talk-messages.ts";

/** A talk's summary, a stretch at a time from its first message on. */
export async function talkStretches(
  tx: Database,
  topicId: string,
): Promise<TalkStretch[]> {
  return rowsOf<{ id: TopicSummaryId; text: string; from_at: Date | string }>(
    await tx.execute(sql`
      SELECT id, text, from_at FROM conversation_topic_summaries
      WHERE topic_id = ${topicId}::uuid ORDER BY from_at, id`),
  ).map((row) => ({
    id: row.id,
    text: row.text,
    fromAt: new Date(row.from_at),
  }));
}

/**
 * Where a message of a stretch and its answer stand in Slack, and the posts
 * that answer was made from.
 */
const placesOf = (message: TalkMessage) => [
  ...(message.post === null ? [] : [message.post]),
  ...(message.answer?.posts ?? []),
  ...(message.answer?.sources ?? []).flatMap(({ place }) => place ?? []),
];

/** The talk's row, held against its hiding and against a merge; false when it is none now. */
async function heldFloor(tx: Database, topicId: string): Promise<boolean> {
  await tx.execute(sql`
    SELECT 1 FROM conversation_topics WHERE id = ${topicId}::uuid FOR UPDATE`);
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_topics tp
        WHERE tp.id = ${topicId}::uuid AND tp.floor AND NOT ${topicHidden("tp")}`),
    ).length > 0
  );
}

export function createPostgresTalkFoldStore(db: Database): TalkFoldStore {
  return {
    async claim(topicId, leaseMs): Promise<HeldTalk | null> {
      const [talk] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        conversation_id: HeldTalk["conversationId"];
      }>(
        await db.execute(sql`
          UPDATE conversation_topics tp SET summary_held_until = ${fromDbNow(leaseMs)}
          WHERE tp.id = ${topicId}::uuid AND tp.floor AND NOT ${topicHidden("tp")}
            AND (tp.summary_held_until IS NULL OR tp.summary_held_until < clock_timestamp())
          RETURNING tp.workspace_id, tp.agent_id, tp.conversation_id`),
      );
      return talk === undefined
        ? null
        : {
            workspaceId: talk.workspace_id,
            agentId: talk.agent_id,
            conversationId: talk.conversation_id,
          };
    },

    async release(topicId) {
      await db.execute(sql`
        UPDATE conversation_topics SET summary_held_until = NULL
        WHERE id = ${topicId}::uuid`);
    },

    async mayRead(topicId) {
      return (
        rowsOf(
          await db.execute(sql`
            SELECT 1 FROM conversation_topics tp
            JOIN agents a ON a.id = tp.agent_id
            WHERE tp.id = ${topicId}::uuid AND NOT ${topicHidden("tp")}
              AND a.status = 'active' AND a.deleted_at IS NULL AND a.dm_enabled
              AND NOT ${workspaceStoppedOf(sql`tp.workspace_id`)}`),
        ).length > 0
      );
    },

    read(topicId, limit) {
      return db.transaction(async (tx) => {
        const [now] = rowsOf<{ at: string }>(
          await tx.execute(sql`SELECT clock_timestamp()::text AS at`),
        );
        const messages = await talkMessages(
          tx,
          { floorTopicId: topicId },
          { limit: limit + 1 },
        );
        return {
          stretches: await talkStretches(tx, topicId),
          messages: messages.slice(0, limit),
          more: messages.length > limit,
          readAt: (now as { at: string }).at,
        };
      });
    },

    add(topicId, { text, messages, readAt }) {
      return written(db, async (tx) => {
        const [first] = messages;
        const workspaceId = await workspaceOf(tx, topicId);
        if (first === undefined || workspaceId === null) return false;
        // The marks before the talk's row, as a mark takes the two.
        const sources = storedSourceSet({
          direct: messages.flatMap((message) =>
            placesOf(message).map((place) => ({ inputId: null, place })),
          ),
          inherited: [],
          overflow: false,
        });
        if (
          (await lockedDeletedSource(tx, {
            workspaceId,
            sessionId: null,
            sources,
            throughTurn: null,
          })) !== null ||
          (await directSourceEditedSince(tx, {
            workspaceId,
            sources,
            since: readAt,
          })) ||
          !(await heldFloor(tx, topicId))
        ) {
          return false;
        }
        const ids = sql.join(
          messages.map((message) => sql`${message.id}::uuid`),
          sql`, `,
        );
        const taken = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_topic_summary_sources src
            JOIN conversation_topic_summaries su ON su.id = src.summary_id
            WHERE su.topic_id = ${topicId}::uuid AND src.message_id IN (${ids})
            UNION ALL
            SELECT 1 FROM conversation_message_threads mt
            WHERE mt.message_id IN (${ids})
              AND ${topicIdHidden(sql`mt.topic_id`)}
            LIMIT 1`),
        );
        if (taken.length > 0) return false;
        const id = randomUUID();
        await tx.execute(sql`
          INSERT INTO conversation_topic_summaries (id, topic_id, text, from_at)
          VALUES (${id}::uuid, ${topicId}::uuid, ${text},
            ${first.at.toISOString()}::timestamptz)`);
        await tx.execute(sql`
          INSERT INTO conversation_topic_summary_sources (
            summary_id, message_id, slack_ts, slack_team_id, slack_channel_id)
          VALUES ${sql.join(
            messages.flatMap((message) => {
              const places = placesOf(message);
              return places.length === 0
                ? [sql`(${id}::uuid, ${message.id}::uuid, '', NULL, NULL)`]
                : places.map(
                    (place) => sql`(${id}::uuid, ${message.id}::uuid,
                      ${place.ts}, ${place.teamId}, ${place.channelId})`,
                  );
            }),
            sql`, `,
          )}
          ON CONFLICT DO NOTHING`);
        return true;
      });
    },

    merge(topicId, { text, of }) {
      return written(db, async (tx) => {
        if (!(await heldFloor(tx, topicId))) return false;
        const old = sql.join(
          of.map((id) => sql`${id}::uuid`),
          sql`, `,
        );
        const id = randomUUID();
        await tx.execute(sql`
          INSERT INTO conversation_topic_summaries (id, topic_id, text, from_at)
          SELECT ${id}::uuid, topic_id, ${text}, min(from_at)
          FROM conversation_topic_summaries
          WHERE topic_id = ${topicId}::uuid AND id IN (${old})
          GROUP BY topic_id`);
        await tx.execute(sql`
          UPDATE conversation_topic_summary_sources SET summary_id = ${id}::uuid
          WHERE summary_id IN (${old})`);
        const gone = rowsOf(
          await tx.execute(sql`
            DELETE FROM conversation_topic_summaries
            WHERE topic_id = ${topicId}::uuid AND id IN (${old}) RETURNING id`),
        );
        return gone.length === of.length;
      });
    },
  };
}

async function workspaceOf(
  tx: Database,
  topicId: ConversationTopicId,
): Promise<string | null> {
  const [topic] = rowsOf<{ workspace_id: string }>(
    await tx.execute(sql`
      SELECT workspace_id FROM conversation_topics
      WHERE id = ${topicId}::uuid`),
  );
  return topic?.workspace_id ?? null;
}

const stretchLost = new TxSignal("talk_stretch_lost");

/** Runs `write`, whose false undoes what it wrote. */
async function written(
  db: Database,
  write: (tx: Database) => Promise<boolean>,
): Promise<boolean> {
  try {
    await db.transaction(async (tx) => {
      if (!(await write(tx))) throw stretchLost.abort();
    });
    return true;
  } catch (error) {
    if (stretchLost.caught(error)) return false;
    throw error;
  }
}

/**
 * Removes each stretch of a talk's summary that a Slack post was among the
 * sources of. The delete and edit marks call it in their transaction, which
 * holds the post's mark lock: a write naming the post waits for it, then sees
 * the mark. What is left of the stretch's messages is summed up again. An edit
 * (`editedAt`) leaves a stretch written after it, which was made of the new
 * text.
 */
export async function dropTopicSummariesOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
  editedAt?: Date,
): Promise<void> {
  // A merge of two stretches holds its talk's row, and none of its messages'
  // marks: waited for here, so that what follows sees the stretch it made.
  await tx.execute(sql`
    SELECT tp.id FROM conversation_topics tp
    WHERE tp.workspace_id = ${mark.workspaceId}::uuid AND tp.id IN (
      SELECT ts.topic_id FROM conversation_topic_summary_sources src
      JOIN conversation_topic_summaries ts ON ts.id = src.summary_id
      WHERE src.slack_ts <> '' AND src.slack_ts = ${mark.ts}
        AND src.slack_team_id = ${mark.teamId}
        AND src.slack_channel_id = ${mark.channelId})
    ORDER BY tp.id FOR UPDATE`);
  await tx.execute(sql`
    DELETE FROM conversation_topic_summaries ts
    USING conversation_topics tp
    WHERE tp.id = ts.topic_id AND tp.workspace_id = ${mark.workspaceId}::uuid
      AND ts.id IN (
        SELECT src.summary_id FROM conversation_topic_summary_sources src
        WHERE src.slack_ts <> '' AND src.slack_ts = ${mark.ts}
          AND src.slack_team_id = ${mark.teamId}
          AND src.slack_channel_id = ${mark.channelId})
      ${
        editedAt === undefined
          ? sql``
          : sql`AND ts.written_at < ${editedAt.toISOString()}::timestamptz`
      }`);
}

/**
 * Removes the summary of each of `topics`, and each stretch of a talk made of
 * a message that went to one of them.
 */
export async function dropTopicSummariesOfTopics(
  tx: Database,
  topics: SQL,
): Promise<void> {
  // A stretch being written holds its talk's row until it is in: waited for,
  // so that it is among those removed.
  await tx.execute(sql`
    SELECT tp.id FROM conversation_topics tp
    WHERE tp.id IN (SELECT mt.floor_topic_id
      FROM conversation_message_threads mt WHERE mt.topic_id IN (${topics}))
    ORDER BY tp.id FOR UPDATE`);
  await tx.execute(sql`
    DELETE FROM conversation_topic_summaries ts
    WHERE ts.topic_id IN (${topics}) OR ts.id IN (
      SELECT src.summary_id FROM conversation_message_threads mt
      JOIN conversation_topic_summary_sources src
        ON src.message_id = mt.message_id
      WHERE mt.topic_id IN (${topics}))`);
}

/** Removes each stretch of the talks `topics` are of made of one of `messages`. */
export async function dropTopicSummariesOfMessages(
  tx: Database,
  topics: SQL,
  messages: SQL,
): Promise<void> {
  // For what `dropTopicSummariesOfTopics` waits for.
  await tx.execute(sql`
    SELECT tp.id FROM conversation_topics tp
    WHERE tp.floor AND tp.conversation_id IN (
      SELECT th.conversation_id FROM conversation_topics th
      WHERE th.id IN (${topics}))
    ORDER BY tp.id FOR UPDATE`);
  await tx.execute(sql`
    DELETE FROM conversation_topic_summaries ts WHERE ts.id IN (
      SELECT src.summary_id FROM conversation_topic_summary_sources src
      WHERE src.message_id IN (${messages}))`);
}
