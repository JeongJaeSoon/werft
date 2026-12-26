import { and, eq } from "drizzle-orm";
import { routineRunsNow } from "../access-control/index.ts";
import type { CutTurnRequesterParticipation } from "../sessions/index.ts";
import { routines } from "./schema.ts";

/** A routine's cut-off turn runs again only while its run may act, for its agent. */
export const routineCutTurnRequester: CutTurnRequesterParticipation = {
  async routineOn(tx, routine) {
    const [on] = await tx
      .select({ id: routines.id })
      .from(routines)
      .where(
        and(
          eq(routines.id, routine.id),
          eq(routines.workspaceId, routine.workspaceId),
          eq(routines.agentId, routine.agentId),
          routineRunsNow(tx),
        ),
      )
      .limit(1);
    return on !== undefined;
  },
};
