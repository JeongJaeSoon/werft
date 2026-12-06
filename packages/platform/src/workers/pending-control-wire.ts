import type {
  PendingControlRequest,
  PendingControlResponse,
} from "@werft-ai/contracts";
import type { WorkerFence } from "../ports/worker-unit-of-work.ts";
import type {
  DeliveredControl,
  PendingControlInput,
} from "../sessions/ports/pending-requests.ts";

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
