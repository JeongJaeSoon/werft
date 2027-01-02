import {
  CUT_OFF_TURN_REASONS,
  SESSION_STATE_VALUES,
  type SessionState,
  TURN_DRAIN_HELD,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { events, sessions, turns } from "../schema.ts";
import { worksInBackground } from "./background-stop.ts";
import {
  actionableOfSession,
  publicStatusOfSessionIs,
  sessionNeedsInput,
} from "./pending-status.ts";
import { waitsAtSave } from "./saved-point.ts";
import { sessionAlias } from "./session-fragments.ts";
import { sessionAgentDeleted } from "./turn-projections.ts";

// The session's last turn was cut off: by its worker's lost lease, by an
// emergency stop of its channel, or by a server shutdown after which nothing
// carries it on (held for a person). One cancelled before it ran (an
// emergency stop's) is not the last. Nor is it said of a session that goes on
// from its last save: nothing of that turn is left to carry on.
export const LAST_TURN_CUT_OFF = sql<boolean>`coalesce((
  SELECT t.sequence > coalesce(${sessions}.unsaved_turn_sequence, 0)
    AND NOT (${sessions}.admission_state = 'recovery_required'
      AND ${waitsAtSave(sessionAlias("sessions"))})
    AND ((t.status = 'failed' AND t.terminal_reason IN (${sql.join(
      CUT_OFF_TURN_REASONS.map((reason) => sql`${reason}`),
      sql`, `,
    )})) OR (t.status = 'interrupted'
    AND t.terminal_reason = ${TURN_WORKER_DRAINED_REASON}
    AND EXISTS (
      SELECT 1 FROM ${events} e
      WHERE e.session_id = t.session_id AND e.turn_id = t.id
        AND e.type = 'system' AND e.payload ->> 'subtype' = ${TURN_DRAIN_HELD})))
  FROM ${turns} t
  WHERE t.session_id = ${sessions}.id AND t.status <> 'cancelled'
  ORDER BY t.sequence DESC LIMIT 1
), false)`;

/**
 * Whether the outer query's `sessions` row is at `state`: `sessionStateOf` in
 * SQL, for a list's filter and its counts. Every row is at exactly one.
 */
export function sessionStateIs(db: Database, state: SessionState): SQL {
  const admission = sessions.admissionState;
  const parked = sql`${sessions.pauseReason} IS NOT DISTINCT FROM 'awaiting_input'`;
  const parking = and(eq(admission, "pausing"), parked);
  const held = or(
    isNotNull(sessions.adminStop),
    isNotNull(sessions.executionRevokedAt),
    sessionAgentDeleted(sessionAlias("sessions")),
    and(eq(admission, "paused"), not(parked)),
  ) as SQL;
  // What its work is at says it: no admission of its own, no person's stop.
  const works = and(
    or(inArray(admission, ["active", "recovery_required", "paused"]), parking),
    not(held),
  );
  const unopened = eq(admission, "recovery_required");
  const does = (status: Parameters<typeof publicStatusOfSessionIs>[1]) =>
    and(works, publicStatusOfSessionIs(db, status));
  const asks = sessionNeedsInput(db) as SQL;
  const atSave = waitsAtSave(sessionAlias("sessions"));
  const approval = actionableOfSession(db, "permission");
  const rests = and(does("idle"), not(unopened), not(LAST_TURN_CUT_OFF));
  const behind = worksInBackground(sessionAlias("sessions"));
  const where = (): SQL | undefined => {
    switch (state) {
      case "ended":
        return and(eq(admission, "closed"), isNull(sessions.executionId));
      case "ending":
        return or(
          eq(admission, "closing"),
          and(eq(admission, "closed"), isNotNull(sessions.executionId)),
        );
      case "stopping":
        return or(
          eq(admission, "stopping"),
          and(eq(admission, "pausing"), not(parked)),
        );
      case "stopped":
        return or(
          eq(admission, "stopped"),
          and(
            held,
            or(
              inArray(admission, [
                "active",
                "recovery_required",
                "paused",
                "resuming",
              ]),
              parking,
            ),
          ),
          and(does("stopped"), not(unopened)),
        );
      case "resuming":
        return and(eq(admission, "resuming"), not(held));
      case "needs_approval":
        return and(does("needs_input"), exists(approval));
      case "needs_input":
        return and(does("needs_input"), notExists(approval));
      case "needs_look":
        return or(
          and(does("failed"), not(unopened)),
          and(works, unopened, not(asks), not(atSave)),
        );
      case "cut_off":
        return and(does("idle"), not(unopened), LAST_TURN_CUT_OFF);
      case "background":
        return and(rests, behind);
      case "idle":
        return or(
          and(works, unopened, not(asks), atSave),
          and(rests, not(behind)),
        );
      case "queued":
      case "running":
        return and(does(state), not(unopened));
    }
  };
  return where() as SQL;
}

/** The state of the outer query's `sessions` row, for a read of a few. */
export const sessionStateWord = (db: Database) =>
  sql<SessionState>`(CASE ${sql.join(
    SESSION_STATE_VALUES.map(
      (state) =>
        sql`WHEN ${sessionStateIs(db, state)} THEN ${sql.raw(`'${state}'`)}`,
    ),
    sql` `,
  )} END)`;

/** The state each of the sessions `ids` is at now. */
export async function sessionStatesOf(
  db: Database,
  ids: readonly string[],
): Promise<Map<string, SessionState>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: sessions.id, state: sessionStateWord(db) })
    .from(sessions)
    .where(inArray(sessions.id, [...ids]));
  return new Map(rows.map(({ id, state }) => [id, state]));
}
