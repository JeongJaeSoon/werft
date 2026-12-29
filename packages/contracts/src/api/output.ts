import { z } from "zod";

import {
  revisionSchema,
  sessionIdParamsSchema,
  sessionIdSchema,
  sha256HexSchema,
} from "../shared/index.ts";

export const OUTPUT_OMITTED_VALUES = ["too_large"] as const;

/** Set on a file whose `path` is not its own. */
export const heldFileNameSchema = z
  .enum(["secret", "unchecked"])
  .optional()
  .meta({
    description:
      "Present when the file cannot be downloaded for its name. `secret`: a masking rule of the workspace that also blocks pushes found something in it, which `path` has a marker for, so two files may have one `path`. `unchecked`: the rules could not check it, and `path` says so. Absent otherwise.",
  });

/**
 * A file the session left under `out/`, as its latest committed checkpoint
 * lists it. An omitted file was over the output limits: it is listed so a
 * person learns it exists, but its bytes were never stored.
 */
export const sessionOutputSchema = z.object({
  path: z.string().min(1),
  held: heldFileNameSchema,
  bytes: z.number().int().nonnegative(),
  sha256: sha256HexSchema.nullable(),
  omitted: z.enum(OUTPUT_OMITTED_VALUES).nullable(),
  lines: z.number().int().nonnegative().nullable().optional().meta({
    description:
      "Its line count when it is text. Null for a binary or omitted file and for one its checkpoint did not count. Absent from a server older than the field.",
  }),
});

export const listSessionOutputsResponseSchema = z.object({
  session_id: sessionIdSchema,
  // Null while the session has no committed checkpoint; `items` is then empty.
  checkpoint_revision: revisionSchema.nullable(),
  items: z.array(sessionOutputSchema),
});

export const sessionOutputParamsSchema = sessionIdParamsSchema.extend({
  path: z.string().min(1).max(4096),
});

export type ListSessionOutputsResponse = z.infer<
  typeof listSessionOutputsResponseSchema
>;
