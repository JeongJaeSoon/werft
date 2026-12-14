import { z } from "zod";

export const imageRuntimeClaimSchema = z
  .object({
    engine: z.string().min(1),
    sdk_version: z.string().min(1),
    cli_version: z.string().min(1),
    profile_digest_scheme: z.number().int().positive(),
  })
  .strict();

// Earlier SDK and CLI builds of its engine the worker's image resumes, as
// its release recorded them: a checkpoint `restore` names that one of them
// sealed is held to that build. Sent only when there are some; a worker
// older than the field drops it and resumes its own build alone.
export const restorableRuntimesSchema = z
  .array(
    z
      .object({
        sdk_version: z.string().min(1),
        cli_version: z.string().min(1),
      })
      .strict(),
  )
  .min(1);
