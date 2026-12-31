import type { RoutineScheduleInput } from "@werft-ai/contracts";
import { routineScheduleText } from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import { isUuid } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { routines } from "./schema.ts";
import { routineNameShownTo } from "./shown-names.ts";

export {
  endRoutinesOfAgent,
  lockRoutinesOfAgent,
} from "./deleted-agent-routines.ts";
export {
  recordChannelFindings,
  turnsOfRunsReads,
} from "./look-around-channels.ts";
export { lookAroundKeptFrom, lookAroundRowKept } from "./look-around-kept.ts";
export { noteUnreadTarget } from "./look-around-marks.ts";
export { UNREAD_TOLD_WITHIN } from "./look-around-reads.ts";
export {
  type NamedPersonRun,
  namedPersonRuns,
  openedByPersonRoutine,
  withPersonRoutine,
} from "./person-routine-names.ts";
export {
  deleteDraftsOf,
  deleteDraftsOfTopics,
  draftCameOf,
  placeDraftsOf,
} from "./person-routine-store.ts";
export {
  leaveRoutineContinue,
  routineDigestHandled,
  takeRoutineContinue,
} from "./routine-digest-writes.ts";
export {
  createPostgresRoutineProposalStarts,
  expireRoutineProposalOf,
  openRoutineProposal,
} from "./routine-proposal-starts.ts";
export {
  createPostgresLookAroundStops,
  createPostgresRoutineStore,
} from "./routine-store.ts";
export {
  lockRoutinesOfChannel,
  pausedReasonOf,
  pauseRoutinesOfChannel,
  type StoredPause,
} from "./shared-channel-routines.ts";
export { personRoutineNameShownTo, routineNameShownTo } from "./shown-names.ts";
export { updatesRoutine } from "./updates-routine.ts";

export async function readStartingRoutines(
  db: Database,
  workspaceId: string,
  ids: string[],
) {
  const rows = await db
    .select({
      id: routines.id,
      name: routines.name,
      nameShownTo: routineNameShownTo("routines").mapWith(
        routines.nameByUserId,
      ),
      agentId: routines.agentId,
      schedule: routines.schedule,
      timeZone: routines.timeZone,
      state: routines.state,
    })
    .from(routines)
    .where(
      // A stored requester id is not always a routine's: only a uuid is.
      and(
        eq(routines.workspaceId, workspaceId),
        inArray(routines.id, ids.filter(isUuid)),
      ),
    );
  return rows.map(({ state, ...routine }) => ({
    ...routine,
    schedule: routine.schedule as RoutineScheduleInput,
    deleted: state === "deleted",
    scheduleText: `${routineScheduleText(routine.schedule)} (${routine.timeZone})`,
  }));
}
export { createPostgresAssistantRoutineCalls } from "./assistant-routine-calls.ts";
export { createPostgresPersonRoutineStore } from "./person-routine-store.ts";
