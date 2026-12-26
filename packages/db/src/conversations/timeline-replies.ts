import type { TimelineEvent, TimelineStore } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  conversationSeenBy,
  hasAgentRelation,
  liveMember,
} from "../access-control/index.ts";
import { agentNamesOf } from "../agents/index.ts";
import {
  decodeTimelineCursor,
  microsecondText,
  rethrowCursorCastError,
  timelineBound,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { conversations, conversationTurns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { topicIdHidden } from "./hidden-conversations.ts";

/** True where the conversation is a person's DM with an agent. */
export const conversationIsDm = (conversationId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${conversations} dc WHERE dc.id = ${conversationId} AND dc.kind = 'dm')`;

type ReplyRow = { id: string; at_text: string; agent_id: string };

/**
 * Conversation turns that replied, newest first, in the public channels the
 * viewer sees: no DM and no private channel is asked for, so theirs are left
 * out for every reader, admins too, and a channel no binding names as public
 * counts as private.
 */
export async function timelineReplies(
  db: Database,
  window: Parameters<TimelineStore["conversationReplies"]>[0],
): Promise<TimelineEvent[]> {
  if (window.outcome !== null) return [];
  const cursor =
    window.cursor === undefined ? null : decodeTimelineCursor(window.cursor);
  const at = sql`ct.ended_at`;
  const rows = rowsOf<ReplyRow>(
    await db
      .execute(sql`
      SELECT ct.id::text AS id, ${microsecondText(at)} AS at_text, ct.agent_id::text AS agent_id
      FROM ${conversationTurns} ct
      JOIN ${conversations} c ON c.id = ct.conversation_id
      WHERE ct.workspace_id = ${window.workspaceId}::uuid
        AND ct.decision = 'reply'
        AND NOT ${topicIdHidden(sql`ct.topic_id`)}
        AND ${timelineBound({ ...window, cursor }, "conversation_replied", at, sql`ct.id::text`)}
        AND ${conversationSeenBy({ ...window.viewer, userId: null, presentIn: [] }, sql`c`)}
        ${window.agentId === null ? sql`` : sql`AND ct.agent_id = ${window.agentId}::uuid`}
        ${window.everyAgent ? sql`` : sql`AND ${liveMember(db, window.workspaceId, window.userId)} AND ${hasAgentRelation(db, window.workspaceId, window.userId, sql`ct.agent_id`, "team_member")}`}
      ORDER BY ct.ended_at DESC, ct.id::text COLLATE "C" DESC
      LIMIT ${window.limit}`)
      .catch(rethrowCursorCastError),
  );
  const names = new Map(
    (await agentNamesOf(db, [...new Set(rows.map((row) => row.agent_id))])).map(
      (agent) => [agent.id, agent.name],
    ),
  );
  return rows.map((row) => ({
    position: { at: row.at_text, kind: "conversation_replied", id: row.id },
    item: {
      id: row.id,
      kind: "conversation_replied",
      at: new Date(row.at_text).toISOString(),
      agent: { id: row.agent_id, name: names.get(row.agent_id) ?? "" },
      session_id: null,
      session_title: null,
      outcome: null,
      request_kind: null,
    },
  }));
}
