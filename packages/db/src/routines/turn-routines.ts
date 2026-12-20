import type { TurnSummary } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { and, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import { agentNamedInSession } from "../access-control/index.ts";
import { isUuid } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, routines, sessions } from "../schema.ts";

/**
 * Names the routine of each turn a routine opened, in one statement for the
 * whole page. Only a routine of the session's own workspace is named, a
 * deleted one too, by the name it has now. With `viewer`, a session whose
 * agent the viewer may not see by name (`agent_hidden`) names none, as the
 * routine belongs to that agent; without, the read is internal.
 */
export async function withTurnRoutines<
  T extends Pick<TurnSummary, "requester" | "routine">,
>(
  db: Database,
  sessionId: string,
  turns: readonly T[],
  viewer?: SessionViewer,
): Promise<T[]> {
  const idOf = (turn: T) =>
    turn.requester?.kind === "routine" && isUuid(turn.requester.id)
      ? turn.requester.id.toLowerCase()
      : null;
  const ids = [...new Set(turns.flatMap((turn) => idOf(turn) ?? []))];
  if (ids.length === 0) return [...turns];
  const named = await db
    .select({ id: routines.id, name: routines.name })
    .from(routines)
    .innerJoin(
      sessions,
      and(
        eq(sessions.id, sessionId),
        eq(sessions.workspaceId, routines.workspaceId),
      ),
    )
    .where(
      and(
        inArray(routines.id, ids),
        viewer === undefined
          ? undefined
          : or(
              isNull(sessions.agentReleaseId),
              exists(
                db
                  .select({ one: sql`1` })
                  .from(agentReleases)
                  .innerJoin(agents, eq(agents.id, agentReleases.agentId))
                  .where(
                    and(
                      eq(agentReleases.id, sessions.agentReleaseId),
                      agentNamedInSession(
                        db,
                        agents.workspaceId,
                        {
                          userId: viewer.userId,
                          keyAgentId: viewer.keyAgentId ?? null,
                        },
                        agents.id,
                      ),
                    ),
                  ),
              ),
            ),
      ),
    );
  const names = new Map(named.map((routine) => [routine.id, routine.name]));
  return turns.map((turn) => {
    const id = idOf(turn);
    const name = id === null ? undefined : names.get(id);
    return id === null || name === undefined
      ? turn
      : { ...turn, routine: { id, name } };
  });
}
