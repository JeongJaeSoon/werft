import type {
  PendingControlRequest,
  PendingControlResponse,
} from "@werft-ai/contracts";
import type {
  DeliveredControl,
  PendingControlInput,
  PendingControlResult,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";

/**
 * A turn polls every second whether or not anything waits, and the fenced
 * read locks the session row each time, the row every writer of the session
 * and the attempt's heartbeat queue behind. A poll that reports nothing asks
 * first, without a lock, whether that read would hand anything over. An
 * answer that lands after the question is the next poll's, as one that
 * lands between polls always was.
 */
export async function pollPendingControl(
  store: WorkerPendingStore,
  fence: WorkerFence,
  request: PendingControlRequest,
): Promise<PendingControlResult> {
  const input = pendingControlInputOf(fence, request);
  const reports =
    input.settled.length > 0 ||
    input.delivered !== undefined ||
    request.attached !== undefined;
  if (!reports && !(await store.pendingControlDue(input))) {
    return { outcome: "ok", answers: [], control: null };
  }
  return store.pendingControlAtomic(input);
}

/** A pending-control poll as the store takes it. */
export function pendingControlInputOf(
  fence: WorkerFence,
  request: PendingControlRequest,
): PendingControlInput {
  return {
    fence,
    answersAfter: request.answers_after,
    settled: request.settled ?? [],
    ...(request.delivered === undefined
      ? {}
      : { delivered: request.delivered }),
    // Only a worker that announced it is ever sent a boundary stop: an
    // older image's strict schema refuses the kind and the whole poll.
    ...(request.capabilities?.boundary_stop === true
      ? {
          boundaryStop:
            request.boundary_stop_declined === undefined
              ? {}
              : { declined: request.boundary_stop_declined },
        }
      : {}),
  };
}

/** A control the store handed out, as the worker reads it. */
export function controlIntentOf(
  control: DeliveredControl | null,
): PendingControlResponse["control"] {
  if (control === null) return null;
  return {
    control_id: control.controlId,
    kind: control.kind,
    target_turn_id: control.turnId,
    issued_at: control.issuedAt.toISOString(),
    ...(control.kind === "boundary_stop" ? { reason: control.reason } : {}),
  };
}
