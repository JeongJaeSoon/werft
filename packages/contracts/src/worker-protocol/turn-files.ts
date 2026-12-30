import { z } from "zod";
import { SENT_FILE_CHECK_VALUES, SENT_FILES_MAX } from "../domain/sent-file.ts";
import {
  TURN_FILE_HELD_VALUES,
  TURN_FILE_NOT_READ_VALUES,
  turnFileIdSchema,
} from "../domain/turn-file-unread.ts";
import { workerScopeSchema } from "./worker-scope.ts";

// Files a person attached to a message a turn takes. The turn names them; the
// worker asks for each one it does not have, and reads the bytes from the
// session's own object prefix.

/** Where a session's files are, under its object prefix. */
export const TURN_FILES_OBJECT_DIRECTORY = "attachments";

export const turnFileSchema = z.object({
  id: turnFileIdSchema,
  /** As its poster named it; null when the poster's service does not say. */
  name: z.string().min(1).max(255).nullable(),
  /** Set for a file of this turn's message, and not of an earlier turn's. */
  this_turn: z.literal(true).optional(),
});
export type TurnFile = z.infer<typeof turnFileSchema>;

/**
 * One file a turn's input named, to be read from the session's objects; with
 * `open`, one of the session's thread its agent opens, the session's from the
 * running turn on.
 */
export const sessionFileRequestSchema = workerScopeSchema
  .extend({ file_id: turnFileIdSchema, open: z.literal(true).optional() })
  .strict();
export type SessionFileRequest = z.infer<typeof sessionFileRequestSchema>;

/** The forms a file is told apart by; an older worker names it on disk so. */
export const TURN_FILE_KIND_VALUES = [
  "png",
  "jpg",
  "gif",
  "webp",
  "pdf",
  "txt",
] as const;
export type TurnFileKind = (typeof TURN_FILE_KIND_VALUES)[number];

export const sessionFileAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("stored"),
    key: z.string().min(1),
    /** `txt` for a file of any other form too: an older worker reads no more. */
    kind: z.enum(TURN_FILE_KIND_VALUES),
    /** Of a file asked for with `open`, as `TurnFile` has it. */
    name: turnFileSchema.shape.name.optional(),
  }),
  z.object({
    outcome: z.literal("unread"),
    reason: z.enum(TURN_FILE_NOT_READ_VALUES),
    /** Why the file is asked of nobody; `reason` is then `failed`. */
    held: z.enum(TURN_FILE_HELD_VALUES).optional(),
  }),
]);
export type SessionFileAnswer = z.infer<typeof sessionFileAnswerSchema>;

/** What a worker found of a file its agent picked to send. */
export const SENT_FILE_FOUND_VALUES = [
  "clear",
  ...SENT_FILE_CHECK_VALUES,
] as const;
export type SentFileFound = (typeof SENT_FILE_FOUND_VALUES)[number];

/** The longest web address a file's check tells of. */
const SENT_FILE_ADDRESS_CHARS = 4_096;

/** What the addresses one call tells of come to at most; the rest go in calls before it. */
export const SENT_FILE_ADDRESSES_CHARS_PER_CALL = 32 * 1024;

/**
 * A completed turn's worker asks which files its agent picked, and once more
 * with `found`, what it made of each. Asked to note addresses, it tells of
 * those written in the files too, the last of them with `found`.
 */
export const sentFilesRequestSchema = workerScopeSchema
  .extend({
    addresses: z
      .array(
        z
          .string()
          .regex(/^https:\/\/./)
          .max(SENT_FILE_ADDRESS_CHARS),
      )
      .max(SENT_FILE_ADDRESSES_CHARS_PER_CALL / 8)
      .optional(),
    found: z
      .array(
        z
          .object({ id: z.uuid(), found: z.enum(SENT_FILE_FOUND_VALUES) })
          .strict(),
      )
      .max(SENT_FILES_MAX)
      .optional(),
  })
  .strict();
export type SentFilesRequest = z.infer<typeof sentFilesRequestSchema>;

/**
 * The files left to check, each as the turn's checkpoint stored it: the bytes
 * of `sha256` are the ones that go out.
 */
export const sentFilesResponseSchema = z.object({
  files: z.array(
    z.object({
      id: z.uuid(),
      path: z.string().min(1),
      key: z.string().min(1),
      sha256: z.string().min(1),
    }),
  ),
  /** A file here goes out only once its addresses are told. */
  notes_addresses: z.literal(true).optional(),
});
export type SentFilesResponse = z.infer<typeof sentFilesResponseSchema>;

export const sentFilesRoute = {
  request: sentFilesRequestSchema,
  response: sentFilesResponseSchema,
} as const;
