import { z } from "zod";

import {
  attemptIdSchema,
  opaqueCursorSchema,
  revisionSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import { FILES_WITHHELD_VALUES } from "./output.ts";

/** Most changed files one checkpoint keeps by name; totals count them all. */
export const CHECKPOINT_CHANGE_FILES_MAX = 200;
/** Longest path a changed file keeps; a longer one is cut to this. */
export const CHECKPOINT_CHANGE_PATH_MAX = 512;
export const CHECKPOINTS_PAGE_DEFAULT = 20;
export const CHECKPOINTS_PAGE_MAX = 50;

/**
 * One file a checkpoint changed against the revision it was built on.
 * `additions` and `deletions` are null for a binary file and for an
 * untracked one, whose lines nobody counted.
 */
export const checkpointFileChangeSchema = z.object({
  path: z.string().min(1).max(CHECKPOINT_CHANGE_PATH_MAX),
  previous_path: z.string().min(1).max(CHECKPOINT_CHANGE_PATH_MAX).nullable(),
  additions: z.number().int().nonnegative().nullable(),
  deletions: z.number().int().nonnegative().nullable(),
  binary: z.boolean(),
  untracked: z.boolean(),
});

export const checkpointChangesSchema = z.object({
  files_changed: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  files: z.array(checkpointFileChangeSchema).max(CHECKPOINT_CHANGE_FILES_MAX),
  // Changed files past `files`, counted in `files_changed`.
  more_files: z.number().int().nonnegative(),
  withheld: z
    .object({
      reason: z.enum(FILES_WITHHELD_VALUES),
      files: z.number().int().positive(),
    })
    .nullable()
    .optional()
    .meta({
      description:
        "How many of `more_files` are left out because the request they came of was deleted in Slack, and which one, as `withheld` of `GET /v1/sessions/{id}/outputs` tells them apart. Null when none is. Absent from a server older than the field.",
    }),
});

export const sessionCheckpointSchema = z.object({
  revision: revisionSchema,
  // Null for the first checkpoint of a history: the session's first, or the
  // first after start_fresh.
  parent_revision: revisionSchema.nullable(),
  turn_id: turnIdSchema.nullable(),
  attempt_id: attemptIdSchema.nullable(),
  committed_at: timestampSchema,
  model: z.string().nullable(),
  current: z.boolean(),
  retired: z.boolean(),
  collected: z.boolean(),
  changes: checkpointChangesSchema.nullable(),
});

export const listSessionCheckpointsQuerySchema = z.object({
  cursor: opaqueCursorSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CHECKPOINTS_PAGE_MAX)
    .default(CHECKPOINTS_PAGE_DEFAULT),
});

export const listSessionCheckpointsResponseSchema = z.object({
  session_id: sessionIdSchema,
  current_revision: revisionSchema.nullable(),
  items: z.array(sessionCheckpointSchema),
  next_cursor: opaqueCursorSchema.nullable(),
});

export type SessionCheckpoint = z.infer<typeof sessionCheckpointSchema>;
export type ListSessionCheckpointsQuery = z.infer<
  typeof listSessionCheckpointsQuerySchema
>;
export type ListSessionCheckpointsResponse = z.infer<
  typeof listSessionCheckpointsResponseSchema
>;
