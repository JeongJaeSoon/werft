import { type TurnStatus, UNFINISHED_TURN_STATUSES } from "@werft-ai/contracts";
import type { StandingFact } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { turns } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { sessionHidden } from "./hidden-session.ts";
import { type Expression, expression } from "./session-fragments.ts";

// What a session says of a notice about it that is still up, as SQL another
// domain puts in its own statement.

/** Whether `session` is closed, or hidden by the cleanup: none of it goes on. */
export const sessionOver = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions os WHERE os.id = ${session}
    AND (os.admission_state = 'closed' OR ${sessionHidden("os")}))`;

/** Whether `session` is hidden, for as long as nobody restores it. */
export const sessionPutAway = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions hs WHERE hs.id = ${session}
    AND ${sessionHidden("hs")})`;

/** Whether `session`'s work is closed while something of it still runs. */
export const sessionWrapsUp = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions ws WHERE ws.id = ${session}
    AND (ws.admission_state = 'closing'
      OR (ws.admission_state = 'closed' AND ws.execution_id IS NOT NULL)))`;

/** Whether `session` takes work now: not stopped, paused, held or closing. */
export const sessionTakesWork = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions gs WHERE gs.id = ${session}
    AND gs.admission_state IN ('active', 'resuming'))`;

/**
 * Whether a person paused `session`, which their resume alone takes on: what
 * the platform paused has a reason, and a line of its own.
 */
export const sessionPausedByHand = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions ps WHERE ps.id = ${session}
    AND ps.admission_state IN ('pausing', 'paused')
    AND ps.pause_reason IS NULL)`;

/**
 * Whether a turn of `session` began after turn `turn`, or, where that is null,
 * after `at`. One stopped before it began carried nothing on.
 */
export const laterTurnBegan = (
  session: Expression,
  turn: Expression,
  at: Expression,
) => sql`EXISTS (
  SELECT 1 FROM turns lt WHERE lt.session_id = ${session}
    AND lt.started_at IS NOT NULL
    AND CASE WHEN ${turn} IS NULL THEN lt.started_at > ${at}
      ELSE lt.sequence > ${turn} END)`;

/** Whether a turn of `session` after turn `turn` is at one of `statuses`. */
export const laterTurnAt = (
  session: Expression,
  turn: Expression,
  statuses: readonly TurnStatus[],
) => sql`EXISTS (
  SELECT 1 FROM turns st WHERE st.session_id = ${session}
    AND st.sequence > ${turn} AND st.status IN (${sqlLiterals(statuses)}))`;

/**
 * Whether a turn after `turn` goes on from it, still queued or not, so that a
 * [Continue] of it makes none (`continuedTurn`).
 */
export const goneOnFrom = (
  session: Expression,
  turn: Expression,
) => sql`EXISTS (
  SELECT 1 FROM turns gt WHERE gt.session_id = ${session}
    AND gt.sequence > ${turn} AND gt.status <> 'cancelled')`;

/**
 * Whether the turn of row id `turn` runs on, or ran to its end, after its last
 * request was answered, and not with a no.
 */
export const turnAnswered = (turn: Expression) => sql`EXISTS (
  SELECT 1 FROM turns at
  JOIN LATERAL (
    SELECT lr.* FROM pending_requests lr WHERE lr.turn_id = at.id
    ORDER BY lr.created_at DESC, lr.request_id LIMIT 1) aq ON true
  WHERE at.id = ${turn} AND at.status IN ('running', 'completed')
    AND aq.answered_at IS NOT NULL
    AND aq.answer ->> 'decision' IS DISTINCT FROM 'deny'
    AND coalesce(aq.settled_outcome, 'answered') = 'answered')`;

// A turn's question about an account is over with its session, or by the next
// turn: nothing else tells of one that a turn left as it ended.
const factOfTurn = (turn: {
  session: Expression;
  sequence: Expression;
  at: Expression;
}) => {
  const over = sessionOver(turn.session);
  const later = laterTurnBegan(turn.session, turn.sequence, turn.at);
  return {
    session_over: over,
    later_turn: later,
    later_turn_open: laterTurnAt(
      turn.session,
      turn.sequence,
      UNFINISHED_TURN_STATUSES,
    ),
    later_turn_done: laterTurnAt(turn.session, turn.sequence, ["completed"]),
    gone_on: goneOnFrom(turn.session, turn.sequence),
    ask_over: sql`(${over} OR ${later})`,
  } satisfies { [fact in StandingFact]?: SQL };
};

/** Which facts hold of the turn a builder statement reads, as an array. */
export const standingFactsOfTurn = sql<
  StandingFact[]
>`to_json(array_remove(ARRAY[${sql.join(
  Object.entries(
    factOfTurn({
      session: expression(sql`${turns.sessionId}`),
      sequence: expression(sql`${turns.sequence}`),
      at: expression(sql`${turns.createdAt}`),
    }),
  ).map(([fact, holds]) => sql`CASE WHEN ${holds} THEN ${fact}::text END`),
  sql`, `,
)}], NULL))`;

/** Whether a source of `session` was deleted by `at`, which stops its work. */
export const sessionSourceDeletedBy = (session: Expression, at: Expression) =>
  sql`EXISTS (
  SELECT 1 FROM sessions ds WHERE ds.id = ${session}
    AND ds.source_deleted_at <= ${at})`;

/**
 * Whether nobody has to ask for `host`:`port` for `agent` any more: a request
 * of its own is open or was decided after `at`, an owner allowed the address,
 * or a block shuts it.
 */
export const addressSettled = ({
  agent,
  host,
  port,
  at,
}: Record<"agent" | "host" | "port" | "at", Expression>) => sql`(EXISTS (
  SELECT 1 FROM egress_allow_requests ar
  JOIN egress_allow_request_agents ra ON ra.request_id = ar.id
  WHERE ra.agent_id = ${agent} AND ar.host = ${host} AND ar.port = ${port}
    AND (ar.state = 'open'
      OR (ar.state IN ('allowed', 'returned') AND ar.decided_at >= ${at})))
  OR EXISTS (
  SELECT 1 FROM agents sa
  JOIN egress_bundle_entries be ON be.workspace_id = sa.workspace_id
  JOIN egress_bundle_places bp ON bp.bundle_id = be.bundle_id
  WHERE sa.id = ${agent} AND be.port = ${port}
    AND (bp.agent_id IS NULL OR bp.agent_id = sa.id)
    AND CASE be.kind WHEN 'block' THEN be.host = ${host}
        OR (be.host LIKE '*.%'
          AND right(${host}, length(be.host) - 1) = substr(be.host, 2))
      WHEN 'allow' THEN be.host = ${host} AND be.methods IS NULL
        AND cardinality(be.path_patterns) = 0 END))`;

/** Whether the work of `session` was saved after `at`. */
export const sessionSavedAfter = (session: Expression, at: Expression) =>
  sql`EXISTS (
  SELECT 1 FROM sessions ss WHERE ss.id = ${session}
    AND ss.checkpoint_committed_at > ${at})`;
