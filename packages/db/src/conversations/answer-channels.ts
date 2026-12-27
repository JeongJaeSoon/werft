import type {
  AnswerChannelsRead,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { withFoundBefore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The channels each turn's answer was made from, for the line under it: the
 * others it read, any a search found posts in, its own too, and those behind
 * what woke it. A turn with none is not in the map: a read refused, one that
 * found nothing, and one withheld made no part of it.
 */
export async function answerChannelsRead(
  db: Database,
  turnIds: readonly ConversationTurnId[],
): Promise<Map<ConversationTurnId, AnswerChannelsRead>> {
  if (turnIds.length === 0) return new Map();
  const asked = sql`${`{${turnIds.join(",")}}`}::uuid[]`;
  const rows = rowsOf<{
    turn_id: ConversationTurnId;
    id: string;
    name: string | null;
    days: number | null;
    read_at: Date | string;
  }>(
    // The period is told from the read back; a few minutes are no day more.
    await db.execute(sql`
      SELECT r.turn_id, r.channel_id AS id, r.channel_name AS name, r.read_at,
        CASE WHEN r.method = 'history' THEN GREATEST(1, ceil(
          extract(epoch FROM r.read_at - r.since) / 86400 - 0.01))::int
        END AS days
      FROM conversation_turn_channel_reads r
      JOIN conversation_turns t ON t.id = r.turn_id
      JOIN conversations c ON c.id = t.conversation_id
      WHERE r.turn_id = ANY(${asked})
        AND r.refused IS NULL AND r.posts > 0
        AND (r.method = 'search'
          OR r.channel_id IS DISTINCT FROM c.channel_id)
      ORDER BY r.read_at, r.channel_id`),
  );
  const read = new Map<ConversationTurnId, AnswerChannelsRead>();
  for (const { turn_id: turnId, id, name, days, read_at } of rows) {
    const line = read.get(turnId) ?? { history: [], search: [] };
    if (days === null) {
      line.search.push({ id, name });
      line.found_at ??= new Date(read_at).toISOString();
    } else line.history.push({ id, name, days });
    read.set(turnId, line);
  }
  for (const [turnId, before] of await foundBefore(db, asked)) {
    const all = withFoundBefore(read.get(turnId) ?? null, before);
    if (all !== null) read.set(turnId, all);
  }
  return read;
}

async function foundBefore(db: Database, turnIds: ReturnType<typeof sql>) {
  const rows = rowsOf<{ id: ConversationTurnId; found: AnswerChannelsRead }>(
    await db.execute(sql`
      SELECT id, found_by_search AS found FROM conversation_turns
      WHERE id = ANY(${turnIds}) AND found_by_search IS NOT NULL`),
  );
  return rows.map(({ id, found }) => [id, found] as const);
}

/** What a search found for whatever woke the turn; null when none did. */
export async function foundBeforeTurn(
  db: Database,
  turnId: ConversationTurnId,
): Promise<AnswerChannelsRead | null> {
  const [found] = await foundBefore(db, sql`${`{${turnId}}`}::uuid[]`);
  return found?.[1] ?? null;
}

/**
 * What a search found for the turn or for whatever woke it, for what the turn
 * leaves behind to say too: a routine, or a turn it has woken later. A turn
 * with neither says what the turns before it in its conversation had found,
 * which it still reads.
 */
export async function foundBySearchOf(
  db: Database,
  turnId: ConversationTurnId,
): Promise<AnswerChannelsRead | null> {
  const own = (await answerChannelsRead(db, [turnId])).get(turnId);
  if (own !== undefined && own.search.length > 0)
    return { ...own, history: [] };
  const earlier = rowsOf<{ id: ConversationTurnId }>(
    await db.execute(sql`
      SELECT e.id FROM conversation_turns t
      JOIN conversation_turns e ON e.topic_id = t.topic_id
        AND (e.created_at, e.id) < (t.created_at, t.id)
      WHERE t.id = ${turnId}::uuid AND (e.found_by_search IS NOT NULL
        OR EXISTS (SELECT 1 FROM conversation_turn_channel_reads r
          WHERE r.turn_id = e.id AND r.method = 'search'
            AND r.refused IS NULL AND r.posts > 0))
      ORDER BY e.created_at DESC, e.id DESC`),
  ).map(({ id }) => id);
  const found = await answerChannelsRead(db, earlier);
  return earlier.reduce<AnswerChannelsRead | null>((all, id) => {
    const { search = [], found_at } = found.get(id) ?? {};
    return search.length === 0
      ? all
      : withFoundBefore(all, {
          history: [],
          search,
          found_at,
          in_conversation: true,
        });
  }, null);
}
