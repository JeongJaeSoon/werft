import { CONVERSATION_READ_LIST_LIMIT } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  TURN_SAID_HERE,
  TURN_UNDELETED,
  topicHiddenAt,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** A turn that called `read_turns`; times are in seconds. */
type Reader = {
  id: string;
  conversationId: string;
  began: number;
  over: number;
};

type Ended = {
  id: string;
  ended_at: number;
  hidden_at: number | null;
  listed: boolean;
};

/** Of one conversation, the turns ended by `until`, the newest first. */
type Page = { until: number; turns: Ended[]; whole: boolean };

/** Enough of a page for a turn and for many of those it was shown. */
const PAGE = 200;

/**
 * The turns of the page the reader was shown: those not older than as many as
 * it is shown that are listed still. Null when the page ends before.
 */
function shownFrom(page: Page, reader: Reader): string[] | null {
  const shown: string[] = [];
  let listed = 0;
  let oldest = Number.NEGATIVE_INFINITY;
  for (const turn of page.turns) {
    if (turn.ended_at > reader.over || turn.id === reader.id) continue;
    if (turn.ended_at < oldest) return shown;
    if (turn.hidden_at === null || turn.hidden_at > reader.began) {
      shown.push(turn.id);
    }
    if (turn.listed) listed += 1;
    if (listed === CONVERSATION_READ_LIST_LIMIT) oldest = turn.ended_at;
  }
  return page.whole ? shown : null;
}

/** Which turns a turn may have been shown; null when that is not known. */
export function turnsShownIn(db: Database) {
  const pages = new Map<string, Page[]>();
  return async (reader: Reader): Promise<string[] | null> => {
    const { conversationId, over } = reader;
    const read = pages.get(conversationId) ?? [];
    pages.set(conversationId, read);
    for (const page of read) {
      const shown = page.until >= over ? shownFrom(page, reader) : null;
      if (shown !== null) return shown;
    }
    const turns = rowsOf<Ended>(
      await db.execute(sql`
        SELECT ct.id::text AS id,
          extract(epoch FROM ct.ended_at)::float8 AS ended_at,
          extract(epoch FROM ${topicHiddenAt(sql`ct.topic_id`)})::float8
            AS hidden_at, ${TURN_UNDELETED} AS listed
        FROM (SELECT ct.id, ct.workspace_id, ct.topic_id, ct.ended_at, ct.sources
          FROM conversation_turns ct
          WHERE ct.conversation_id = ${conversationId}::uuid
            AND ct.ended_at <= to_timestamp(${over}::float8)
            AND ${TURN_SAID_HERE}
          ORDER BY ct.ended_at DESC LIMIT ${PAGE}) ct
        ORDER BY ct.ended_at DESC`),
    );
    const page = { until: over, turns, whole: turns.length < PAGE };
    read.push(page);
    return shownFrom(page, reader);
  };
}
