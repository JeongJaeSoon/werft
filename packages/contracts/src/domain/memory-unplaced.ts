import { z } from "zod";
import { memoryFileSchema } from "./memory-files.ts";

/**
 * A file of an agent's memory from before it had folders that is in none:
 * read by no session until a person who may see it places it.
 */
export const memoryUnplacedFileSchema = memoryFileSchema
  .omit({ first_written_at: true, written_at: true })
  .extend({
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
