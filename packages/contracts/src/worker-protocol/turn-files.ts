import { z } from "zod";

// Files a person attached to a message a turn takes. The turn names them; the
// worker asks for each one it does not have, and reads the bytes from the
// session's own object prefix.

/** The largest file handed to a session, by the bytes that arrived. */
export const TURN_FILE_MAX_BYTES = 20 * 1024 * 1024;

/** Where a session's files are, under its object prefix. */
export const TURN_FILES_OBJECT_DIRECTORY = "attachments";

/** A file's id where it was posted; it names the file on disk and in store. */
export const turnFileIdSchema = z.string().regex(/^[A-Za-z0-9]{1,64}$/);

export const turnFileSchema = z.object({
  id: turnFileIdSchema,
  /** As its poster named it; null when the poster's service does not say. */
  name: z.string().min(1).max(255).nullable(),
  /** Set for a file of this turn's message, and not of an earlier turn's. */
  this_turn: z.literal(true).optional(),
});
export type TurnFile = z.infer<typeof turnFileSchema>;

/** What a file's bytes are, which is also its extension on disk. */
export const TURN_FILE_KIND_VALUES = [
  "png",
  "jpg",
  "gif",
  "webp",
  "pdf",
  "txt",
] as const;
export type TurnFileKind = (typeof TURN_FILE_KIND_VALUES)[number];

export const TURN_FILE_UNREAD_VALUES = [
  // Its poster's service has not let the agent's app read files.
  "no_permission",
  "too_large",
  // Neither a picture, a PDF nor text.
  "unsupported",
  // Kept outside the service it was posted in.
  "external",
  // Deleted since, or its message was.
  "deleted",
  "failed",
] as const;
export type TurnFileUnread = (typeof TURN_FILE_UNREAD_VALUES)[number];

export const sessionFileAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("stored"),
    key: z.string().min(1),
    kind: z.enum(TURN_FILE_KIND_VALUES),
  }),
  z.object({
    outcome: z.literal("unread"),
    reason: z.enum(TURN_FILE_UNREAD_VALUES),
  }),
]);
export type SessionFileAnswer = z.infer<typeof sessionFileAnswerSchema>;
