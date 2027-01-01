import { z } from "zod";
import {
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  memoryFolderNameSchema,
  memoryPathSchema,
} from "../domain/memory.ts";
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

// Refused whole, or each file's outcome: taken as the folder's current
// revision, held for a person, deleted, already so, or refused. A file another
// session changed since this one's copy was laid out is merged line by line:
// `body` is the merged file when it differs from what was handed in, and
// `unmerged` the lines this session wrote in the place of lines the other
// changed too (both are in the file). A file refused only as merged, where what
// was handed in passed alone, or as changed too much by both to be merged, says
// `merged`. The worker leaves its folder as the answer says and tells its next
// turn of the unmerged lines; of every file not saved the server tells it, in
// its input. A file changed
// too much by both sessions to be lined up is refused so too, and says more:
// `held`, the revision this session's file was kept apart as, and `current`,
// the file as the folder has it, which the worker lays out so that the
// session's next change starts from it. A deletion of a file another session
// wrote since this one's copy was laid out is not carried out: it is answered
// `accepted` with that session's revision and the file's body, which the worker
// lays out and tells its next turn of. Two sessions' new files of one name are
// not merged: the later one is kept whole under the name in `beside`, and
// `revision` and `body` are the first one's, which keeps the name. A worker
// that does not read `beside` lays out the first one alone, and its session's
// next attempt is handed both. The new fields are optional and no
// outcome or reason is new: a worker from before them reads the answer. A
// request sent again after its answer was lost is answered as it was, whatever
// its files' outcomes were and whoever wrote them since.
export const memoryHarvestResponseSchema = z.union([
  z.object({ refused: z.enum(MEMORY_HARVEST_TURN_REFUSAL_VALUES) }),
  z.object({
    files: z.array(
      z.discriminatedUnion("outcome", [
        z.object({
          path: z.string(),
          outcome: z.literal("accepted"),
          revision: z.number().int().positive(),
          body: z.string().nullable(),
          unmerged: z.array(z.string()).optional(),
          beside: z
            .object({
              path: z.string(),
              revision: z.number().int().positive(),
            })
            .optional(),
        }),
        z.object({
          path: z.string(),
          outcome: z.literal("quarantined"),
          revision: z.number().int().positive(),
        }),
        z.object({ path: z.string(), outcome: z.literal("deleted") }),
        z.object({ path: z.string(), outcome: z.literal("unchanged") }),
        z.object({
          path: z.string(),
          outcome: z.literal("refused"),
          reason: z.enum(MEMORY_HARVEST_REFUSAL_REASON_VALUES),
          merged: z.literal(true).optional(),
          held: z.number().int().positive().optional(),
          current: z
            .object({
              revision: z.number().int().positive(),
              body: z.string(),
            })
            .optional(),
        }),
      ]),
    ),
  }),
]);
