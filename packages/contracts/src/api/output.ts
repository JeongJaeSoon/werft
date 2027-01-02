import { z } from "zod";

import {
  revisionSchema,
  sessionIdParamsSchema,
  sessionIdSchema,
  sha256HexSchema,
} from "../shared/index.ts";

export const OUTPUT_OMITTED_VALUES = ["too_large"] as const;

/**
 * A file the session left under `out/`, as its latest committed checkpoint
 * lists it. An omitted file was over the output limits: it is listed so a
 * person learns it exists, but its bytes were never stored.
 */
export const sessionOutputSchema = z.object({
  path: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: sha256HexSchema.nullable(),
  omitted: z.enum(OUTPUT_OMITTED_VALUES).nullable(),
  lines: z.number().int().nonnegative().nullable().optional().meta({
    description:
      "Its line count when it is text. Null for a binary, omitted or expired file and for one its checkpoint did not count. Absent from a server older than the field.",
  }),
  expired: z.literal(true).optional().meta({
    description:
      "True once the workspace's retention period for output files is over for this file, and absent otherwise. Its bytes are given to nobody any more, and `sha256` is null.",
  }),
});

/**
 * What was deleted in Slack that some of a session's files came of: the
 * message that started it, a later request, or a request of the session this
 * one was copied from. Or that session, or the one that handed it the work,
 * was emptied, and nothing says any more what its files came of. Or they are
 * from an earlier thread of the conversation that is hidden or deleted.
 */
export const FILES_WITHHELD_VALUES = [
  "session_request",
  "later_request",
  "copied_request",
  "source_emptied",
  "earlier_thread",
] as const;
export type FilesWithheld = (typeof FILES_WITHHELD_VALUES)[number];

/** The one reason said of several: the one that takes the most. */
export const saidOfWithheld = (
  reasons: Iterable<FilesWithheld>,
): FilesWithheld | null => {
  const given = new Set(reasons);
  return FILES_WITHHELD_VALUES.find((reason) => given.has(reason)) ?? null;
};

export const listSessionOutputsResponseSchema = z.object({
  session_id: sessionIdSchema,
  // Null while the session has no committed checkpoint; `items` is then empty.
  checkpoint_revision: revisionSchema.nullable(),
  items: z.array(sessionOutputSchema),
  withheld: z.enum(FILES_WITHHELD_VALUES).nullable().optional().meta({
    description:
      "Why some of the session's files, these or those of its messages, are given to nobody: the request they came of was deleted in Slack, it is not known any more, or the conversation they are from is hidden or deleted. `session_request`: the message that started the session, which takes all of them. `later_request`: one that came after. `copied_request`: one of the session this one was copied from. `source_emptied`: the session this one was copied from, or was handed its work by, is emptied, so nothing says what the files it brought came of. `earlier_thread`: an earlier thread the session goes on from, which handed it the files, is hidden or deleted. Null when every file is given. Absent from a server older than the field.",
  }),
});

export const sessionOutputParamsSchema = sessionIdParamsSchema.extend({
  path: z.string().min(1).max(4096),
});

export type ListSessionOutputsResponse = z.infer<
  typeof listSessionOutputsResponseSchema
>;
