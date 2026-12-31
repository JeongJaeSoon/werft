import { z } from "zod";
import { receiptIdSchema } from "../../shared/ids.ts";

// The folder new spreadsheets and presentations go to, one for each account
// that connects Google Drive. Who can open what is in it is Google's to say:
// Werft keeps no list of its own and reads it anew.

export const mcpFolderReadersSchema = z
  .object({
    /** Anyone who has the link. */
    anyone: z.boolean(),
    /** Organizations everyone of whom can open it, as Google names them. */
    domains: z.array(z.string()),
    /** Groups, as Google names them. */
    groups: z.array(z.string()),
    /** How many people are named one by one, the account itself among them. */
    people: z.number().int().nonnegative(),
  })
  .strict();
export type McpFolderReaders = z.infer<typeof mcpFolderReadersSchema>;

export const mcpFolderSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** In a shared drive; null when Google did not say just now. */
    shared_drive: z.boolean().nullable(),
    writable: z.boolean().nullable().meta({
      description:
        "Whether the account can make a new file in it; null when Google did not say just now.",
    }),
    readers: mcpFolderReadersSchema.nullable().meta({
      description:
        "Who can open what is in the folder, as Google says now. Null when it could not be read: it then says neither that someone can nor that nobody can.",
    }),
  })
  .strict();
export type McpFolder = z.infer<typeof mcpFolderSchema>;

export const mcpFolderListSchema = z
  .object({
    folders: z.array(mcpFolderSchema),
    /** There are more than the ones listed. */
    more: z.boolean(),
  })
  .strict();
export type McpFolderList = z.infer<typeof mcpFolderListSchema>;

export const mcpFolderChoicesQuerySchema = z
  .object({
    name: z.string().trim().max(200).optional().meta({
      description: "Only the folders whose name has this in it.",
    }),
  })
  .strict();

export const mcpDefaultFolderSchema = z
  .object({ folder: mcpFolderSchema.nullable() })
  .strict();
export type McpDefaultFolder = z.infer<typeof mcpDefaultFolderSchema>;

const folderIdSchema = z.string().min(1).max(256);

export const putMcpDefaultFolderRequestSchema = z
  .object({
    folder_id: folderIdSchema.nullable().meta({
      description: "Null for no folder: a file is handed over instead.",
    }),
    expected_folder_id: folderIdSchema.nullable().meta({
      description:
        "The folder's `id` as last read, null for none. Nothing changes when it is another by now.",
    }),
  })
  .strict();
export type PutMcpDefaultFolderRequest = z.infer<
  typeof putMcpDefaultFolderRequestSchema
>;

/** `receipt_id` is null when it was that folder already. */
export const putMcpDefaultFolderResponseSchema = z
  .object({
    folder: mcpFolderSchema.nullable(),
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type PutMcpDefaultFolderResponse = z.infer<
  typeof putMcpDefaultFolderResponseSchema
>;
