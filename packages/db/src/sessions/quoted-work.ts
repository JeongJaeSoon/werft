import { BEFORE_INPUT_TURN_REASONS } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";

const ran = (t: SQL) =>
  sql`${t}.delivery_started_at IS NOT NULL AND ${t}.status <> 'cancelled'`;
const byPerson = (t: SQL) =>
  sql`(${t}.sent_by_person OR ${t}.from_person_message)`;

/**
 * Whether turn `asked` is one of those whose request is quoted to the turn that
 * is told of the unsaved work after `after`, through `through` (`unsavedWork`).
 */
export const quotedOf = (
  after: SQL,
  through: SQL,
) => sql`asked.sequence > ${after}
          AND asked.sequence <= ${through}
          AND ${ran(sql.raw("asked"))}
          AND (${byPerson(sql.raw("asked"))} OR asked.sequence = ${through})`;

/**
 * The same of turn `t` in any unsaved work: true where it is quoted, false
 * where it is only as the last turn of that work, null where it never is.
 */
export const quotable = sql<boolean | null>`CASE WHEN ${ran(sql.raw("t"))}
  THEN ${byPerson(sql.raw("t"))} END`;

/**
 * The last work the session went on without (`workLeftUnsaved`), as one row or
 * none: the turns after `after` through `through`. It is quoted to those handed
 * out after it through turn `until`, all where that is null: the first that had
 * its input, and none once the session started afresh.
 */
export const leftUnsaved = (session: SQL) => sql`
  SELECT s.unsaved_turn_sequence AS through,
    LEAST(GREATEST(saved.turn, CASE
        WHEN s.context_reset_turn_sequence < s.unsaved_turn_sequence
        THEN s.context_reset_turn_sequence END),
      s.unsaved_turn_sequence - 1) AS after,
    LEAST(next.turn, CASE
      WHEN s.context_reset_turn_sequence >= s.unsaved_turn_sequence
      THEN s.context_reset_turn_sequence END) AS until
  FROM sessions s
  CROSS JOIN LATERAL (
    SELECT COALESCE(max(held.sequence), 0) AS turn
    FROM checkpoints c JOIN turns held ON held.id = c.turn_id
    WHERE c.session_id = s.id
      AND held.sequence <= s.unsaved_turn_sequence) saved
  CROSS JOIN LATERAL (
    SELECT min(since.sequence) AS turn FROM turns since
    WHERE since.session_id = s.id
      AND since.sequence > s.unsaved_turn_sequence
      AND since.delivery_started_at IS NOT NULL
      AND COALESCE(since.terminal_reason, '')
        NOT IN (${sqlLiterals(BEFORE_INPUT_TURN_REASONS)})) next
  WHERE s.id = ${session} AND s.unsaved_turn_sequence IS NOT NULL
    AND (saved.turn < s.unsaved_turn_sequence
      OR EXISTS (SELECT 1 FROM session_endings e
        JOIN turns cut ON cut.id = e.turn_id
        WHERE e.session_id = s.id AND e.saved_at IS NOT NULL
          AND e.continued_at IS NOT NULL
          AND cut.sequence = s.unsaved_turn_sequence))`;
