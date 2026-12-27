import { z } from "zod";
import { photoUrlSchema } from "../shared/named-person.ts";
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_FOLDER_KIND_VALUES,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_TITLE_MAX_LENGTH,
  memoryDocumentIdSchema,
} from "./memory.ts";

/** Most names a folder or a destination gives; its count counts them all. */
export const MEMORY_DESTINATION_NAMES = 20;

const personSchema = z
  .object({ id: z.uuid(), name: z.string(), photo_url: photoUrlSchema })
  .strict();
const peopleSchema = z.array(personSchema).max(MEMORY_DESTINATION_NAMES);

/** A Slack channel by its ids; `name` is null where Werft was not told it. */
export const memoryChannelSchema = z
  .object({
    slack_team_id: z.string().min(1),
    channel_id: z.string().min(1),
    name: z.string().nullable(),
  })
  .strict();

/** A file of an agent's memory, as a list shows it. */
export const memoryFileSchema = z
  .object({
    document_id: memoryDocumentIdSchema,
    path: z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH),
    /** The revision shown: what is asked of a file written since is refused. */
    revision: z.number().int().min(1),
    /** The `name` and `description` of its front matter; null for none. */
    name: z.string().nullable(),
    description: z.string().nullable(),
    first_written_at: z.iso.datetime(),
    written_at: z.iso.datetime(),
  })
  .strict();

const namedTeamSchema = z
  .object({ id: z.uuid(), name: z.string() })
  .strict()
  .nullable();

/** A folder the caller may read and change, with every file in it. */
export const memoryFolderSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(MEMORY_FOLDER_KIND_VALUES),
    /** The team of a `team` folder; null for the others. */
    team: namedTeamSchema,
    /** The channel of a `channel` or `shared_channel` folder. */
    channel: memoryChannelSchema.nullable(),
    /**
     * Of a channel's folder: whether it is the one of its two that is used
     * now. Null for the others, and while who is in the channel is not known.
     */
    in_use: z.boolean().nullable(),
    /** Who is answered with it; null while who is in its channel is not known. */
    people_count: z.number().int().min(0).nullable(),
    people: peopleSchema,
    files: z.array(memoryFileSchema),
  })
  .strict();

/**
 * Somewhere the agent answers, with the folders it reads there and the one
 * what it learns there goes to; null where it writes none. `unknown` is a
 * channel whose people are not known now: it reads nothing there.
 */
export const memoryPlaceSchema = z
  .object({
    kind: z.enum([
      "workspace",
      "managing_team",
      "person",
      "channel",
      "shared_channel",
      "unknown",
    ]),
    /** Null but for a private channel. */
    channel: memoryChannelSchema.nullable(),
    reads: z.array(z.enum(MEMORY_FOLDER_KIND_VALUES)),
    writes: z.enum(MEMORY_FOLDER_KIND_VALUES).nullable(),
  })
  .strict();

export const listMemoryFilesQuerySchema = z
  .object({
    /** Only files with this in their path or text, whatever its case. */
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const listMemoryFilesResponseSchema = z
  .object({
    folders: z.array(memoryFolderSchema),
    /** Empty for someone who does not manage the agent. */
    places: z.array(memoryPlaceSchema),
  })
  .strict();

export const MEMORY_CHANGE_VALUES = [
  "written",
  "edited",
  "lines_deleted",
  "reverted",
  "moved",
  "moved_back",
] as const;

/** One change of a file, by a session or by a person. */
export const memoryChangeSchema = z
  .object({
    change: z.enum(MEMORY_CHANGE_VALUES),
    at: z.iso.datetime(),
    /** The revision the change made; null for a move. */
    revision: z.number().int().min(1).nullable(),
    /** The person who made it; null for a session's or Werft's own. */
    by: personSchema.nullable(),
    /** The session that wrote it; null when the caller may not open it. */
    session: z
      .object({ id: z.uuid(), title: z.string().nullable() })
      .strict()
      .nullable(),
    /** On `lines_deleted`: how many separate places were deleted. */
    parts: z.number().int().min(1).nullable(),
    /**
     * Where a move put it; null for any other change, for one back to no
     * folder, and for a folder the caller is not among the readers of.
     */
    folder: z
      .object({
        kind: z.enum(MEMORY_FOLDER_KIND_VALUES),
        team: namedTeamSchema,
        channel: memoryChannelSchema.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const memoryFileParamsSchema = z
  .object({ id: z.uuid(), document_id: memoryDocumentIdSchema })
  .strict();

export const memoryFileResponseSchema = memoryFileSchema
  .extend({
    folder_id: z.uuid(),
    body: z.string(),
    /** Newest first. */
    changes: z.array(memoryChangeSchema),
  })
  .strict();

export const editMemoryFileRequestSchema = z
  .object({
    /** The revision the text was made from. */
    revision: z.number().int().min(1),
    body: z.string().min(1).max(MEMORY_BODY_MAX_BYTES),
  })
  .strict();

export const editMemoryFileResponseSchema = z
  .object({
    document_id: memoryDocumentIdSchema,
    revision: z.number().int().min(1),
  })
  .strict();

export const deleteMemoryFileLinesRequestSchema = z
  .object({
    revision: z.number().int().min(1),
    /** The lines of that revision's text to delete, counted from 1. */
    lines: z.array(z.number().int().min(1)).min(1).max(MEMORY_BODY_MAX_BYTES),
  })
  .strict();

export const deleteMemoryFileLinesResponseSchema = z
  .object({
    document_id: memoryDocumentIdSchema,
    /** The file's revision without them; null when nothing was left of it. */
    revision: z.number().int().min(1).nullable(),
  })
  .strict();

/** `details.reason_code` of the 409 for a file written since it was shown. */
export const MEMORY_FILE_CHANGED = "file_changed";
/** `details.reason_code` of the 400 for a text that is not saved. */
export const MEMORY_EDIT_REFUSAL_VALUES = [
  "secret",
  "size",
  "folder_size",
  "check_failed",
  "no_such_line",
] as const;
export type MemoryEditRefusal = (typeof MEMORY_EDIT_REFUSAL_VALUES)[number];

const some = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1).max(MEMORY_FOLDER_MAX_FILES);

/**
 * The folders a file can be moved to: everyone's, the managing team's, the
 * one of the private channel it was learned in, and the caller's own.
 */
const placedInSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("everyone") }).strict(),
  z.object({ kind: z.literal("team"), team_id: z.uuid() }).strict(),
  z
    .object({
      kind: z.enum(["channel", "shared_channel"]),
      slack_team_id: z.string().min(1),
      channel_id: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("person") }).strict(),
]);

const hearersSchema = z.object({
  /** How many people it is used to answer, once there. */
  people_count: z.number().int().min(0),
  /** The first of them by name. */
  people: peopleSchema,
  /** Those of them whom one of the files is not used to answer now. */
  gained_count: z.number().int().min(0),
  gained: peopleSchema,
  /** Those whom one of the files is used to answer now and then no more. */
  lost_count: z.number().int().min(0),
  lost: peopleSchema,
  /**
   * What each private channel the files were learned in is told once they are
   * moved here, as of now: who is in it is checked again as it is sent.
   */
  notices: z.array(
    z
      .object({
        channel: memoryChannelSchema,
        text: z.string(),
        /** True when `text` leaves out who moved what and where to. */
        plain: z.boolean(),
      })
      .strict(),
  ),
});

/** A folder the files can be moved to, with who hears what is in it. */
export const memoryDestinationSchema = z.discriminatedUnion("kind", [
  hearersSchema.extend({ kind: z.literal("everyone") }).strict(),
  hearersSchema
    .extend({
      kind: z.literal("team"),
      team_id: z.uuid(),
      team_name: z.string(),
    })
    .strict(),
  hearersSchema
    .extend({
      kind: z.enum(["channel", "shared_channel"]),
      channel: memoryChannelSchema,
    })
    .strict(),
  hearersSchema.extend({ kind: z.literal("person") }).strict(),
]);

export const previewMemoryFilesRequestSchema = z
  .object({ document_ids: some(memoryDocumentIdSchema) })
  .strict();

export const previewMemoryFilesResponseSchema = z
  .object({
    /**
     * The managing team's is left out while no team manages the agent, a
     * channel's unless every file was learned in it, and a person's own unless
     * every file is from their one-to-one conversations.
     */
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

export const moveMemoryFilesRequestSchema = z
  .object({ to: placedInSchema, files: some(shownFileSchema) })
  .strict();

/** `details.reason_code` of the 409 for a team that manages the agent no more. */
export const MEMORY_TEAM_CHANGED = "team_changed";

/**
 * Why a file is left as it was: `changed` since it was shown, gone or never
 * the caller's to see (`not_found`), not to be moved there (`not_movable`), or
 * the folder has a file of its path (`name_taken`) or no room (`no_room`).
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
export const moveMemoryFilesResponseSchema = z
  .object({
    files: z.array(
      z
        .object({
          document_id: memoryDocumentIdSchema,
          /**
           * What moving it back names; null for one that was left, and for one
           * that was in the folder already.
           */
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
          refused: z
            .enum(["changed", "not_found", "name_taken", "no_room"])
            .nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const deleteMemoryFilesRequestSchema = z
  .object({ files: some(shownFileSchema) })
  .strict();

export const deleteMemoryFilesResponseSchema = z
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

export type MemoryChannel = z.infer<typeof memoryChannelSchema>;
export type MemoryFileSummary = z.infer<typeof memoryFileSchema>;
export type MemoryFolderResponse = z.infer<typeof memoryFolderSchema>;
export type MemoryPlace = z.infer<typeof memoryPlaceSchema>;
export type MemoryChange = z.infer<typeof memoryChangeSchema>;
export type ListMemoryFilesQuery = z.infer<typeof listMemoryFilesQuerySchema>;
export type ListMemoryFilesResponse = z.infer<
  typeof listMemoryFilesResponseSchema
>;
export type MemoryFileResponse = z.infer<typeof memoryFileResponseSchema>;
export type EditMemoryFileRequest = z.infer<typeof editMemoryFileRequestSchema>;
export type EditMemoryFileResponse = z.infer<
  typeof editMemoryFileResponseSchema
>;
export type DeleteMemoryFileLinesRequest = z.infer<
  typeof deleteMemoryFileLinesRequestSchema
>;
export type DeleteMemoryFileLinesResponse = z.infer<
  typeof deleteMemoryFileLinesResponseSchema
>;
export type MemoryDestination = z.infer<typeof memoryDestinationSchema>;
export type PreviewMemoryFilesRequest = z.infer<
  typeof previewMemoryFilesRequestSchema
>;
export type PreviewMemoryFilesResponse = z.infer<
  typeof previewMemoryFilesResponseSchema
>;
export type MoveMemoryFilesRequest = z.infer<
  typeof moveMemoryFilesRequestSchema
>;
export type MoveMemoryFilesResponse = z.infer<
  typeof moveMemoryFilesResponseSchema
>;
export type MoveMemoryFilesBackRequest = z.infer<
  typeof moveMemoryFilesBackRequestSchema
>;
export type MoveMemoryFilesBackResponse = z.infer<
  typeof moveMemoryFilesBackResponseSchema
>;
export type DeleteMemoryFilesRequest = z.infer<
  typeof deleteMemoryFilesRequestSchema
>;
export type DeleteMemoryFilesResponse = z.infer<
  typeof deleteMemoryFilesResponseSchema
>;
