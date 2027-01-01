import { ROOTED_REQUESTER_METHODS } from "@werft-ai/contracts";
import {
  type AnyColumn,
  and,
  eq,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { routineRuns, routines, sessions, turns } from "../schema.ts";
import { mentionIdOf, wordsFrom } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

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

const ROOTED_METHODS_SQL = [...ROOTED_REQUESTER_METHODS]
  .map((method) => `'${method}'`)
  .join(", ");

export type RoutineOfTurn =
  | { routine_id: string; routine_run_id: string }
  | { routine_id?: undefined; routine_run_id?: undefined };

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
 * Whether `requesterId` names a look-around routine, inside a query. Cast on
 * that side, so the routine is read by its key; only a routine's requester id
 * is cast, any other kind's need not be a uuid.
 */
export const isLookAroundRoutine = (
  requesterKind: AnyColumn,
  requesterId: AnyColumn,
): SQL => sql`EXISTS (
  SELECT 1 FROM ${routines}
  WHERE ${routines.id} = CASE WHEN ${requesterKind} = 'routine'
      THEN ${requesterId}::uuid END
    AND ${routines.kind} = 'look_around')`;

/**
 * Whether the input that caused a turn is a run of one of the agent's
 * look-around routines: such a turn only reads. A person's word in the same
 * session is that person's, and reads and writes as their own.
 */
export async function causeIsLookAround(
  db: Database,
  cause: TurnCause | null,
  agentId: string,
): Promise<boolean> {
  if (cause?.kind !== "routine" || cause.id === null) return false;
  const [routine] = await db
    .select({ id: routines.id })
    .from(routines)
    .where(
      and(
        sql`${routines.id}::text = ${cause.id}`,
        eq(routines.agentId, agentId),
        eq(routines.kind, "look_around"),
      ),
    )
    .limit(1);
  return routine !== undefined;
}

/**
 * Whether a routine that updates a repository's packages ran in the session,
 * deleted since or not, or in one it was forked from, carries on or was handed
 * its work by, however many sessions ago: a person merges what such a session
 * opens, whoever writes in it later.
 */
export async function sessionNeverMerges(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [run] = rowsOf(
    await db.execute(sql`
      WITH RECURSIVE origins AS (
        SELECT ${sessionId}::uuid AS id
        UNION
        SELECT b.source_id FROM origins JOIN (
          SELECT w.session_id, w.source_id FROM ${wordsFrom} w
          UNION ALL
          SELECT s.id, s.handed_from_session_id FROM ${sessions} s
          WHERE s.handed_from_session_id IS NOT NULL
        ) b ON b.session_id = origins.id
      )
      SELECT 1 FROM origins
      JOIN ${turns} t ON t.session_id = origins.id AND t.requester_kind = 'routine'
      JOIN ${routines} q ON q.id::text = t.requester_id
      WHERE q.updates_repository_id IS NOT NULL
      LIMIT 1`),
  );
  return run !== undefined;
}

/**
 * Whose word the session goes on by now. `unasked`: a turn no person asked
 * for, in which Werft merges nothing. `mentionId`: the comment on GitHub it
 * goes on for. Read of the turn that runs, else of the last that started; the
 * agent's own after a push is of the turn before it.
 */
export async function sessionAskedBy(
  db: Database,
  sessionId: string,
): Promise<{ unasked: boolean; mentionId: string | null }> {
  const method = sql`coalesce(${turns.requesterAuth} ->> 'method', '')`;
  const [turn] = await db
    .select({
      unasked: sql<boolean>`${method} = 'wait' AND ${turns.requesterAuth} ->> 'unasked' IS NOT DISTINCT FROM 'true'`,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        ne(turns.status, "queued"),
        or(
          isNull(turns.requesterKind),
          ne(turns.requesterKind, "agent"),
          sql`${method} IN ('wait', 'github_mention')`,
        ),
      ),
    )
    .orderBy(
      sql`${turns.status} IN ('running', 'needs_input') DESC, ${turns.sequence} DESC`,
    )
    .limit(1);
  return {
    unasked: turn?.unasked === true,
    mentionId: mentionIdOf(turn?.requesterAuth),
  };
}

/** `sessionAskedBy`, for who asks only whether a person did. */
export const sessionUnasked = async (db: Database, sessionId: string) =>
  (await sessionAskedBy(db, sessionId)).unasked;

/**
 * Whether an attempt's call reads only now: a look-around run caused any turn
 * the attempt has run. What a turn started may outlive it, in the engine or
 * beside it, so a later turn of the attempt reads only too; a new worker
 * takes the next turn that may write (`leavesAtBoundary`). An attempt that
 * has run none carries on the session's last turn that started. A queued
 * turn has not started and says nothing yet.
 */
export async function attemptReadsOnly(
  db: Database,
  input: { sessionId: string; attemptId: string; agentId: string },
): Promise<boolean> {
  const ran = (where?: SQL) =>
    db
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, input.sessionId),
          eq(turns.attemptId, input.attemptId),
          where,
        ),
      )
      .limit(1);
  if ((await ran()).length === 0) return sessionReadsOnly(db, input);
  const lookedAround = await ran(
    turnCarriesRoutine(
      sql`${turns.sessionId}`,
      sql`${turns.sequence}`,
      sql`${input.agentId}`,
      "look_around",
    ),
  );
  return lookedAround.length > 0;
}

/**
 * Whether the session's last started turn is a look-around run's or the
 * agent's own after one. A queued turn has not started and says nothing yet.
 */
export async function sessionReadsOnly(
  db: Database,
  input: { sessionId: string; agentId: string },
): Promise<boolean> {
  const [turn] = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(eq(turns.sessionId, input.sessionId), ne(turns.status, "queued")),
    )
    .orderBy(sql`${turns.sequence} DESC`)
    .limit(1);
  if (turn === undefined) return false;
  return causeIsLookAround(
    db,
    await causeOfTurn(db, {
      sessionId: input.sessionId,
      turn: { sequence: turn.sequence },
    }),
    input.agentId,
  );
}

/**
 * In SQL: whether the turn at `sequence` of the session is, or carries on,
 * work of one of the agent's routines, of `kind` alone when given. The answer `causeOfTurn` gives: a
 * follow-up's root, else the last input at or before the turn that was not
 * the agent's own.
 */
export const turnCarriesRoutine = (
  sessionId: SQL,
  sequence: SQL,
  agentId: SQL,
  kind?: "look_around",
) => sql`EXISTS (
  SELECT 1 FROM ${routines} cause_routine
  WHERE cause_routine.agent_id = ${agentId}
    ${kind === undefined ? sql`` : sql`AND cause_routine.kind = ${kind}`}
    AND cause_routine.id::text = COALESCE((
      SELECT CASE
        WHEN rooted.requester_auth->>'method' IN (${sql.raw(ROOTED_METHODS_SQL)})
          AND rooted.requester_auth->'root'->>'requester_kind' <> 'agent'
        THEN CASE WHEN rooted.requester_auth->'root'->>'requester_kind' = 'routine'
          THEN rooted.requester_auth->'root'->>'requester_id' ELSE '' END
        END
      FROM ${turns} rooted
      WHERE rooted.session_id = ${sessionId} AND rooted.sequence = ${sequence}
    ), (
      SELECT CASE WHEN last_input.requester_kind = 'routine'
        THEN last_input.requester_id END
      FROM ${turns} last_input
      WHERE last_input.session_id = ${sessionId}
        AND last_input.sequence <= ${sequence}
        AND last_input.requester_kind IS DISTINCT FROM 'agent'
      ORDER BY last_input.sequence DESC LIMIT 1)))`;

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
  input: { sessionId: string; agentId: string | null } & (
    | { turn: { sequence: number } | { id: number } }
    | { cause: TurnCause | null }
  ),
): Promise<RoutineOfTurn> {
  if (input.agentId === null) return {};
  const cause = "cause" in input ? input.cause : await causeOfTurn(db, input);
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
