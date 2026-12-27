import { z } from "zod";
import { MESSAGE_FILES_MAX, turnFileIdSchema } from "./turn-file-unread.ts";

// Files a person attaches to a message. Each is uploaded on its own and named
// by its id in the message that takes it.

/** The uploads a message takes, in the order they are shown. */
export const messageFileIdsSchema = z
  .array(turnFileIdSchema)
  .max(MESSAGE_FILES_MAX)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "file_ids lists a file twice",
  });

export const FILE_IDS_DESCRIPTION = `The files that go with \`message\`, up to ${MESSAGE_FILES_MAX}, by \`id\` from \`POST /v1/files\`, in the order they are shown. Each must be the sender's own upload in this workspace that no message took yet; otherwise 409 with \`details.reason_code\` \`file_unavailable\` and nothing is sent. Their names go under the message on a line of their own.`;

/** A file's name as its owner gave it: a label, never a path. */
const messageFileNameSchema = z.string().min(1).max(255);

export const messageFileSchema = z.object({
  id: turnFileIdSchema,
  name: messageFileNameSchema,
  bytes: z.number().int().nonnegative(),
});
export type MessageFile = z.infer<typeof messageFileSchema>;

/**
 * Where a file the agent handed over stands. `ready`: it downloads.
 * `preparing`: its worker has yet to say where it is. `too_large`: past what a
 * session keeps. `missing`: not there once the turn ended.
 */
export const HANDED_FILE_STATE_VALUES = [
  "ready",
  "preparing",
  "too_large",
  "missing",
] as const;
export type HandedFileState = (typeof HANDED_FILE_STATE_VALUES)[number];

/** A file an uploader has yet to send with a message is kept this long. */
export const UPLOAD_KEPT_HOURS = 24;

/** Carries an upload's name, percent-encoded: a URL would put it in logs. */
export const UPLOAD_NAME_HEADER = "x-file-name";

/** One line of a name, as long as is kept; null when nothing is left of it. */
export const messageFileName = (name: string): string | null =>
  name
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]+/gu, " ")
    .trim()
    .slice(0, 255)
    // Never half of a surrogate pair.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim() || null;

/** Marks the line of a message that names its files, for who reads its text. */
export const MESSAGE_FILES_MARK = "\u{1F4CE}";

/**
 * A message's text with its files' names under it, so a message of files
 * alone still says something.
 */
export function textWithFileNames(
  text: string,
  names: readonly string[],
): string {
  if (names.length === 0) return text;
  return `${text}${text.trim() === "" ? "" : "\n\n"}${MESSAGE_FILES_MARK} ${names.join(", ")}`;
}

const NAMES_LINE = new RegExp(
  `(?:^|\\n\\n)${MESSAGE_FILES_MARK} [^\\n]*$`,
  "u",
);

/** The writer's own words alone. */
export const withoutFileNames = (text: string): string =>
  text.replace(NAMES_LINE, "");
