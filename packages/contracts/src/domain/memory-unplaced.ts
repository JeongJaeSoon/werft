import { z } from "zod";
import { photoUrlSchema } from "../shared/named-person.ts";
import {
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_TITLE_MAX_LENGTH,
  memoryDocumentIdSchema,
} from "./memory.ts";

/**
 * A file of an agent's memory from before it had folders that is in none:
 * read by no session until someone who manages the agent places it.
 */
export const memoryUnplacedFileSchema = z
  .object({
    document_id: memoryDocumentIdSchema,
    path: z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH),
    /** The revision shown: a file written since is not moved or deleted. */
    revision: z.number().int().min(1),
    /** The `name` and `description` of its front matter; null for none. */
    name: z.string().nullable(),
    description: z.string().nullable(),
    /** False for one that can only be read and deleted for now. */
    movable: z.boolean(),
  })
  .strict();

/** Every one the caller may see: an agent had one folder, of 200 files at most. */
export const listMemoryUnplacedFilesResponseSchema = z
  .object({ files: z.array(memoryUnplacedFileSchema) })
  .strict();

export const memoryUnplacedFileParamsSchema = z
  .object({ id: z.uuid(), document_id: memoryDocumentIdSchema })
  .strict();

export const memoryUnplacedFileResponseSchema = memoryUnplacedFileSchema
  .extend({ body: z.string() })
  .strict();

const some = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1).max(MEMORY_FOLDER_MAX_FILES);

/** Most names a destination gives; `people_count` counts them all. */
export const MEMORY_DESTINATION_NAMES = 20;

const placedInSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("everyone") }).strict(),
  z.object({ kind: z.literal("team"), team_id: z.uuid() }).strict(),
]);

const hearersSchema = z.object({
  /** How many people it is used to answer, once there. */
  people_count: z.number().int().min(0),
  /** The first of them by name. */
  people: z
    .array(
      z
        .object({ id: z.uuid(), name: z.string(), photo_url: photoUrlSchema })
        .strict(),
    )
    .max(MEMORY_DESTINATION_NAMES),
});

/** A folder a file can be moved to, with who hears what is in it. */
export const memoryDestinationSchema = z.discriminatedUnion("kind", [
  hearersSchema.extend({ kind: z.literal("everyone") }).strict(),
  hearersSchema
    .extend({
      kind: z.literal("team"),
      team_id: z.uuid(),
      team_name: z.string(),
    })
    .strict(),
]);

export const previewMemoryUnplacedFilesRequestSchema = z
  .object({ document_ids: some(memoryDocumentIdSchema) })
  .strict();

export const previewMemoryUnplacedFilesResponseSchema = z
  .object({
    /** The managing team's folder is left out while no team manages the agent. */
    destinations: z.array(memoryDestinationSchema),
    /** The sessions running now that were handed one of the files. */
    running_sessions: z.number().int().min(0),
  })
  .strict();

const shownFileSchema = z
  .object({
    document_id: memoryDocumentIdSchema,
    revision: z.number().int().min(1),
  })
  .strict();

export const moveMemoryUnplacedFilesRequestSchema = z
  .object({ to: placedInSchema, files: some(shownFileSchema) })
  .strict();

/** `details.reason_code` of the 409 for a team that manages the agent no more. */
export const MEMORY_TEAM_CHANGED = "team_changed";

/**
 * Why a file is left as it was: `changed` since it was shown, gone or never
 * the caller's to see (`not_found`), not to be moved for now (`not_movable`),
 * or the folder has a file of its path (`name_taken`) or no room (`no_room`).
 */
export const MEMORY_MOVE_REFUSAL_VALUES = [
  "changed",
  "not_found",
  "not_movable",
  "name_taken",
  "no_room",
] as const;
export type MemoryMoveRefusal = (typeof MEMORY_MOVE_REFUSAL_VALUES)[number];

/** Each file on its own: the others are moved whatever is left. */
export const moveMemoryUnplacedFilesResponseSchema = z
  .object({
    files: z.array(
      z
        .object({
          document_id: memoryDocumentIdSchema,
          /** What moving it back names; null for one that was left. */
          receipt_id: z.uuid().nullable(),
          refused: z.enum(MEMORY_MOVE_REFUSAL_VALUES).nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const moveMemoryFilesBackRequestSchema = z
  .object({ receipt_ids: some(z.uuid()) })
  .strict();

export const moveMemoryFilesBackResponseSchema = z
  .object({
    files: z.array(
      z
        .object({
          receipt_id: z.uuid(),
          refused: z.enum(["changed", "not_found"]).nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const deleteMemoryUnplacedFilesRequestSchema = z
  .object({ files: some(shownFileSchema) })
  .strict();

export const deleteMemoryUnplacedFilesResponseSchema = z
  .object({
    files: z.array(
      z
        .object({
          document_id: memoryDocumentIdSchema,
          refused: z.enum(["changed", "not_found"]).nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export type MemoryUnplacedFile = z.infer<typeof memoryUnplacedFileSchema>;
export type ListMemoryUnplacedFilesResponse = z.infer<
  typeof listMemoryUnplacedFilesResponseSchema
>;
export type MemoryUnplacedFileResponse = z.infer<
  typeof memoryUnplacedFileResponseSchema
>;
export type MemoryDestination = z.infer<typeof memoryDestinationSchema>;
export type PreviewMemoryUnplacedFilesRequest = z.infer<
  typeof previewMemoryUnplacedFilesRequestSchema
>;
export type PreviewMemoryUnplacedFilesResponse = z.infer<
  typeof previewMemoryUnplacedFilesResponseSchema
>;
export type MoveMemoryUnplacedFilesRequest = z.infer<
  typeof moveMemoryUnplacedFilesRequestSchema
>;
export type MoveMemoryUnplacedFilesResponse = z.infer<
  typeof moveMemoryUnplacedFilesResponseSchema
>;
export type MoveMemoryFilesBackRequest = z.infer<
  typeof moveMemoryFilesBackRequestSchema
>;
export type MoveMemoryFilesBackResponse = z.infer<
  typeof moveMemoryFilesBackResponseSchema
>;
export type DeleteMemoryUnplacedFilesRequest = z.infer<
  typeof deleteMemoryUnplacedFilesRequestSchema
>;
export type DeleteMemoryUnplacedFilesResponse = z.infer<
  typeof deleteMemoryUnplacedFilesResponseSchema
>;
