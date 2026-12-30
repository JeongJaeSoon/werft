import { z } from "zod";
import { defineSettings } from "../shared/setting-definition.ts";

/**
 * `folder` is a file of one of an agent's memory folders. `agent` is one from
 * before an agent had several, which a release from then still reads: in a
 * folder once where it was learned is known, else in none and read by no
 * session. The other scopes stay because the table's CHECK still names them.
 */
export const MEMORY_SCOPE_VALUES = [
  "session",
  "personal",
  "agent",
  "workspace",
  "folder",
] as const;

/**
 * Whose memory a folder of an agent holds: everyone's in the workspace, its
 * managing team's, one person's, a private channel's, or that of a channel
 * people from outside are in. The same channel has both of the last two when
 * people from outside came or went.
 */
export const MEMORY_FOLDER_KIND_VALUES = [
  "everyone",
  "team",
  "person",
  "channel",
  "shared_channel",
] as const;
export type MemoryFolderKind = (typeof MEMORY_FOLDER_KIND_VALUES)[number];

/** What a worker names a folder: a directory of the memory it lays out. */
export const memoryFolderNameSchema = z.string().regex(/^[a-z]{1,32}$/);

/**
 * An agent's files use `active`, `quarantined` and `deleted`; the CHECK
 * still allows the other two.
 */
export const MEMORY_STATE_VALUES = [
  "candidate",
  "active",
  "quarantined",
  "superseded",
  "deleted",
] as const;

/** Only a `clean` revision is mounted into a session. */
export const MEMORY_SCAN_STATUS_VALUES = [
  "clean",
  "quarantined",
  "error",
  "unscanned",
] as const;

/** For the `memory_tombstones` CHECK, until that table is dropped. */
export const MEMORY_TOMBSTONE_KIND_VALUES = ["normal", "contaminated"] as const;

/**
 * How an agent's memory folder reaches a turn, lowest first: not mounted,
 * mounted with its changes thrown away at turn end, or mounted and harvested.
 * The agent's setting, the workspace ceiling and each turn's place each pick
 * one, and the lowest wins.
 */
export const MEMORY_ACCESS_VALUES = ["off", "read_only", "read_write"] as const;
export const memoryAccessSchema = z.enum(MEMORY_ACCESS_VALUES);

/** A memory_documents row's id. */
export const memoryDocumentIdSchema = z.guid().brand<"MemoryDocumentId">();
export type MemoryDocumentId = z.infer<typeof memoryDocumentIdSchema>;

/**
 * Why a harvested file's revision was not taken. Only a hash of its body is
 * kept, never the body.
 */
export const MEMORY_HARVEST_REFUSAL_REASON_VALUES = [
  "path",
  "size",
  "file_count",
  "folder_size",
  "secret",
  "variable_value",
  "sources_overflow",
  "source_deleted",
  "check_failed",
] as const;
export type MemoryHarvestRefusalReason =
  (typeof MEMORY_HARVEST_REFUSAL_REASON_VALUES)[number];

/**
 * Why a turn's harvest is refused whole, before any file of it is read: the
 * session has no such turn of the attempt that asks, the session is another
 * agent's, the agent's memory is off, the attempt was never handed the
 * folder, or the turn may not write it.
 */
export const MEMORY_HARVEST_TURN_REFUSAL_VALUES = [
  "no_turn",
  "other_agent",
  "memory_off",
  "memory_not_mounted",
  "turn_not_read_write",
] as const;
export type MemoryHarvestTurnRefusal =
  (typeof MEMORY_HARVEST_TURN_REFUSAL_VALUES)[number];

/**
 * Which way a `size` refusal came: the body handed in was over a memory
 * file's limit, or named without its body for being so (`handed_in`); the
 * body merged with another session's was (`merged`); or the body could not
 * be lined up with another session's and was held apart as a revision
 * (`held_apart`). Null for every other reason, and for a row recorded before
 * the cause was.
 */
export const MEMORY_HARVEST_REFUSAL_CAUSE_VALUES = [
  "handed_in",
  "merged",
  "held_apart",
] as const;
export type MemoryHarvestRefusalCause =
  (typeof MEMORY_HARVEST_REFUSAL_CAUSE_VALUES)[number];

/**
 * Why a revision of an agent's memory file stands outside its folder: held
 * apart from another session's file it could not be lined up with, or held
 * for text that looks like instructions or hidden characters.
 */
export const MEMORY_HELD_CAUSE_VALUES = ["held_apart", "instructions"] as const;
export type MemoryHeldCause = (typeof MEMORY_HELD_CAUSE_VALUES)[number];

/** The engine's index file of an agent's memory folder. */
export const MEMORY_INDEX_FILE = "MEMORY.md";
/**
 * What of the index file the engine reads into a session's start: it cuts
 * past 200 lines or 25,000 characters, and a file past 24,000 is told a
 * little before that. Both are counted as the engine counts them, of the
 * file with its ends trimmed; its characters are UTF-16 code units, as a
 * JavaScript string's length is.
 */
export const MEMORY_INDEX_LOADED_MAX_LINES = 200;
export const MEMORY_INDEX_LOADED_MAX_LENGTH = 24_000;

/**
 * How long an index file body is, and whether a session loads only its
 * beginning. `bytes` is its UTF-8 size, for a person; `length` is what the
 * engine counts.
 */
export function memoryIndexSize(body: string): {
  bytes: number;
  length: number;
  lines: number;
  over: boolean;
} {
  const trimmed = body.trim();
  const lines = trimmed.split("\n").length;
  return {
    bytes: new TextEncoder().encode(body).length,
    length: trimmed.length,
    lines,
    over:
      lines > MEMORY_INDEX_LOADED_MAX_LINES ||
      trimmed.length > MEMORY_INDEX_LOADED_MAX_LENGTH,
  };
}

/**
 * The path a harvest refused whole is recorded under, beside the files
 * refused one by one: it names no file, and no memory file can have it.
 */
export const MEMORY_HARVEST_WHOLE_TURN_PATH = "(turn)";

/**
 * How many paths of files a session's read-write turns changed and could
 * not hand in are kept for its next attempt, and how far the count of the
 * ones past them goes; a release names no more than that either.
 */
export const MEMORY_DROPPED_MAX_PATHS = 1_000;
export const MEMORY_DROPPED_MORE_MAX = 1_000_000;

const MEMORY_PATH_HIDDEN_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const REPLACEMENT_CHARACTER = String.fromCodePoint(0xfffd);

/**
 * A memory file's path as a refusal record or a turn's notice shows it. A
 * control, format (bidi, zero-width) or line separator character is written
 * as the `%XX` of its UTF-8 bytes, so that the path stays one line that
 * reads as it is ordered, and two names that differ only in one stay two. A
 * lone surrogate has no UTF-8 form, so it is shown as U+FFFD.
 */
export function memoryShownPath(path: string): string {
  return [...path]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      // Iterated by code point, so a surrogate left on its own is a lone one.
      if (code >= 0xd800 && code <= 0xdfff) return REPLACEMENT_CHARACTER;
      if (!MEMORY_PATH_HIDDEN_CHARACTER.test(char)) return char;
      return [...new TextEncoder().encode(char)]
        .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)
        .join("");
    })
    .join("");
}

export const MEMORY_TITLE_MAX_LENGTH = 200;
export const MEMORY_BODY_MAX_BYTES = 32 * 1024;
/** The most an agent's memory folder holds, and so the most one turn hands in. */
export const MEMORY_FOLDER_MAX_FILES = 200;
export const MEMORY_FOLDER_MAX_BYTES = 1024 * 1024;

/** Folders deep, the file included: `a/b/c.md` is the deepest path. */
export const MEMORY_PATH_MAX_DEPTH = 3;

/**
 * A file in an agent's memory folder, relative to it: Markdown only, no empty,
 * `.` or `..` segment, no backslash. `memory_documents_path_check` holds the
 * same rule.
 */
export const memoryPathSchema = z
  .string()
  .max(MEMORY_TITLE_MAX_LENGTH)
  .regex(
    new RegExp(`^[^/\\\\]+(?:/[^/\\\\]+){0,${MEMORY_PATH_MAX_DEPTH - 1}}$`),
  )
  .regex(/\.md$/)
  .refine((path) => !/(?:^|\/)\.\.?(?:\/|$)/.test(path), {
    message: "no . or .. segment",
  })
  .refine(
    (path) =>
      [...path].every((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code > 0x1f && (code < 0x7f || code > 0x9f);
      }),
    { message: "no control characters" },
  )
  // A lone surrogate has no UTF-8 form: the database could not keep the path.
  .refine(
    (path) =>
      [...path].every((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code < 0xd800 || code > 0xdfff;
      }),
    { message: "no lone surrogate" },
  );

/**
 * The path of a file kept beside the one at `path`: `ops/logs-2.md` beside
 * `ops/logs.md`. Its name is cut, between whole characters, to what a path
 * holds and to the 255 bytes a Linux file system takes of one name; null when
 * nothing of the name would be left.
 */
export function memoryPathBeside(path: string, number: number): string | null {
  const at = path.lastIndexOf("/") + 1;
  const stem = Array.from(
    new Intl.Segmenter().segment(path.slice(at, -".md".length)),
    ({ segment }) => segment,
  );
  for (; stem.length > 0; stem.pop()) {
    const name = `${stem.join("")}-${number}.md`;
    if (
      at + name.length <= MEMORY_TITLE_MAX_LENGTH &&
      new TextEncoder().encode(name).length <= 255
    ) {
      return path.slice(0, at) + name;
    }
  }
  return null;
}

export type MemoryAccess = z.infer<typeof memoryAccessSchema>;

export const MEMORY_SETTINGS = defineSettings({
  memory_ceiling: {
    schema: memoryAccessSchema,
    default: "read_write",
    scope: "workspace",
    change: "workspace.manage",
    applies: "next_turn",
    receipt: "set_memory_ceiling",
    store: {
      table: "memory_workspace_settings",
      columns: ["access_ceiling"],
    },
    move: { file: true },
  },
});
