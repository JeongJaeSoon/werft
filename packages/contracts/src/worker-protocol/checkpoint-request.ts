import { z } from "zod";
import { saveCauseSchema } from "../domain/save-block.ts";
import { revisionSchema, sha256HexSchema } from "../shared/index.ts";
import { checkpointBlockReasonSchema } from "./checkpoint-block-reason.ts";
import { workerScopeSchema } from "./worker-scope.ts";

// Asks the server where the next checkpoint goes. The runtime's own verdict
// travels with it: the server decides which refusals outlive the turn and
// records those as the session's pending reason. The answer is authoritative —
// the revision and manifest key come from the committed pointer, never from
// the worker's memory of its restore point.
const checkpointRefusalShape = {
  reason: checkpointBlockReasonSchema,
  detail: z.string().min(1),
};
export const checkpointRequestSchema = workerScopeSchema
  .extend({
    preparation: z.discriminatedUnion("status", [
      z.object({ status: z.literal("ready") }).strict(),
      z
        .object({
          status: z.literal("rejected"),
          ...checkpointRefusalShape,
          // Only to a server that said `takes_cause`: an older one refuses it.
          cause: saveCauseSchema.optional(),
        })
        .strict(),
    ]),
  })
  .strict();
export const checkpointRequestResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    revision: revisionSchema,
    manifest_ref: z.string().min(1),
    // Read at each request; an older API leaves it out for the claim's.
    checkpoint_workspace_limit_bytes: z.number().int().positive().optional(),
    // Write a manifest that leaves the remote's history out (version 3); a
    // whole one where an older API does not say so. Older workers listen for
    // `remote_base` or `light_checkpoint` and cannot save every workspace that
    // way: never send those names, so that they go on writing whole ones.
    leave_out_remote: z.literal(true).optional(),
    // A refusal may name its `cause`.
    takes_cause: z.literal(true).optional(),
    // The sha256 of outputs the last checkpoint names whose time is over:
    // upload one again if its file is still in out/, and never name the old
    // object. An older worker names it, and the file stays expired.
    ended_outputs: z.array(sha256HexSchema).optional(),
  }),
  z.object({ status: z.literal("blocked"), ...checkpointRefusalShape }),
]);

export type CheckpointRequest = z.infer<typeof checkpointRequestSchema>;
export type CheckpointRequestResponse = z.infer<
  typeof checkpointRequestResponseSchema
>;
