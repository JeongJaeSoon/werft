import type { SessionReader } from "@werft-ai/platform";
import { and, eq, inArray, not, or } from "drizzle-orm";
import {
  agentNamedInSession,
  agentOfRoutine,
} from "../access-control/index.ts";
import { isUuid } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions } from "../schema.ts";

/** What `SessionReader` tells of the agents a receipt names, over Postgres. */
export const receiptAgentsOn = (db: Database) => ({
  routineAgent: routineAgentOn(db),
  hiddenAgentRefs: hiddenAgentRefsOn(db),
});

const routineAgentOn =
  (db: Database): SessionReader["routineAgent"] =>
  async (ownerId, routineId) => {
    if (!isUuid(ownerId) || !isUuid(routineId)) return null;
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.workspaceId, ownerId),
          inArray(agents.id, agentOfRoutine(db, routineId)),
        ),
      );
    return agent?.id ?? null;
  };

function hiddenAgentRefsOn(db: Database): SessionReader["hiddenAgentRefs"] {
  return async (ownerId, viewer, refs) => {
    const agentIds = new Set<string>();
    const releaseIds = new Set<string>();
    if (!isUuid(ownerId)) return { agentIds, releaseIds };
    const unusable = not(agentNamedInSession(db, ownerId, viewer, agents.id));
    const named = refs.agentIds.filter(isUuid).map((id) => id.toLowerCase());
    const ofRoutine =
      refs.routineId !== undefined && isUuid(refs.routineId)
        ? inArray(agents.id, agentOfRoutine(db, refs.routineId))
        : undefined;
    // A guest is not told of the agent through a routine closed to guests.
    const closedRoutine =
      viewer.guest && refs.routineId !== undefined && isUuid(refs.routineId)
        ? inArray(
            agents.id,
            agentOfRoutine(db, refs.routineId, { closedToGuests: true }),
          )
        : undefined;
    if (named.length > 0 || ofRoutine !== undefined) {
      for (const row of await db
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, ownerId),
            or(inArray(agents.id, named), ofRoutine),
            or(unusable, closedRoutine),
          ),
        )) {
        agentIds.add(row.id);
      }
    }
    const releaseWhere = [
      refs.releaseIds.length > 0
        ? inArray(agentReleases.id, [...refs.releaseIds])
        : undefined,
      refs.sessionId !== null && isUuid(refs.sessionId)
        ? inArray(
            agentReleases.id,
            db
              .select({ id: sessions.agentReleaseId })
              .from(sessions)
              .where(
                and(
                  eq(sessions.id, refs.sessionId),
                  eq(sessions.ownerId, ownerId),
                ),
              ),
          )
        : undefined,
    ].filter((clause) => clause !== undefined);
    if (releaseWhere.length > 0) {
      for (const row of await db
        .select({ id: agentReleases.id, agentId: agentReleases.agentId })
        .from(agentReleases)
        .innerJoin(agents, eq(agents.id, agentReleases.agentId))
        .where(
          and(eq(agents.workspaceId, ownerId), or(...releaseWhere), unusable),
        )) {
        releaseIds.add(row.id);
        agentIds.add(row.agentId);
      }
    }
    return { agentIds, releaseIds };
  };
}
