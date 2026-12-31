import { z } from "zod";
import { memoryFileSchema } from "./memory-files.ts";

/** A memory file that a conversation's sessions wrote or changed. */
export const conversationMemoryFileSchema = memoryFileSchema
  .extend({
    agent: z.object({ id: z.uuid(), name: z.string() }).strict(),
    /** Null for one in no folder, which `…/memory/unplaced` reads. */
    folder_id: z.uuid().nullable(),
  })
  .strict();

export const listConversationMemoryResponseSchema = z
  .object({
    files: z.array(conversationMemoryFileSchema),
    /**
     * Always true, whatever is there: files from before the sessions were
     * recorded, and those the caller may not read, are never listed.
     */
    may_be_incomplete: z.literal(true),
  })
  .strict();

export type ConversationMemoryFile = z.infer<
  typeof conversationMemoryFileSchema
>;
export type ListConversationMemoryResponse = z.infer<
  typeof listConversationMemoryResponseSchema
>;
