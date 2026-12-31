import {
  type SessionDetail,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import type { SessionState } from "@werft-ai/contracts/session-state";

/**
 * How the work of a thread stands: `resting` goes on later, `finished` ended
 * by itself, and `stopped` by a person or a failure.
 */
export type WorkGoing =
  | "working"
  | "waiting"
  | "resting"
  | "finished"
  | "stopped";

/** Where the work goes on once someone lets it, so it has not ended. */
const HELD: ReadonlySet<string> = new Set([
  "pausing",
  "paused",
  "resuming",
  "recovery_required",
]);

const UNFINISHED: ReadonlySet<string> = new Set(UNFINISHED_TURN_STATUSES);

/**
 * How the work stands in a session at `state`, told apart as its progress
 * message in Slack tells it. `last` is how its newest turn stands, undefined
 * for none read yet, and `waits` whether the work itself waits: for a pull
 * request, a reply or a time.
 */
export function workGoing(
  state: SessionState,
  session: Pick<SessionDetail, "admission_state" | "closed_unfinished">,
  last: TurnStatus | undefined,
  waits: boolean,
): WorkGoing {
  const held = HELD.has(session.admission_state);
  switch (state) {
    case "needs_approval":
    case "needs_input":
      return "waiting";
    case "queued":
    case "running":
    case "background":
      return "working";
    case "resuming":
      return "resting";
    case "stopping":
    case "stopped":
      return held ? "resting" : "stopped";
    case "needs_look":
    case "cut_off":
      return held || waits ? "resting" : "stopped";
    case "idle":
      if (held || waits || last === undefined) return "resting";
      return last === "completed" ? "finished" : "stopped";
    case "ending":
    case "ended":
      if (last === undefined) return "resting";
      // A close waits for the turn its worker is still at.
      if (state === "ending" && UNFINISHED.has(last)) return "working";
      return last === "completed" && !session.closed_unfinished
        ? "finished"
        : "stopped";
  }
}
