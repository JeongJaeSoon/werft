import { z } from "zod";

// Who the session acts for: its owner partition (`AuthorizationContext.
// owner_scope`), copied from the session row. The worker hashes it into the
// checkpoint fingerprint, which is what keeps two partitions on one
// shared provider endpoint from resuming each other's checkpoints. It is an
// identifier, never a credential, and it names a partition rather than the
// caller of the moment so another member of the same partition can resume.
export const claimPrincipalSchema = z
  .object({ owner_scope: z.string().min(1) })
  .strict();

export type ClaimPrincipal = z.infer<typeof claimPrincipalSchema>;

export const sessionEnvironmentSchema = z.array(
  z.strictObject({
    name: z.string(),
    value: z.string(),
    source: z.enum(["repository_file", "api_connection"]),
  }),
);
