import { z } from "zod";
import {
  repositoryPinCommitSchema,
  revisionSchema,
  sha256HexSchema,
} from "../shared/ids.ts";
import { workerScopeSchema } from "./worker-scope.ts";

/** A claim's `workspace_reuse`: the volume's seal for its `restore`. */
export const workspaceReuseSchema = z.object({
  nonce: z.string().min(1),
  fingerprint: sha256HexSchema,
  instructions_commit: repositoryPinCommitSchema.optional(),
});

// The attempt asks, on its way out, to seal its workspace volume as what
// `revision` restores.
export const workspaceStampRequestSchema = workerScopeSchema
  .extend({
    revision: revisionSchema,
    manifest_sha256: sha256HexSchema,
    fingerprint: sha256HexSchema,
    instructions_commit: repositoryPinCommitSchema.optional(),
  })
  .strict();
// No nonce: not sealed, and the next attempt restores.
export const workspaceStampResponseSchema = z
  .object({ nonce: z.string().min(1).optional() })
  .strict();
export const workspaceStampRoute = {
  request: workspaceStampRequestSchema,
  response: workspaceStampResponseSchema,
};

export type WorkspaceStampRequest = z.infer<typeof workspaceStampRequestSchema>;
export type WorkspaceStampResponse = z.infer<
  typeof workspaceStampResponseSchema
>;
