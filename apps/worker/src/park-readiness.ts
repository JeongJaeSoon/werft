import type { AgentRun, ParkReadiness } from "@werft-ai/runtime-core";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { PendingRequestRegistry } from "./pending-requests.ts";

/**
 * The most a park keeps of what its turn waited on: it rides in the
 * manifest, whose own limit is far above it.
 */
export const PARKED_STATE_MAX_BYTES = 1024 * 1024;
export const NOTHING_WAITING =
  "The turn is no longer waiting on a person alone";
const REFUSED_CALL_WAITING =
  "A call auto mode refused waits on a person, which a park cannot keep";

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
    return { lasting: true, reason: input.mirrorError };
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
      ? { lasting: true, reason: readiness.detail }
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

/** `blockedNow`, then what the checkpoint port knows about the transcript. */
export async function parkBlocker(
  run: AgentRun,
  checkpoints: WorkerCheckpointPort,
  blockedNow: () => ReturnType<typeof parkBlockedNow>,
): Promise<ReturnType<typeof parkBlockedNow>> {
  const now = blockedNow();
  if (now !== undefined) return now;
  const readiness = parkReadinessOf(run);
  if (!readiness.ok) return undefined;
  // A parked finalize needs its checkpoint, which this run would not take.
  const { effective } = await run.ready();
  if (!effective.checkpoint) {
    return { lasting: true, reason: "The run takes no checkpoints" };
  }
  const reason = await checkpoints.parkBlocked?.(readiness.resume);
  // The turn may have ended while this looked.
  return reason === undefined ? blockedNow() : { lasting: true, reason };
}
