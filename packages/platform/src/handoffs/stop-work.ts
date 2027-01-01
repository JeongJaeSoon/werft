import type { HandoffState } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import { wouldAllow } from "../access-control/index.ts";
import {
  errorResult,
  jsonResult,
  type WerftMcpToolResult,
} from "../extensions/index.ts";
import type { SessionStop } from "../sessions/index.ts";
import type { HandingFrom } from "./ports/handoff-calls.ts";
import type {
  HandoffSaidStops,
  StoppableHandoff,
} from "./ports/handoff-said-stops.ts";

/** Its session does nothing of itself then: a stop of it ends no handoff. */
const WAITING: readonly HandoffState[] = ["opening", "asking", "held"];

const STOPPED = {
  state: "stopped",
  note: "It is stopped. Say so in your answer. What it did outside before, such as a push or a post, is still there.",
};
const OVER = {
  state: "over",
  note: "Nothing was stopped: this work had ended already. Say that it had.",
};

const notTheirs = () => errorResult(agentError("STOP_NOT_THEIRS"));

/**
 * Stops work for a person who says so, by the console's own way and judged as
 * it judges them there.
 */
export function createWorkStops(deps: {
  sessions: Pick<SessionStop, "stop">;
  handoffs: HandoffSaidStops;
  authorization: AuthorizationPolicy;
}) {
  /** The session, on a call's own key: one made again stops nothing more. */
  async function stopSession(
    caller: Caller,
    sessionId: string,
    idempotencyKey: string,
  ): Promise<WerftMcpToolResult> {
    const stopped = await deps.sessions.stop(caller, sessionId, {
      idempotencyKey,
    });
    switch (stopped.outcome) {
      case "stopped":
        return jsonResult(
          stopped.turnAlone
            ? {
                state: "answer_stopped",
                note: "Only the answer it was working on is stopped, all this person may stop. It goes on when somebody else has it do more. Say so in your answer.",
              }
            : STOPPED,
        );
      case "nothing_running":
        return jsonResult({
          state: "nothing_running",
          note: "It was not at work just now, so there was nothing to stop.",
        });
      case "closed":
        return jsonResult(OVER);
      default:
        return notTheirs();
    }
  }

  /** Whether the person may end work that has no session at work. */
  const mayEnd = async (
    caller: Caller,
    { askedByUserId, giverAgentId }: StoppableHandoff,
  ): Promise<boolean> =>
    askedByUserId === caller.actor?.userId ||
    // Whoever manages the agent that handed it on.
    (await wouldAllow(deps.authorization, caller, "routine.manage", {
      kind: "agent",
      id: giverAgentId,
    }));

  async function stopHandoff(
    caller: Caller,
    from: HandingFrom,
    id: string,
    idempotencyKey: string,
  ): Promise<WerftMcpToolResult | null> {
    const handoff = await deps.handoffs.handedFrom(from, id);
    if (handoff === null) return null;
    const { state, receiverSessionId } = handoff;
    if (state === "ended") return jsonResult(OVER);
    if (WAITING.includes(state)) {
      if (!(await mayEnd(caller, handoff))) return notTheirs();
      const ended = await deps.handoffs.end(handoff.id, WAITING);
      // At work since: its session is stopped as any other.
      if (!ended) return stopHandoff(caller, from, id, idempotencyKey);
      if (receiverSessionId !== null) {
        await deps.sessions.stop(caller, receiverSessionId, { idempotencyKey });
      }
      return jsonResult(STOPPED);
    }
    if (receiverSessionId === null) {
      throw new Error(`handoff ${id} is ${state} in no session`);
    }
    return stopSession(caller, receiverSessionId, idempotencyKey);
  }

  return {
    stopSession,
    stopHandoff,
    /** What `stopHandoff` finds there that has not ended. */
    handedOn: deps.handoffs.goingFrom,
  };
}

export type WorkStops = ReturnType<typeof createWorkStops>;
