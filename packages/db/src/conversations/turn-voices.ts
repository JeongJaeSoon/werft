import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { creditedRequesterKindOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { recordTurnMemoryFolders } from "./conversation-turns.ts";
import { wokenTurns } from "./turn-asks.ts";

type VoiceKind = Awaited<ReturnType<typeof creditedRequesterKindOf>>;

const WIDEST_FIRST = ["unknown", "external", "guest", "member"] as const;

/**
 * The widest kind among everyone whose words a conversation's turn is given:
 * its asker's, theirs who asked for what woke it, and the writers of the posts
 * in its text; null when no one's is known to Slack. An agent's or a bot's
 * post counts nobody, and one nobody kept the writer of is `unknown`.
 */
async function conversationVoiceKindOf(
  db: Database,
  turnId: string,
): Promise<VoiceKind> {
  const people = rowsOf<{
    workspace_id: string;
    kind: string | null;
    id: string | null;
  }>(
    await db.execute(sql`
      SELECT t.workspace_id, voice.kind, voice.id
      FROM conversation_turns t
      JOIN conversations c ON c.id = t.conversation_id
      CROSS JOIN LATERAL (
        SELECT t.requester_kind AS kind, t.requester_id AS id
        UNION
        SELECT woke.asked_by_kind, woke.asked_by_id
        FROM ${wokenTurns} woke WHERE woke.turn_id = t.id
        UNION
        SELECT COALESCE(post.author_kind, 'unknown'), post.author_id
        FROM unnest(t.input_posts) AS given(ts)
        LEFT JOIN slack_post_authors post
          ON post.workspace_id = t.workspace_id AND post.team_id = c.team_id
          AND post.channel_id = c.channel_id AND post.ts = given.ts) voice
      WHERE t.id = ${turnId}::uuid AND voice.kind NOT IN ('agent', 'bot')`),
  );
  const kinds: VoiceKind[] = [];
  for (const { workspace_id, kind, id } of people) {
    kinds.push(
      kind === "unknown"
        ? "unknown"
        : await creditedRequesterKindOf(db, workspace_id, {
            requesterKind: kind,
            requesterId: id,
            requesterAuth: null,
          }),
    );
  }
  return WIDEST_FIRST.find((kind) => kinds.includes(kind)) ?? null;
}

/** What the memory asks of a conversation's turn, and keeps on it. */
export const conversationTurnMemory = {
  recordFolders: recordTurnMemoryFolders,
  voiceKind: conversationVoiceKindOf,
};
