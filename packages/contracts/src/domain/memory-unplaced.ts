import { z } from "zod";
import { MEMORY_TITLE_MAX_LENGTH, memoryDocumentIdSchema } from "./memory.ts";

/**
 * A file of an agent's memory from before it had folders that is in none:
 * read by no session until a person who may see it places it.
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
    /** False for one that can only be read and deleted. */
    movable: z.boolean(),
  })
  .strict();

/** Every one the caller may see: an agent had one folder, of 200 files at most. */
export const listMemoryUnplacedFilesResponseSchema = z
  .object({ files: z.array(memoryUnplacedFileSchema) })
  .strict();

export const memoryUnplacedFileResponseSchema = memoryUnplacedFileSchema
  .extend({ body: z.string() })
  .strict();

export type MemoryUnplacedFile = z.infer<typeof memoryUnplacedFileSchema>;
export type ListMemoryUnplacedFilesResponse = z.infer<
  typeof listMemoryUnplacedFilesResponseSchema
>;
export type MemoryUnplacedFileResponse = z.infer<
  typeof memoryUnplacedFileResponseSchema
>;
