import type { ConversationId } from "@werft-ai/contracts";
import type { TeamTalkRun } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { answeredTurn, fromTurns } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// How a routine's runs stand in the agent's talk with its team. A run with a
// session is that session's thread. One that never had any stands in the talk
// its routine was in when its time came.

/**
 * Whether turn `turn` of `session` is the work of a routine's run, itself or
 * by going on with it, and the run put it up in the talk. A run does as it
 * ends, which asks once more whether its person may write there; `asking` is
 * of what it waits for meanwhile.
 */
export const toldByTalkRun = (
  of: { session: SQL; turn: SQL },
  { asking = false } = {},
): SQL => sql`EXISTS (
  SELECT 1 ${fromTurns("ot")}
  JOIN conversation_topics rt ON rt.session_id = ot.session_id
    AND rt.conversation_kind = 'team'
  JOIN routine_runs rr ON rr.session_id = ot.session_id
    AND rr.turn_sequence = ${answeredTurn(sql`ot`)}
  WHERE ot.session_id = ${of.session} AND ot.sequence = ${of.turn}
    AND (rr.state = 'ended' ${asking ? sql`OR rr.state = 'open'` : sql``}
      OR (rr.state = 'failed' AND rr.reason IS DISTINCT FROM 'place_unreachable')))`;

/** Whether a run opened topic `o`, a row of conversation_topics, in a talk. */
export const openedByTalkRun = (o: SQL): SQL => sql`(${o}.conversation_kind
  = 'team' AND EXISTS (SELECT 1 FROM routine_runs rr
    WHERE rr.session_id = ${o}.session_id))`;

/** The run is the one that stopped its routine, which stays so. */
const stoppedIt = sql`(r.state = 'paused' AND r.paused_reason = 'misses'
  AND u.state <> 'open' AND NOT EXISTS (SELECT 1 FROM routine_runs later
    WHERE later.routine_id = r.id AND later.scheduled_at > u.scheduled_at))`;

/**
 * The runs that had no session and are told of in the talk, as Slack is told
 * of them: one that failed, one the budget did not take, and the one that
 * stopped its routine.
 */
export const sessionlessTalkRuns = (conversationId: ConversationId): SQL => sql`
  SELECT u.id, u.created_at FROM conversations c
  JOIN routines r ON r.agent_id = c.agent_id
  JOIN routine_runs u ON u.routine_id = r.id AND u.session_id IS NULL
    AND u.talk_team_id = c.managing_team_id
  WHERE c.id = ${conversationId}::uuid AND c.kind = 'team'
    AND (u.state = 'failed'
      OR (u.state = 'skipped' AND u.reason IN ('budget_refused', 'budget_zero'))
      OR ${stoppedIt})`;

/** What is said of each run, by its id. */
export async function talkRunsTold(
  db: Database,
  runIds: readonly string[],
): Promise<
  Map<
    string,
    Pick<TeamTalkRun, "routine_id" | "name" | "state" | "reason" | "stopped">
  >
> {
  if (runIds.length === 0) return new Map();
  const rows = rowsOf<
    { id: string } & Pick<
      TeamTalkRun,
      "routine_id" | "name" | "state" | "reason" | "stopped"
    >
  >(
    await db.execute(sql`
      SELECT u.id, r.id AS routine_id, u.state,
        -- As the routine's own list of runs reads it (runReason).
        CASE WHEN u.state = 'failed' AND u.reason IS NULL
            AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = u.session_id
              AND s.source_deleted_at <= u.ended_at)
          THEN 'source_deleted' ELSE u.reason END AS reason,
        CASE WHEN r.state <> 'deleted' THEN r.name END AS name,
        ${stoppedIt} AS stopped
      FROM routine_runs u JOIN routines r ON r.id = u.routine_id
      WHERE u.id = ANY(${sql.param([...runIds])}::uuid[])`),
  );
  return new Map(rows.map(({ id, ...told }) => [id, told]));
}
