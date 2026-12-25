import { z } from "zod";
import { repositoryPinCommitSchema } from "../shared/ids.ts";
import { workerScopeSchema } from "./worker-scope.ts";

// Asked after each `attach_repository` call, before the model reads its
// answer: the values reach the shell without passing through the model.
export const attachedEnvironmentRequestSchema = workerScopeSchema.strict();
// Every repository attached under this attempt, one that sets nothing too:
// its commands must not see another repository's values.
export const attachedEnvironmentResponseSchema = z
  .object({
    repositories: z.array(
      z
        .object({
          repository_id: z.string().min(1),
          commit: repositoryPinCommitSchema,
          env: z.record(z.string(), z.string()),
        })
        .strict(),
    ),
  })
  .strict();
export const attachedEnvironmentRoute = {
  request: attachedEnvironmentRequestSchema,
  response: attachedEnvironmentResponseSchema,
};

export type AttachedEnvironmentRequest = z.infer<
  typeof attachedEnvironmentRequestSchema
>;
export type AttachedEnvironmentResponse = z.infer<
  typeof attachedEnvironmentResponseSchema
>;
