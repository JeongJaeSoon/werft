import { z } from "zod";
import { memoryFolderNameSchema, memoryPathSchema } from "../domain/memory.ts";
import { sha256HexSchema } from "../shared/index.ts";

// One file of an agent's memory as an attempt mounts it: the folder it is in
// (one of the answer's `folders`), its path under that, and the revision its
// body is.
export const memoryFolderFileSchema = z.object({
  folder: memoryFolderNameSchema.optional(),
  path: memoryPathSchema,
  revision: z.number().int().positive(),
  body_sha256: sha256HexSchema,
  body: z.string(),
});

// The folders of the agent's memory the attempt's next turn may read, as they
// stand now, for the attempt to lay out before its engine starts; the server
// keeps which folders and revisions it handed over. Empty when that turn may
// read none. `folders` names every folder handed over, those with no file too,
// and `index` is the index file the server writes over them. Both absent from
// a control host that predates them, whose files are one folder's.
export const memoryFoldersMountSchema = z.object({
  folders: z.array(memoryFolderNameSchema).optional(),
  index: z.string().optional(),
  files: z.array(memoryFolderFileSchema),
});
