import type { UsageDecision } from "@werft-ai/platform";
import { and, eq, inArray, ne, type SQL, sql } from "drizzle-orm";
import type { Requester } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { routines, type sessions } from "../schema.ts";

/**
 * The statuses of the turns a routine asked for in a session, from the turn
 * `fromSequence` on, oldest first, as a value in another table's SQL.
 */
export function routineTurnStatuses(
  sessionId: SQL,
  routineId: SQL,
  fromSequence: SQL,
): SQL {
  return sql`ARRAY(SELECT t."status" FROM "turns" t
    WHERE t."session_id" = ${sessionId}
      AND t."requester_kind" = 'routine'
      AND t."requester_id" = ${routineId}::text
      AND t."sequence" >= ${fromSequence}
    ORDER BY t."sequence")`;
}

/** The status of a session's last turn, as a value in another table's SQL. */
export function lastTurnStatus(sessionId: SQL): SQL {
  return sql`(SELECT t."status" FROM "turns" t
    WHERE t."session_id" = ${sessionId}
    ORDER BY t."sequence" DESC LIMIT 1)`;
}

/** Whether a turn of the session waits on a person, as a value in another table's SQL. */
export function turnAwaitsInput(sessionId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM "turns" t
    WHERE t."session_id" = ${sessionId} AND t."status" = 'needs_input')`;
}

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
    usageBasis: usage?.allowed ? usage.basis : null,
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

/** Starting routines for the sessions on one page from the same owner. */
export async function startingRoutinesOf(
  db: Database,
  rows: readonly { session: SessionRequester }[],
) {
  const routineSessions = rows.filter(
    ({ session }) => session.requesterKind === "routine",
  );
  const first = routineSessions[0];
  if (first === undefined) return () => ({});
  const ids = routineSessions.flatMap(
    ({ session }) => session.requesterId ?? [],
  );
  const records = await db
    .select({
      id: routines.id,
      name: routines.name,
      agentId: routines.agentId,
      schedule: routines.schedule,
      timeZone: routines.timeZone,
    })
    .from(routines)
    .where(
      and(
        eq(routines.workspaceId, first.session.ownerId),
        inArray(routines.id, ids),
        ne(routines.state, "deleted"),
      ),
    );
  return (session: SessionRequester) =>
    session.requesterKind === "routine"
      ? {
          startingRoutine:
            records.find((routine) => routine.id === session.requesterId) ??
            null,
        }
      : {};
}
