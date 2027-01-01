import { z } from "zod";
import { turnFileIdSchema } from "./turn-file-unread.ts";

// Files a person attaches to a message. Each is uploaded on its own and named
// by its id in the message that takes it.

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
 * session keeps. `missing`: not there once the turn ended, or not stored.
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

/** The writer's own words alone. */
export const withoutFileNames = (text: string): string =>
  text.replace(
    // Built here: at the top of the module it would stay in every bundle.
    new RegExp(`(?:^|\\n\\n)${MESSAGE_FILES_MARK} [^\\n]*$`, "u"),
    "",
  );
