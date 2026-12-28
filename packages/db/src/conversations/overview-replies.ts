import type { ConversationReply } from "@werft-ai/contracts";
import type { OverviewReader, OverviewStore } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  administersAsLiveMember,
  conversationSeenBy,
  namedPeople,
} from "../access-control/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { listedTurns } from "./conversation-turn-list.ts";
import { topicIdHidden } from "./hidden-conversations.ts";

/**
 * The turns `ct` that answered a message where it was asked, of the
 * conversations `c` the reader may see: what the overview counts and lists.
 */
const answered = (db: Database, reader: OverviewReader): SQL => sql`
  ${listedTurns(reader.workspaceId)}
  AND ct.decision = 'reply'
  AND NOT ${topicIdHidden(sql`ct.topic_id`)}
  AND ${conversationSeenBy(reader.conversationViewer, sql`c`)}
  ${reader.everyAgent ? sql`` : sql`AND ${administersAsLiveMember(db, reader.workspaceId, reader.userId, sql`ct.agent_id`)}`}`;

const FROM_TURNS = sql`FROM conversation_turns ct
  JOIN conversations c ON c.id = ct.conversation_id`;

/** How many messages each agent answered at or after `since`. */
export async function overviewReplyCounts(
  db: Database,
  reader: OverviewReader,
  since: string,
): Promise<Map<string, number>> {
  const rows = rowsOf<{ agent_id: string; counted: number }>(
    await db.execute(sql`
      SELECT ct.agent_id::text AS agent_id, count(*)::int AS counted
      ${FROM_TURNS}
      WHERE ct.ended_at >= ${since}::timestamptz AND ${answered(db, reader)}
      GROUP BY ct.agent_id`),
  );
  return new Map(rows.map((row) => [row.agent_id, row.counted]));
}

/** When the agent the enclosing query reads as `agentId` last answered one. */
export const lastReplyAt = (
  db: Database,
  reader: OverviewReader,
  agentId: SQL,
): SQL => sql`(SELECT ct.ended_at ${FROM_TURNS}
  WHERE ct.agent_id = ${agentId} AND ${answered(db, reader)}
  ORDER BY ct.created_at DESC, ct.id DESC LIMIT 1)`;

type ReplyRow = {
  id: ConversationReply["id"];
  at_text: string;
  agent_id: string;
  agent_name: string;
  dm: boolean;
  channel_id: string | null;
  requester_kind: string;
  requester_id: string;
};

export async function overviewReplies(
  db: Database,
  reader: OverviewReader,
  page: Parameters<OverviewStore["replies"]>[1],
): ReturnType<OverviewStore["replies"]> {
  const after =
    page.cursor === undefined ? null : decodeCreatedAtCursor(page.cursor);
  const rows = rowsOf<ReplyRow>(
    await db
      .execute(sql`
        SELECT ct.id, ct.ended_at::text AS at_text,
          ct.agent_id::text AS agent_id, a.name AS agent_name,
          c.kind = 'dm' AS dm,
          COALESCE(tp.slack_channel_id, c.channel_id) AS channel_id,
          ct.requester_kind, ct.requester_id
        ${FROM_TURNS}
        JOIN agents a ON a.id = ct.agent_id
        LEFT JOIN conversation_topics tp ON tp.id = ct.topic_id
        WHERE ct.ended_at >= ${page.since}::timestamptz
          AND ${answered(db, reader)}
          ${page.agentId === null ? sql`` : sql`AND ct.agent_id = ${page.agentId}::uuid`}
          ${after === null ? sql`` : sql`AND (ct.ended_at, ct.id) < (${after.created_at}::timestamptz, ${after.id}::uuid)`}
        ORDER BY ct.ended_at DESC, ct.id DESC
        LIMIT ${page.limit + 1}`)
      .catch(rethrowCursorCastError),
  );
  const shown = rows.slice(0, page.limit);
  const last = shown.at(-1);
  return {
    items: shown.map((row) => ({
      channelId: row.dm ? null : row.channel_id,
      item: {
        id: row.id,
        at: new Date(row.at_text).toISOString(),
        agent: { id: row.agent_id, name: row.agent_name },
        place: row.dm ? "dm" : "channel",
        requester:
          row.requester_kind === "user"
            ? { kind: "user", user_id: row.requester_id }
            : { kind: row.requester_kind },
      },
    })),
    nextCursor:
      rows.length > page.limit && last !== undefined
        ? encodeCreatedAtCursor({ created_at: last.at_text, id: last.id })
        : null,
    people:
      reader.viewer.guest === undefined
        ? await namedPeople(
            db,
            reader.workspaceId,
            shown.map((row) =>
              row.requester_kind === "user" ? row.requester_id : null,
            ),
          )
        : [],
  };
}
