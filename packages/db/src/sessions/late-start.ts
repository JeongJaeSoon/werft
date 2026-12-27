import { UNFINISHED_TURN_STATUSES } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";
import { LAUNCHABLE_ADMISSION_STATES } from "./launch-gate.ts";
import type { Expression } from "./session-fragments.ts";

/** Whether turn `t` of session `s` has yet to start and will by itself. */
const toStart = (t: SQL, s: SQL) => sql`(
  ${t}.status = 'queued' AND ${t}.started_at IS NULL
  AND ${s}.admission_state IN (${sqlLiterals(LAUNCHABLE_ADMISSION_STATES)})
  AND ${s}.execution_revoked_at IS NULL
  AND ${s}.source_deleted_at IS NULL
  AND ${s}.takeover_required_at IS NULL)`;

/**
 * The turns a person asked for in Slack that no worker has taken `lateMs`
 * after they could start, whatever holds them: no slot, no room, or a launch
 * tried again. Columns: session_id, turn. Only a session's first unfinished
 * turn, as one behind it waits for work of its own; and the wait counts anew
 * from the end of the turn before, and from a resume, which signals the
 * session again.
 */
export const lateStarts = (lateMs: number) => {
  const late = sql`clock_timestamp() - make_interval(secs => ${lateMs / 1_000})`;
  return sql`
    SELECT ht.session_id, ht.sequence AS turn
    FROM unassigned_sessions hu
    JOIN sessions hs ON hs.id = hu.session_id
    JOIN turns ht ON ht.session_id = hs.id
    WHERE hu.signaled_at <= ${late}
      AND ht.created_at <= ${late}
      AND ${toStart(sql.raw("ht"), sql.raw("hs"))}
      AND (ht.sent_by_person OR ht.from_person_message)
      AND ht.channel = 'slack'
      AND NOT EXISTS (
        SELECT 1 FROM turns bt
        WHERE bt.session_id = ht.session_id AND (bt.ended_at > ${late}
          OR (bt.sequence < ht.sequence
            AND bt.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))))`;
};

/** Whether turn `turn` of `session` has yet to start and will by itself. */
export const stillToStart = (session: Expression, turn: Expression) =>
  sql`EXISTS (
    SELECT 1 FROM turns wt JOIN sessions ws ON ws.id = wt.session_id
    WHERE wt.session_id = ${session} AND wt.sequence = ${turn}
      AND ${toStart(sql.raw("wt"), sql.raw("ws"))})`;
