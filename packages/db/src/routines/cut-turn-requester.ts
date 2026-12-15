import { and, eq } from "drizzle-orm";
import type { CutTurnRequesterParticipation } from "../sessions/index.ts";
import { routines } from "./schema.ts";

/** A routine's cut-off turn runs again only while the routine is on, for its agent. */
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
          eq(routines.state, "on"),
        ),
      )
      .limit(1);
    return on !== undefined;
  },
};
