import { ROOTED_REQUESTER_METHODS } from "@werft-ai/contracts";
import { and, eq, isNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { routineRuns, routines, turns } from "../schema.ts";

/**
 * A person's turn is the person's, and a missing or unknown kind names
 * nothing. The agent's own turn is not on the list: it is judged by the input
 * that caused it (see `causeOfTurn`), never by its own kind.
 */
const ROUTINE_NAMING_REQUESTER_KINDS = new Set<string>([
  "routine",
  "api_key",
  "slack_bot",
]);

export type RoutineOfTurn = { routine_id?: string; routine_run_id?: string };

/** The input a turn carries on: its requester, and the turn's own sequence. */
export type TurnCause = {
  kind: string | null;
  id: string | null;
  sequence: number;
};

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * What caused a turn, for the work it does to be judged as that input's. A
 * turn someone sent is its own cause. A follow-up of a push or a wait names
 * the requester it carries on. The agent's own turn otherwise carries on the
 * last input before it that was not the agent's own: a person's word, a
 * routine's run. Null when the turn is not found or nothing came before the
 * agent's turn.
 */
export async function causeOfTurn(
  db: Database,
  input: { sessionId: string; turn: { sequence: number } | { id: number } },
): Promise<TurnCause | null> {
  const [asked] = await db
    .select({
      sequence: turns.sequence,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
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
  if (asked === undefined) return null;
  const auth = objectOf(asked.requesterAuth);
  const root = ROOTED_REQUESTER_METHODS.has(auth?.method)
    ? objectOf(auth?.root)
    : null;
  if (
    root !== null &&
    typeof root.requester_kind === "string" &&
    root.requester_kind !== "agent"
  ) {
    return {
      kind: root.requester_kind,
      id: typeof root.requester_id === "string" ? root.requester_id : null,
      sequence: asked.sequence,
    };
  }
  if (asked.requesterKind !== "agent") {
    return {
      kind: asked.requesterKind,
      id: asked.requesterId,
      sequence: asked.sequence,
    };
  }
  const [before] = await db
    .select({
      sequence: turns.sequence,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        lt(turns.sequence, asked.sequence),
        or(isNull(turns.requesterKind), ne(turns.requesterKind, "agent")),
      ),
    )
    .orderBy(sql`${turns.sequence} DESC`)
    .limit(1);
  return before === undefined
    ? null
    : {
        kind: before.requesterKind,
        id: before.requesterId,
        sequence: before.sequence,
      };
}

/**
 * In SQL: whether the turn at `sequence` of the session carries on a routine's
 * run of the agent, that is whether the last input at or before it that was
 * not the agent's own is a turn of one of the agent's routines. The same
 * answer as `causeOfTurn` gives for a turn nothing roots elsewhere.
 */
export const turnCarriesRoutine = (
  sessionId: SQL,
  sequence: SQL,
  agentId: SQL,
) => sql`EXISTS (
  SELECT 1 FROM ${turns} cause_turn
  JOIN ${routines} cause_routine
    ON cause_routine.id::text = cause_turn.requester_id
  WHERE cause_turn.session_id = ${sessionId}
    AND cause_turn.requester_kind = 'routine'
    AND cause_routine.agent_id = ${agentId}
    AND cause_turn.sequence = (
      SELECT max(last_input.sequence) FROM ${turns} last_input
      WHERE last_input.session_id = ${sessionId}
        AND last_input.sequence <= ${sequence}
        AND last_input.requester_kind IS DISTINCT FROM 'agent'))`;

/**
 * The routine run a turn belongs to, for a record of what the turn did to
 * name: the agent's latest run on the session at or before the input that
 * caused the turn. Nothing when the turn is not found, when no run of this
 * agent's routines began by then, or when the input's requester kind is not
 * in ROUTINE_NAMING_REQUESTER_KINDS. The agent's own turn after a person's
 * word names none; after a routine's run, that routine.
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
  const cause = await causeOfTurn(db, input);
  if (cause === null || !ROUTINE_NAMING_REQUESTER_KINDS.has(cause.kind ?? "")) {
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
      r.turnSequence <= cause.sequence &&
      (cause.kind !== "routine" || r.routineId === cause.id),
  );
  return run === undefined
    ? {}
    : { routine_id: run.routineId, routine_run_id: run.id };
}
