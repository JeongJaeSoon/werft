import { z } from "zod";
import { workingFolderSchema } from "../api/pending.ts";
import {
  requestIdSchema,
  sha256HexSchema,
  turnIdSchema,
} from "../shared/index.ts";
import { rememberRuleSchema } from "../shared/remember-rule.ts";

export const permissionGrantSchema = z
  .object({
    request_id: requestIdSchema,
    turn_id: turnIdSchema,
    tool: z.string().min(1),
    input_hash: sha256HexSchema,
    // The rules the person agreed to keep allowing for the session. Present
    // only for a worker that announced `approval_remember`; the resumed
    // engine asks again, and installs a rule only if it offers exactly these.
    remember_offer: z.array(rememberRuleSchema).min(1).optional(),
    // The policy the request was registered under, for a worker that announced
    // `grant_policy`: it spends only a grant that names its own run's policy.
    policy_digest: sha256HexSchema.optional(),
    // The allow is for a call auto mode refused (`classifier_park`).
    refused_call: z.literal(true).optional(),
    // Where the person was shown the call made, for a worker that announced
    // `grant_folder`: the allow is for the call made there. Absent for a call
    // no folder changes, for an allow kept for the session, and when the
    // worker that asked did not say.
    folder: workingFolderSchema.optional(),
  })
  .strict();

/**
 * A call auto mode refused that a person then denied, that nobody answered in
 * time, or whose allow was withdrawn because its giver may no longer approve:
 * made again, it is refused and nobody is asked.
 */
export const refusedCallSchema = z.object({
  input_hash: sha256HexSchema,
  // Which of them, for what the model is told. Absent from a control host
  // that predates it, and dropped by a worker that does. A value added later
  // reads as absent: the refusal itself stands whatever it is.
  outcome: z
    .enum(["denied", "expired", "withdrawn"])
    .optional()
    .catch(undefined),
});

export type PermissionGrant = z.infer<typeof permissionGrantSchema>;
export type RefusedCall = z.infer<typeof refusedCallSchema>;
