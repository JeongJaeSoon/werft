import { z } from "zod";
import {
  MAX_UNRESTORED_PATHS,
  UNRESTORED_PATH_PATTERN,
} from "../api/neutral-event.ts";

// What the restored checkpoint left out, for the session's thread, in the
// ready report. A gateway older than a field refuses it with BAD_REQUEST, and
// the worker then reports ready without it.

// `unrestored_paths`: what .gitignore kept from being stored.
export const unrestoredPathsSchema = z
  .object({
    paths: z
      .array(z.string().regex(UNRESTORED_PATH_PATTERN))
      .max(MAX_UNRESTORED_PATHS),
    count: z.number().int().positive(),
  })
  .strict();

// `stash_left_out`: how many stash entries the checkpoint did not carry, by
// reason; never sent when there were none.
export const stashLeftOutSchema = z
  .object({
    ignored: z.number().int().nonnegative(),
    over_limit: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict();
