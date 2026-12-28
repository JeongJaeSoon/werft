import type { ParkDeclinedRequest } from "@werft-ai/contracts";
import type { AgentRun, ParkReadiness } from "@werft-ai/runtime-core";
import type { PendingRequestRegistry } from "./pending-requests.ts";

/**
 * The most a park keeps of what its turn waited on: it rides in the
 * manifest, whose own limit is far above it.
 */
export const PARKED_STATE_MAX_BYTES = 1024 * 1024;
// A park blocked by something that passes (a tool still running) is asked
// again a minute later, this many times; then the turn waits live.
const PARK_NOT_NOW_MAX = 5;
export const NOTHING_WAITING =
  "The turn is no longer waiting on a person alone";
const REFUSED_CALL_WAITING =
  "A call auto mode refused waits on a person, which a park cannot keep";

/**
 * Why no checkpoint can be left, for a log line: a run's own `detail` repeats
 * the engine's words about its transcript mirror.
 */
export const CHECKPOINT_UNAVAILABLE = "The run cannot leave a checkpoint now";

/**
 * Whether the run can be cut where it stands and leave a checkpoint. A run
 * without `parkable` cannot; one whose transcript mirror failed can leave
 * none.
 */
export function parkReadinessOf(
  run: AgentRun,
  mirrorError?: string,
): ParkReadiness {
  if (mirrorError !== undefined) {
    return { ok: false, reason: "checkpoint_unavailable", detail: mirrorError };
  }
  return run.parkable?.() ?? { ok: false, reason: "not_supported" };
}

/** What the gateway is told of a park that cannot be, `blocked` being why. */
export function parkDeclineReason(
  blocked: { lasting: boolean; reason: string },
  turn: { parkNotNow?: number },
  takesTimedPark: boolean,
): ParkDeclinedRequest["reason"] {
  if (blocked.reason === NOTHING_WAITING) return "answer_applied";
  const asked = turn.parkNotNow ?? 0;
  if (!blocked.lasting && takesTimedPark && asked < PARK_NOT_NOW_MAX) {
    turn.parkNotNow = asked + 1;
    return "not_now";
  }
  return "checkpoint_unavailable";
}

/**
 * Why the turn cannot be parked at this instant, judged in one step with
 * nothing awaited, so the cut that follows it finds the same. `lasting`
 * says waiting will not change it.
 */
export function parkBlockedNow(input: {
  run: AgentRun;
  turn: {
    closed: boolean;
    interrupting: boolean;
    askingForStop?: boolean;
    timedOut: boolean;
    sent: boolean;
  };
  pending: PendingRequestRegistry | undefined;
  mirrorError: string | undefined;
}): { lasting: boolean; reason: string } | undefined {
  const { pending, turn } = input;
  if (input.mirrorError !== undefined) {
    return { lasting: true, reason: CHECKPOINT_UNAVAILABLE };
  }
  if (
    turn.closed ||
    turn.interrupting ||
    turn.askingForStop === true ||
    turn.timedOut ||
    !turn.sent ||
    pending === undefined ||
    pending.outstanding === 0
  ) {
    return { lasting: true, reason: NOTHING_WAITING };
  }
  if (pending.holdsRefusedCall) {
    return { lasting: true, reason: REFUSED_CALL_WAITING };
  }
  const readiness = parkReadinessOf(input.run);
  if (!readiness.ok) {
    return readiness.reason === "checkpoint_unavailable"
      ? { lasting: true, reason: CHECKPOINT_UNAVAILABLE }
      : {
          lasting: readiness.reason === "not_supported",
          reason: `The runtime cannot park now (${readiness.reason})`,
        };
  }
  if (!pending.parkReady) {
    return {
      lasting: false,
      reason: "A request or its outcome has not reached the gateway yet",
    };
  }
  const bytes = Buffer.byteLength(JSON.stringify(pending.peekParked()));
  if (bytes > PARKED_STATE_MAX_BYTES) {
    return {
      lasting: true,
      reason: `What the turn waits on is ${bytes} bytes, over the ${PARKED_STATE_MAX_BYTES} a park keeps`,
    };
  }
  return undefined;
}
