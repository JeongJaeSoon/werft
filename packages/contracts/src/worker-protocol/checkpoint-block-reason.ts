import { z } from "zod";

// Why a run refuses to be checkpointed right now, or why the publisher
// failed to (runtime-core CheckpointBlockReason, mirrored here so the wire
// schema is closed).
export const checkpointBlockReasonSchema = z.enum([
  "background_writer",
  "checkpoint_lease_held",
  "mirror_error",
  "no_engine_session",
  "publish_failed",
  "tool_in_flight",
  "transcript_part_too_large",
  "transcript_too_large",
  "turn_in_flight",
  "workspace_too_large",
]);
export type CheckpointBlockReason = z.infer<typeof checkpointBlockReasonSchema>;
