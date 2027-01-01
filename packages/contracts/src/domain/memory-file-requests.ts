import { z } from "zod";
import { conversationNameSchema } from "../shared/conversation-name.ts";
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
  memoryDocumentIdSchema,
} from "./memory.ts";

// What an agent's memory files are asked with. Apart from the answers, which
// the core package's `./schemas` entry carries.

export const listMemoryFilesQuerySchema = z
  .object({
    /** Only files with this in their path or text, whatever its case. */
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const listConversationMemoryQuerySchema = z.object({
  conversation: conversationNameSchema,
});

export const memoryFileParamsSchema = z
  .object({ id: z.uuid(), document_id: memoryDocumentIdSchema })
  .strict();

export const memoryFileChangeParamsSchema = memoryFileParamsSchema.extend({
  revision: z.coerce.number().int().min(1).max(2_147_483_647),
});

export const revertMemoryFileRequestSchema = z
  .object({
    /** The file's revision as it was shown. */
    revision: z.number().int().min(1),
  })
  .strict();

export const editMemoryFileRequestSchema = z
  .object({
    /** The revision the text was made from. */
    revision: z.number().int().min(1),
    body: z.string().min(1).max(MEMORY_BODY_MAX_BYTES),
  })
  .strict();

export const deleteMemoryFileLinesRequestSchema = z
  .object({
    revision: z.number().int().min(1),
    /** The lines of that revision's text to delete, counted from 1. */
    lines: z.array(z.number().int().min(1)).min(1).max(MEMORY_BODY_MAX_BYTES),
  })
  .strict();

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

export const previewMemoryFilesRequestSchema = z
  .object({ document_ids: some(memoryDocumentIdSchema) })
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

export const moveMemoryFilesBackRequestSchema = z
  .object({ receipt_ids: some(z.uuid()) })
  .strict();

export const deleteMemoryFilesRequestSchema = z
  .object({ files: some(shownFileSchema) })
  .strict();

export type ListMemoryFilesQuery = z.infer<typeof listMemoryFilesQuerySchema>;
export type EditMemoryFileRequest = z.infer<typeof editMemoryFileRequestSchema>;
export type RevertMemoryFileRequest = z.infer<
  typeof revertMemoryFileRequestSchema
>;
export type DeleteMemoryFileLinesRequest = z.infer<
  typeof deleteMemoryFileLinesRequestSchema
>;
export type PreviewMemoryFilesRequest = z.infer<
  typeof previewMemoryFilesRequestSchema
>;
export type MoveMemoryFilesRequest = z.infer<
  typeof moveMemoryFilesRequestSchema
>;
export type MoveMemoryFilesBackRequest = z.infer<
  typeof moveMemoryFilesBackRequestSchema
>;
export type DeleteMemoryFilesRequest = z.infer<
  typeof deleteMemoryFilesRequestSchema
>;
