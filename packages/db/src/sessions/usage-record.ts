import { TURN_BUDGET_EXCEEDED_REASON } from "@werft-ai/contracts";
import type {
  StartingRoutine,
  TurnRecord,
  UsageBasis,
  UsageDecision,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Requester } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import type { sessions } from "../schema.ts";
import { answeredUnsaved } from "./answered-cut-turn.ts";
import { leftUnknown } from "./status-sets.ts";
import { budgetRefusedOnTurn, ownTurn } from "./turn-projections.ts";

/**
 * What a run counts its turn `t` as: one that gave its last answer did what
 * the run was for, though its work was not saved.
 */
const statusInRun = () => sql`CASE WHEN ${answeredUnsaved(sql.raw("t"))}
  THEN 'completed' ELSE t."status" END`;

const askedByRoutine = (sessionId: SQL, routineId: SQL, fromSequence: SQL) =>
  sql`t."session_id" = ${sessionId}
    AND t."requester_kind" = 'routine'
    AND t."requester_id" = ${routineId}::text
    AND t."sequence" >= ${fromSequence}`;

const askedByPersonRoutine = (sessionId: SQL) =>
  sql`t."session_id" = ${sessionId}
    AND t."requester_auth" ->> 'method' = 'person_routine'`;

/**
 * The statuses of the turns a routine asked for in a session, from the turn
 * `fromSequence` on, oldest first, as a value in another table's SQL.
 */
export function routineTurnStatuses(
  sessionId: SQL,
  routineId: SQL,
  fromSequence: SQL,
): SQL {
  return sql`ARRAY(SELECT ${statusInRun()} FROM "turns" t
    WHERE ${askedByRoutine(sessionId, routineId, fromSequence)}
    ORDER BY t."sequence")`;
}

/**
 * The statuses of the turns a run of a person's routine made in its session,
 * and of those that carried them on, as an array: not of what the person wrote
 * there since.
 */
export function personRoutineTurnStatuses(sessionId: SQL): SQL {
  return sql`ARRAY(SELECT ${statusInRun()} FROM "turns" t
    WHERE ${askedByPersonRoutine(sessionId)}
    ORDER BY t."sequence")`;
}

const lastAnswerNotSaved = (ofRun: SQL) => sql`coalesce((
  SELECT ${answeredUnsaved(sql.raw("t"))} FROM "turns" t
  WHERE ${ofRun} ORDER BY t."sequence" DESC LIMIT 1), false)`;

/**
 * Whether the last turn a routine's run asked for answered and its work was
 * not saved. `until` is the turn the session's next run began with, or null.
 */
export const routineAnswerNotSaved = (run: {
  sessionId: SQL;
  routineId: SQL;
  from: SQL;
  until: SQL;
}) =>
  lastAnswerNotSaved(sql`${askedByRoutine(run.sessionId, run.routineId, run.from)}
    AND t."sequence" < coalesce(${run.until}, 'infinity'::float8)`);

/** The same of a run of a person's routine, which has its session to itself. */
export const personRoutineAnswerNotSaved = (sessionId: SQL) =>
  lastAnswerNotSaved(askedByPersonRoutine(sessionId));

/** Whether a budget refused a call of one of those turns. */
export function personRoutineBudgetRefused(sessionId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM "turns" t
    WHERE t."session_id" = ${sessionId}
      AND t."requester_auth" ->> 'method' = 'person_routine'
      AND (t."terminal_reason" = ${TURN_BUDGET_EXCEEDED_REASON}
        OR ${budgetRefusedOnTurn(sql`t."session_id"`, sql`t."id"`)}))`;
}

/**
 * The status of a session's last turn, as a value in another table's SQL. A
 * turn of unknown outcome the session went on without reads `failed`: it
 * stops nothing any more.
 */
export function lastTurnStatus(sessionId: SQL): SQL {
  return sql`(SELECT CASE WHEN t."status" = 'outcome_unknown' AND ${leftUnknown("t")}
      THEN 'failed' ELSE t."status" END FROM "turns" t
    WHERE t."session_id" = ${sessionId} AND ${ownTurn(sql.raw("t"))}
    ORDER BY t."sequence" DESC LIMIT 1)`;
}

/** Whether a turn of the session waits on a person, as a value in another table's SQL. */
export function turnAwaitsInput(sessionId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM "turns" t
    WHERE t."session_id" = ${sessionId} AND t."status" = 'needs_input')`;
}

// A stored basis keeps the word it was first written with.
const STORED_BASIS = {
  public: "public",
  team: "team",
  workspace: "workspace",
  manager: "agent_admin",
  team_member: "manager",
  agent_key: "agent_key",
} as const satisfies Record<UsageBasis, string>;

// What a turn, and the session's first one, keep of who asked and why they
// could. A key with no person is the requester itself, and so is a Slack
// bot the agent answers (its Slack user id) and a routine whose run it is.
export function usageRecord(usage: UsageDecision | null, requester: Requester) {
  const kind =
    requester.routineId !== null
      ? ("routine" as const)
      : requester.userId !== null
        ? ("user" as const)
        : requester.apiKeyId !== null
          ? ("api_key" as const)
          : requester.slackBotUserId !== null
            ? ("slack_bot" as const)
            : null;
  return {
    usageBasis: usage?.allowed ? STORED_BASIS[usage.basis] : null,
    usageTeamId: usage?.allowed ? usage.teamId : null,
    requesterKind: kind,
    requesterId:
      kind === "routine"
        ? requester.routineId
        : kind === "user"
          ? requester.userId
          : kind === "api_key"
            ? requester.apiKeyId
            : kind === "slack_bot"
              ? requester.slackBotUserId
              : null,
  };
}

type SessionRequester = Pick<
  typeof sessions.$inferSelect,
  "ownerId" | "requesterKind" | "requesterId"
>;

/** Each turn with the routine that opened it, for the service to judge. */
export async function withStartingRoutines<T extends TurnRecord>(
  db: Database,
  ownerId: string,
  turns: readonly T[],
  sources: Parameters<typeof startingRoutinesOf>[2],
): Promise<T[]> {
  const askers = turns.map((turn) => ({
    turn,
    session: {
      ownerId,
      requesterKind: turn.requester?.kind ?? null,
      requesterId: turn.requester?.id ?? null,
    },
  }));
  const startingRoutineOf = await startingRoutinesOf(db, askers, sources);
  return askers.map(({ turn, session }) => ({
    ...turn,
    ...startingRoutineOf(session),
  }));
}

/** Starting routines for the sessions on one page from the same owner. */
export async function startingRoutinesOf(
  db: Database,
  rows: readonly { session: SessionRequester }[],
  sources: {
    readStartingRoutines?: (
      db: Database,
      workspaceId: string,
      ids: string[],
    ) => Promise<StartingRoutine[]>;
  },
) {
  const routineSessions = rows.filter(
    ({ session }) => session.requesterKind === "routine",
  );
  const first = routineSessions[0];
  if (first === undefined) return () => ({});
  const ids = routineSessions.flatMap(
    ({ session }) => session.requesterId ?? [],
  );
  const records =
    (await sources.readStartingRoutines?.(db, first.session.ownerId, ids)) ??
    [];
  return (session: SessionRequester) =>
    session.requesterKind === "routine"
      ? {
          startingRoutine:
            records.find((routine) => routine.id === session.requesterId) ??
            null,
        }
      : {};
}
