import { formatSurfaceRef } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  wouldAllow,
} from "../access-control/index.ts";
import type { ThreadSessionRouter } from "../conversations/index.ts";
import type { BoundReplyStore } from "../surface/ports/bound-reply-store.ts";
import type {
  ChannelRoutineRecord,
  RoutineStore,
} from "./ports/routine-store.ts";
import {
  type RoutineRunBlock,
  type RoutineRunPlace,
  routineRunCaller,
  threadWorkStopped,
} from "./routine-pass.ts";

/**
 * Reads, for a routine made in a thread, why no run of it may work in the
 * thread now. The thread first: its link revoked, hidden by an owner or its
 * work by the cleanup, or a session the routine's run does not reach (behind a
 * door that is not its channel's, or shared with named people alone). Then the
 * work in it, when it is stopped. A thread that holds no session stops
 * nothing: the run opens one there.
 */
export function routineRunThreads(deps: {
  threads: Pick<ThreadSessionRouter, "route">;
  work: Pick<BoundReplyStore, "stoppedWork" | "hiddenWork" | "hiddenByAdmin">;
  sessions: Pick<RoutineStore, "joinedSession">;
  authorization: AuthorizationPolicy;
  newRequestId?: () => string;
}) {
  return async (
    routine: ChannelRoutineRecord,
    threadTs: string,
    place: RoutineRunPlace,
  ): Promise<RoutineRunBlock | null> => {
    const ref = formatSurfaceRef(routine.channelId, threadTs);
    const { installationId, channelId } = routine;
    if (
      (await deps.work.hiddenWork(installationId, ref)) !== null ||
      (await deps.work.hiddenByAdmin({
        installationId,
        channelId,
        threadTs,
      })) !== null
    ) {
      return "place_unreachable";
    }
    const route = await deps.threads.route(routine.installationId, ref);
    if (route === "revoked") return "place_unreachable";
    const { sessionId } = route;
    if (sessionId === null) return null;
    const session = await deps.sessions.joinedSession(sessionId);
    if (
      session === null ||
      // Asked as the run's turn will be, and recorded nowhere.
      !(await wouldAllow(
        deps.authorization,
        routineRunCaller(
          routine,
          place,
          deps.newRequestId?.() ?? crypto.randomUUID(),
        ),
        "session.submit",
        { kind: "session", id: sessionId },
      ))
    ) {
      return "place_unreachable";
    }
    // Its work is over for good: the run opens another there.
    if (session.sourceDeleted) return null;
    // A run a person stopped is over; the routine's next one still comes.
    const stopped =
      (await deps.work.stoppedWork(sessionId))?.byPerson === false;
    return threadWorkStopped({ stopped, session })
      ? "thread_work_stopped"
      : null;
  };
}
