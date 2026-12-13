import { z } from "zod";

export const imageRuntimeClaimSchema = z
  .object({
    engine: z.string().min(1),
    sdk_version: z.string().min(1),
    cli_version: z.string().min(1),
    profile_digest_scheme: z.number().int().positive(),
  })
  .strict();
