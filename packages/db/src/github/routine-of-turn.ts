import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { routineRuns, routines, turns } from "../schema.ts";

/**
 * A person's turn is the person's, and a missing or unknown kind names
 * nothing. The agent's own turn is on the list: it carries a routine's run on
 * once the run began, and one before the run is not that run's (see
 * `routineOfTurn`).
 */
const ROUTINE_NAMING_REQUESTER_KINDS = new Set<string>([
  "routine",
  "agent",
  "api_key",
  "slack_bot",
]);

export type RoutineOfTurn = { routine_id?: string; routine_run_id?: string };

/**
 * The routine run a turn belongs to, for a record of what the turn did to
 * name: the agent's latest run on the session at or before that turn. Nothing
 * when the turn is not found, when no run of this agent's routines began by
 * that turn, or when the turn's requester kind is not in
 * ROUTINE_NAMING_REQUESTER_KINDS.
 */
export async function routineOfTurn(
  db: Database,
  input: {
    sessionId: string;
    agentId: string | null;
    turn: { sequence: number } | { id: number };
  },
): Promise<RoutineOfTurn> {
  if (input.agentId === null) return {};
  const [asked] = await db
    .select({
      sequence: turns.sequence,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        "id" in input.turn
          ? eq(turns.id, input.turn.id)
          : eq(turns.sequence, input.turn.sequence),
      ),
    )
    .limit(1);
  if (
    asked === undefined ||
    !ROUTINE_NAMING_REQUESTER_KINDS.has(asked.requesterKind ?? "")
  ) {
    return {};
  }
  const runs = await db
    .select({
      id: routineRuns.id,
      routineId: routineRuns.routineId,
      turnSequence: routineRuns.turnSequence,
    })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(
      and(
        eq(routineRuns.sessionId, input.sessionId),
        eq(routines.agentId, input.agentId),
      ),
    )
    .orderBy(sql`${routineRuns.turnSequence} DESC NULLS LAST`);
  // A routine's own turn names the routine that asked for it.
  const run = runs.find(
    (r) =>
      r.turnSequence !== null &&
      r.turnSequence <= asked.sequence &&
      (asked.requesterKind !== "routine" || r.routineId === asked.requesterId),
  );
  return run === undefined
    ? {}
    : { routine_id: run.routineId, routine_run_id: run.id };
}
