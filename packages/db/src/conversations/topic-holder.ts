import type { ConversationTopicId } from "@werft-ai/contracts";
import {
  CONVERSATION_TOPIC_HOLDER_HEAD_START_MS,
  type ConversationRuntimeTokenOrigin,
  type TopicHolder,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// The topic's last turn handed out, which has ended: a forgotten one tells no
// outcome. Read from the turn's own row, which an API of an earlier image
// writes too.
const lastTurnOut = (topicId: SQL) => sql`(
  SELECT q.ended_at, q.runtime_token_id, q.outcome ->> 'outcome' AS outcome
  FROM conversation_turn_queue q
  WHERE q.topic_id = ${topicId} AND q.lease_id IS NOT NULL
    AND q.state IN ('ended', 'forgotten')
  ORDER BY q.ended_at DESC LIMIT 1)`;

/** The runtime that holds the topic's engine, as `holderGoesFirst` asks it. */
export async function topicHolder(
  tx: Database,
  topicId: ConversationTopicId,
  now: Date,
): Promise<TopicHolder | null> {
  const [row] = rowsOf<{
    ended_at: Date | string;
    id: string;
    seat: string;
    origin: ConversationRuntimeTokenOrigin;
    revoked_at: Date | string | null;
    reported_at: Date | string | null;
    leases_held: number;
  }>(
    await tx.execute(sql`
      SELECT last.ended_at, t.id, t.seat, t.origin, t.revoked_at, t.reported_at,
        (SELECT count(*)::int FROM conversation_turn_queue held
          WHERE held.state = 'leased' AND held.runtime_token_id = t.id
            AND held.lease_expires_at > ${now.toISOString()}::timestamptz
        ) AS leases_held
      FROM ${lastTurnOut(sql`${topicId}::uuid`)} last
      JOIN conversation_runtime_tokens t ON t.id = last.runtime_token_id
      WHERE last.outcome = 'completed'`),
  );
  if (row === undefined) return null;
  const dateOf = (at: Date | string | null) =>
    at === null ? null : new Date(at);
  return {
    token: {
      id: row.id,
      seat: row.seat,
      origin: row.origin,
      revokedAt: dateOf(row.revoked_at),
      reportedAt: dateOf(row.reported_at),
    },
    leasesHeld: row.leases_held,
    endedAt: new Date(row.ended_at),
  };
}

/**
 * When each waiting turn's head start ends, of those after `after`, as rows of
 * `at`. One whose holder is gone is listed too: a look then finds it taken.
 */
export const headStartEnds = (after: Date) => sql`
  SELECT ends.at FROM conversation_turn_queue w
  CROSS JOIN LATERAL ${lastTurnOut(sql`w.topic_id`)} last
  CROSS JOIN LATERAL (SELECT greatest(w.created_at, last.ended_at)
    + ${CONVERSATION_TOPIC_HOLDER_HEAD_START_MS}::int * interval '1 millisecond'
    AS at) ends
  WHERE w.state = 'queued' AND last.outcome = 'completed'
    AND last.runtime_token_id IS NOT NULL
    AND ends.at > ${after.toISOString()}::timestamptz`;
