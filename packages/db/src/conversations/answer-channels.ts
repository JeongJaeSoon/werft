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
 * leaves behind to say too: a routine, or a turn it has woken later.
 */
export async function foundBySearchOf(
  db: Database,
  turnId: ConversationTurnId,
): Promise<AnswerChannelsRead | null> {
  const read = (await answerChannelsRead(db, [turnId])).get(turnId);
  return read === undefined || read.search.length === 0
    ? null
    : { ...read, history: [] };
}
