import type { FinalizeResponse } from "@werft-ai/contracts";
import type { FinalizeResult } from "./ports/worker-unit-of-work.ts";
import { rejected, WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

export function finalizeAnswer(result: FinalizeResult): FinalizeResponse {
  switch (result.outcome) {
    case "turn_not_found":
      throw new WorkerGatewayError(
        404,
        "NOT_FOUND",
        "Turn is not delivered to this attempt",
      );
    case "finalize_conflict":
      throw new WorkerGatewayError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Turn already finalized under a different finalize_key or body",
      );
    case "checkpoint_rejected":
      throw new WorkerGatewayError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        `Checkpoint rejected: ${result.reason}`,
      );
    case "checkpoint_conflict":
      throw new WorkerGatewayError(
        409,
        "REVISION_CONFLICT",
        `The checkpoint pointer stands at ${result.currentRevision ?? "none"}; request the next revision and upload again`,
      );
    case "checkpoint_required":
      throw new WorkerGatewayError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        `Session cannot be checkpointed: ${result.reason}; a completed turn is recorded only with a verified checkpoint`,
      );
    case "events_incomplete":
      throw new WorkerGatewayError(
        409,
        "REVISION_CONFLICT",
        `Events are durable through source_sequence ${result.acceptedThrough}, not final_source_sequence; append the tail from ${result.acceptedThrough + 1} before finalizing`,
      );
    case "finalized":
    case "replayed":
      return {
        turn_id: result.result.turnId,
        status: result.result.status,
        checkpoint_revision: result.result.checkpointRevision,
        ...(result.result.errorCode && { error_code: result.result.errorCode }),
      };
    default:
      return rejected(result);
  }
}
