import { routineScheduleText } from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { routines } from "./schema.ts";

export { createPostgresRoutineProposalStarts } from "./routine-proposal-starts.ts";
export {
  createPostgresLookAroundStops,
  createPostgresRoutineStore,
} from "./routine-store.ts";

export async function readStartingRoutines(
  db: Database,
  workspaceId: string,
  ids: string[],
) {
  const rows = await db
    .select({
      id: routines.id,
      name: routines.name,
      agentId: routines.agentId,
      schedule: routines.schedule,
      timeZone: routines.timeZone,
      state: routines.state,
    })
    .from(routines)
    .where(
      and(eq(routines.workspaceId, workspaceId), inArray(routines.id, ids)),
    );
  return rows.map(({ schedule, timeZone, state, ...routine }) => ({
    ...routine,
    deleted: state === "deleted",
    scheduleText: `${routineScheduleText(schedule)} (${timeZone})`,
  }));
}
