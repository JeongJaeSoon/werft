import { BEFORE_INPUT_TURN_REASONS } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";

/**
 * Whether turn `asked` is one of those whose request is quoted to the turn that
 * is told of the unsaved work after `after`, through `through` (`unsavedWork`).
 */
export const quotedOf = (
  after: SQL,
  through: SQL,
) => sql`asked.sequence > ${after}
          AND asked.sequence <= ${through}
          AND asked.delivery_started_at IS NOT NULL
          AND asked.status <> 'cancelled'
          AND (asked.sent_by_person OR asked.from_person_message
            OR asked.sequence = ${through})`;

/**
 * The turns whose requests turn `t` was quoted, by sequence. A release from
 * before `quoted_after` wrote that of no turn: the first one handed out after
 * the last work its session went on without (`workLeftUnsaved`) was.
 */
export const quotedTurns = sql<number[]>`ARRAY(
  SELECT asked.sequence FROM (
    SELECT t.quoted_after AS after, t.quoted_through AS through
    WHERE t.quoted_after IS NOT NULL
    UNION ALL
    SELECT LEAST(GREATEST(saved.turn, CASE
        WHEN s.context_reset_turn_sequence < s.unsaved_turn_sequence
          THEN s.context_reset_turn_sequence END),
      s.unsaved_turn_sequence - 1), s.unsaved_turn_sequence
    FROM sessions s CROSS JOIN LATERAL (
      SELECT COALESCE(max(held.sequence), 0) AS turn
      FROM checkpoints c JOIN turns held ON held.id = c.turn_id
      WHERE c.session_id = s.id
        AND held.sequence <= s.unsaved_turn_sequence) saved
    WHERE t.quoted_after IS NULL AND t.delivery_started_at IS NOT NULL
      AND s.id = t.session_id AND s.unsaved_turn_sequence < t.sequence
      AND (s.context_reset_turn_sequence >= s.unsaved_turn_sequence
        AND s.context_reset_turn_sequence < t.sequence) IS NOT TRUE
      AND NOT EXISTS (SELECT 1 FROM turns since
        WHERE since.session_id = s.id
          AND since.sequence > s.unsaved_turn_sequence
          AND since.sequence < t.sequence
          AND since.delivery_started_at IS NOT NULL
          AND COALESCE(since.terminal_reason, '') NOT IN (${sql.join(
            BEFORE_INPUT_TURN_REASONS.map((reason) => sql`${reason}`),
            sql`, `,
          )}))
      AND (saved.turn < s.unsaved_turn_sequence
        OR EXISTS (SELECT 1 FROM session_endings e
          JOIN turns cut ON cut.id = e.turn_id
          WHERE e.session_id = s.id AND e.saved_at IS NOT NULL
            AND e.continued_at IS NOT NULL
            AND cut.sequence = s.unsaved_turn_sequence))) work
  JOIN turns asked ON asked.session_id = t.session_id
    AND asked.sequence < t.sequence
    AND ${quotedOf(sql`work.after`, sql`work.through`)})`;
