import { z } from "zod";
import {
  SENT_FILE_CHECK_VALUES,
  SENT_FILES_MAX,
  UNCHECKED_WHY_VALUES,
} from "../domain/sent-file.ts";
import {
  TURN_FILE_HELD_VALUES,
  TURN_FILE_NOT_READ_VALUES,
  turnFileIdSchema,
} from "../domain/turn-file-unread.ts";
import { sha256HexSchema } from "../shared/ids.ts";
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

/** What a turn's input says of files. */
export const turnInputFilesFields = {
  // The files attached to the session's messages so far, this turn's
  // marked. A worker older than the field drops it, and the turn runs
  // with the names its message says alone.
  files: z.array(turnFileSchema).min(1).optional(),
  // The digests of what was in files the session was handed from threads
  // deleted since: the worker takes each copy still the same out of the
  // workspace. A worker older than the field drops it.
  erased_files: z.array(sha256HexSchema).min(1).optional(),
};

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

/**
 * A completed turn's worker asks which files its agent picked. It asks again
 * with `saved` once it stored those the answer had as `unsaved`, and with
 * `found` once it checked them.
 */
export const sentFilesRequestSchema = workerScopeSchema
  .extend({
    saved: z
      .array(
        z.union([
          z.object({ id: z.uuid(), sha256: sha256HexSchema }).strict(),
          z
            .object({
              id: z.uuid(),
              left_out: z.enum(["missing", "too_large"]),
            })
            .strict(),
        ]),
      )
      .max(SENT_FILES_MAX)
      .optional(),
    found: z
      .array(
        z
          .object({
            id: z.uuid(),
            found: z.enum(SENT_FILE_FOUND_VALUES),
            /** Of an `unchecked` one, to a server whose answer `takes_why`. */
            why: z.enum(UNCHECKED_WHY_VALUES).optional(),
          })
          .strict(),
      )
      .max(SENT_FILES_MAX)
      .optional(),
  })
  .strict();
export type SentFilesRequest = z.infer<typeof sentFilesRequestSchema>;

/**
 * `files`: those left to check, each as it is stored: the bytes of `sha256` are
 * the ones that go out. `unsaved`: those of a turn that ended without a
 * checkpoint, as work in the background keeps one from being taken. The worker
 * stores each under `key` itself. An older worker passes over them.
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
  unsaved: z
    .array(
      z.object({
        id: z.uuid(),
        path: z.string().min(1),
        key: z.string().min(1),
      }),
    )
    .optional(),
  /** `found` may say why a file was not checked. */
  takes_why: z.literal(true).optional(),
});
export type SentFilesResponse = z.infer<typeof sentFilesResponseSchema>;

export const sentFilesRoute = {
  request: sentFilesRequestSchema,
  response: sentFilesResponseSchema,
} as const;
