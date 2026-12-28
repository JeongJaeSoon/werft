import type { SurfaceAiLabel } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { pushIntentActorOf, pushRequesterOf } from "../action/index.ts";
import { servedTitle } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { actorOfTurn, fromSessions } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The AI line of an outbox row: null unless its agent's conversation rollout
 * is `on`. Its name is that of whoever sent the turn the row's key names: a
 * turn's answer, failure or follow-up, a card, a push's result. A push a
 * turn's intent made is that turn's sender's: its `requested_by` is the
 * session's creator. A row of any other key, or a sender who is no user, has
 * the line alone. An answer of a session started with what a search found
 * says so, whatever the rollout is by now.
 */
export const aiLabelOf = (alias: "o" | "st") => {
  const row = alias === "o" ? sql.raw("o") : sql.raw("st");
  return sql`(
  SELECT jsonb_build_object('requestedBy', u.display_name)
    || CASE WHEN EXISTS (
      SELECT 1 FROM turns ask WHERE ask.session_id = ${row}.session_id
        AND ask.actor_id = u.id
        AND ask.slack_message->>'ts' = ${row}.thread_ts
    ) THEN '{"askedAbove": true}'::jsonb ELSE '{}'::jsonb END
    || COALESCE((SELECT jsonb_build_object('emoji', x.ask)
      FROM turns asked JOIN slack_emoji_asks x ON x.agent_id = a.id
        AND x.channel_id = ${row}.channel_id
        AND x.ts = asked.slack_message->>'ts'
        AND x.team_id = asked.slack_message->>'team_id'
      WHERE asked.session_id = ${row}.session_id AND asked.actor_id = u.id
        AND asked.sequence = CASE WHEN ${row}.kind = 'progress' THEN (
          SELECT max(pt.sequence) FROM turns pt
          WHERE pt.session_id = ${row}.session_id AND pt.actor_id IS NOT NULL)
          ELSE ${row}.sources_turn END
      LIMIT 1), '{}'::jsonb)
    || CASE WHEN fs.found_by_search IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('channelsRead', fs.found_by_search) END
  FROM agents a LEFT JOIN users u ON u.id = CASE
      WHEN ${row}.dedupe_key LIKE 'reply:%' OR ${row}.dedupe_key LIKE 'failure:%'
        OR ${row}.dedupe_key LIKE 'prompt:%'
        OR ${row}.dedupe_key LIKE 'after_turn:%' THEN (
        ${actorOfTurn(alias)})
      WHEN ${row}.dedupe_key LIKE 'push:%' OR ${row}.dedupe_key LIKE 'action:%' THEN ${pushRequesterOf(
        sql`${row}.session_id`,
        sql`split_part(${row}.dedupe_key, ':',
            CASE WHEN ${row}.dedupe_key LIKE 'push:%' THEN 3 ELSE 2 END)`,
      )}
      WHEN ${row}.dedupe_key LIKE 'intent:%' THEN ${pushIntentActorOf(
        sql`${row}.session_id`,
        sql`split_part(${row}.dedupe_key, ':', 2)`,
      )}
      -- The message tells of all the work: whoever asked last.
      WHEN ${row}.kind = 'progress' THEN (
        SELECT pt.actor_id FROM turns pt
        WHERE pt.session_id = ${row}.session_id AND pt.actor_id IS NOT NULL
        ORDER BY pt.sequence DESC LIMIT 1)
    END
  LEFT JOIN sessions fs ON fs.id = ${row}.session_id
    AND (${row}.dedupe_key LIKE 'reply:%' OR ${row}.dedupe_key LIKE 'after_turn:%')
  WHERE a.id = ${row}.agent_id
    AND (a.conversation_rollout = 'on' OR fs.found_by_search IS NOT NULL)
)`;
};

/**
 * Who an outbox row goes out as, beside its agent `a`. A task is a session
 * with a Slack link: the row's own, or, for a row sent outside its thread (a
 * direct message), an open one. Its title as a reader is served it: none once
 * Slack deleted what it came from.
 */
export const postedAsOf = (row: {
  sessionId: string | null;
  sessionLinkId: string | null;
}) => sql`json_build_object(
  'agentName', a.name,
  'taskTitle', (
    SELECT ${servedTitle("s")} ${fromSessions("s")}
    WHERE s.id = ${row.sessionId}::uuid AND (
      ${row.sessionLinkId}::uuid IS NOT NULL OR EXISTS (
        SELECT 1 FROM session_links l
        WHERE l.session_id = s.id AND l.closed_at IS NULL
      )
    )
  )
)`;

/** The AI line of a turn's message that has no outbox row. */
export async function aiLabelFor(
  db: Database,
  {
    agentId,
    sessionId,
    turnId,
  }: { agentId: string; sessionId: string; turnId: number },
): Promise<SurfaceAiLabel | null> {
  const [row] = rowsOf<{ ai_label: SurfaceAiLabel | null }>(
    await db.execute(sql`
          WITH o AS (SELECT ${agentId}::uuid AS agent_id,
            ${sessionId}::uuid AS session_id, ${turnId}::int AS sources_turn,
            'message' AS kind, 'failure:' AS dedupe_key,
            l.channel_id, l.thread_id AS thread_ts
          FROM (SELECT) one LEFT JOIN LATERAL (
            SELECT channel_id, thread_id FROM session_links
            WHERE session_id = ${sessionId}::uuid AND role = 'primary'
            ORDER BY created_at DESC LIMIT 1) l ON true)
          SELECT ${aiLabelOf("o")} AS ai_label FROM o`),
  );
  return row?.ai_label ?? null;
}
