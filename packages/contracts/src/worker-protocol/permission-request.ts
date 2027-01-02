import { z } from "zod";
import { mcpConfirmRequestSchema } from "../api/mcp-confirm.ts";
import {
  classifierLimitSchema,
  permissionClassifierSchema,
  workingFolderSchema,
} from "../api/pending.ts";
import { requiredUnknownSchema, sha256HexSchema } from "../shared/index.ts";
import { rememberRuleSchema } from "../shared/remember-rule.ts";

/** A permission a worker registers, as `registerPendingRequestSchema` takes it. */
export const permissionRequestSchema = z
  .object({
    kind: z.literal("permission"),
    tool: z.string().min(1),
    input: requiredUnknownSchema,
    // The rules the engine proposed to keep allowing for the session,
    // already filtered and redacted by the run. Stored with the row for
    // the card and for checking an answer's `remember`; never part of
    // what the API lists. An older worker leaves it out, and that
    // request offers nothing.
    remember_offer: z.array(rememberRuleSchema).min(1).optional(),
    // The run hands an allow's `reason` to the model. Without it the
    // server refuses an allow with a reason rather than drop the text.
    accepts_note: z.literal(true).optional(),
    // Auto mode refused the call: `blocked` by its verdict, or
    // `unavailable` when it gave none. The person may let the same call
    // through once; never for the session.
    classifier: permissionClassifierSchema.optional(),
    // What the engine's notice in `classifier.reason` says, read by the run.
    // An older worker leaves it out, and the card shows the reason whole; an
    // older server refuses it, and the worker asks again without it.
    classifier_limit: classifierLimitSchema.strict().optional(),
    // Where the call was made. An older worker leaves it out, and the card
    // then names no folder; an older server refuses it, and the worker asks
    // again without it.
    folder: workingFolderSchema.optional(),
    // The subagent that made the call, by the id its engine wakes it with:
    // whoever goes on from a parked turn is told to wake it. An older worker
    // leaves it out; an older server refuses it, and the worker asks again
    // without it.
    subagent: z
      .string()
      .regex(/^[\w-]{1,64}$/)
      .optional(),
    // An MCP server asks a person about the call, which has already been let
    // out to it: the answer is one of its options. Never remembered, parked
    // or offered as a rule.
    confirm: mcpConfirmRequestSchema.optional(),
    // The run's permission policy (`policy_digest` on a grant).
    policy_digest: sha256HexSchema.optional(),
  })
  .strict();
