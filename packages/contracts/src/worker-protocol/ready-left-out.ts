import { z } from "zod";
import {
  MAX_LOST_BRANCHES,
  MAX_UNRESTORED_PATHS,
  UNRESTORED_PATH_PATTERN,
} from "../api/neutral-event.ts";

// What the restored checkpoint left out, for the session's thread, in the
// ready report. A gateway older than a field refuses it with BAD_REQUEST, and
// the worker then reports ready without it.

// `unrestored_paths`: what was not stored, by .gitignore or as an untracked link.
export const unrestoredPathsSchema = z
  .object({
    paths: z
      .array(z.string().regex(UNRESTORED_PATH_PATTERN))
      .max(MAX_UNRESTORED_PATHS),
    count: z.number().int().positive(),
  })
  .strict();

// `replaced_base`: the checkpoint's base commit was gone from the repository,
// and the changes of `revision` were merged onto the branch as it is now. The
// counts are what that merge could not settle or carry.
export const replacedBaseSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    conflicts: z.number().int().nonnegative(),
    kept: z.number().int().nonnegative(),
    staged: z.number().int().nonnegative(),
    commits: z.number().int().nonnegative(),
    branches: z.number().int().nonnegative(),
    stashes: z.number().int().nonnegative(),
    // Branches of others' the session had merged, gone from the remote.
    lost: z
      .object({
        branches: z
          .array(z.string().regex(UNRESTORED_PATH_PATTERN))
          .max(MAX_LOST_BRANCHES),
        count: z.number().int().positive(),
      })
      .strict()
      .optional(),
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
