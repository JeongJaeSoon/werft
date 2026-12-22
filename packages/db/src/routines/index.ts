import { routineScheduleText } from "@werft-ai/platform";
import { and, eq, inArray, ne } from "drizzle-orm";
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
    })
    .from(routines)
    .where(
      and(
        eq(routines.workspaceId, workspaceId),
        inArray(routines.id, ids),
        ne(routines.state, "deleted"),
      ),
    );
  return rows.map(({ schedule, timeZone, ...routine }) => ({
    ...routine,
    scheduleText: `${routineScheduleText(schedule)} (${timeZone})`,
  }));
}
