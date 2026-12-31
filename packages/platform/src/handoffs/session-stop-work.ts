import { agentError } from "@werft-ai/contracts/agent-error";
import type { Caller } from "../access-control/index.ts";
import {
  errorResult,
  stopWorkTool,
  type WerftMcpCall,
  type WerftMcpPart,
} from "../extensions/index.ts";
import { outsidersRead } from "../sessions/index.ts";
import type { SessionPlaceReaders } from "../sessions/ports/session-place-readers.ts";
import type { WorkReadStore } from "../sessions/ports/work-store.ts";
import { mayHandWorkOn } from "./handoff-part.ts";
import type { HandoffCallStore } from "./ports/handoff-calls.ts";
import type { WorkStops } from "./stop-work.ts";

/**
 * `stop_work` in a session: what its agent handed on from there, for the one
 * person whose own message the turn runs.
 */
export const sessionStopWorkPart = (deps: {
  stops: Pick<WorkStops, "stopHandoff">;
  handoffs: Pick<HandoffCallStore, "isHanded" | "isThreadAttached">;
  reads: Pick<WorkReadStore, "callingTurn">;
  readers: SessionPlaceReaders;
  /** The person as the console judges them. */
  callerOf(workspaceId: string, userId: string, requestId: string): Caller;
}): WerftMcpPart => ({
  tools: [
    {
      ...stopWorkTool<WerftMcpCall>("session", async (id, call) => {
        const { sessionId, requestId } = call;
        await deps.readers.settle({ sessionId });
        const turn = await deps.reads.callingTurn(call);
        if (turn === null) return errorResult(agentError("TURN_OVER"));
        const [asker, ...others] = new Set(turn.askers);
        if (asker === undefined || !turn.spoken) {
          return errorResult(agentError("NO_PERSON_ASKED"));
        }
        // Someone it cannot name may have asked too.
        if (others.length > 0 || outsidersRead(turn.audiences)) {
          return errorResult(agentError("STOP_FOR_ONE_PERSON"));
        }
        const stopped = await deps.stops.stopHandoff(
          deps.callerOf(turn.workspaceId, asker, requestId),
          { sessionId },
          id,
          `stop-work:${sessionId}:${turn.sequence}:${id}`,
        );
        return (
          stopped ??
          errorResult(agentError("NOT_FOUND", { fill: { what: "work" } }))
        );
      }),
      availableTo: ({ sessionId }) => mayHandWorkOn(deps.handoffs, sessionId),
    },
  ],
});
