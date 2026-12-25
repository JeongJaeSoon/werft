import { sql } from "drizzle-orm";
import { pushIntentActorOf, pushRequesterOf } from "../action/index.ts";
import { actorOfTurn } from "../sessions/index.ts";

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
  SELECT jsonb_build_object('requestedBy', (
    SELECT u.display_name FROM users u WHERE u.id = CASE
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
    END)) || CASE WHEN fs.found_by_search IS NULL THEN '{}'
      ELSE jsonb_build_object('channelsRead', fs.found_by_search) END
  FROM agents a
  LEFT JOIN sessions fs ON fs.id = ${row}.session_id
    AND (${row}.dedupe_key LIKE 'reply:%' OR ${row}.dedupe_key LIKE 'after_turn:%')
  WHERE a.id = ${row}.agent_id
    AND (a.conversation_rollout = 'on' OR fs.found_by_search IS NOT NULL)
)`;
};
