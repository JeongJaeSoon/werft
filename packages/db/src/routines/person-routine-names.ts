import type { SessionId } from "@werft-ai/contracts";
import type { OwnedName, TurnRecord } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { personRoutineNameShownTo } from "./shown-names.ts";

/** Whether topic `topicSession`'s session is a run of a person's routine. */
export const openedByPersonRoutine = (topicSession: SQL) => sql`EXISTS (
  SELECT 1 FROM person_routine_runs rr WHERE rr.session_id = ${topicSession})`;

/** The routine whose run each of the sessions is; a deleted one has no name. */
export type NamedPersonRun = OwnedName & {
  sessionId: SessionId;
  routineId: string;
  deleted: boolean;
};

/**
 * The person's own routines that opened the sessions: another's are not
 * among them, whoever's sessions were asked about.
 */
export async function namedPersonRuns(
  db: Database,
  person: { workspaceId: string; userId: string | SQL },
  sessionIds: readonly string[],
): Promise<NamedPersonRun[]> {
  if (sessionIds.length === 0) return [];
  return rowsOf<NamedPersonRun>(
    await db.execute(sql`
      SELECT rr.session_id AS "sessionId", r.id AS "routineId", r.name,
        ${personRoutineNameShownTo("r")} AS "nameShownTo",
        r.state = 'deleted' AS deleted
      FROM person_routine_runs rr
      JOIN person_routines r ON r.id = rr.routine_id
      WHERE rr.session_id = ANY(${sql.param([...sessionIds])}::uuid[])
        AND r.workspace_id::text = ${person.workspaceId}
        AND r.user_id = ${person.userId}::uuid`),
  );
}

/**
 * A run's first turn with the name of its routine, for whoever reads the
 * session: the run is its person's alone, and its title says it too.
 */
export async function withPersonRoutine<T extends TurnRecord>(
  db: Database,
  workspaceId: string,
  sessionId: string,
  turns: T[],
): Promise<T[]> {
  if (!turns.some(({ turn_id }) => turn_id === "1")) return turns;
  const person = sql`(SELECT s.created_by_user_id FROM sessions s
    WHERE s.id = ${sessionId}::uuid)`;
  const [personRoutine] = await namedPersonRuns(
    db,
    { workspaceId, userId: person },
    [sessionId],
  );
  return personRoutine === undefined
    ? turns
    : turns.map((turn) =>
        turn.turn_id === "1" ? { ...turn, personRoutine } : turn,
      );
}
