import { z } from "zod";

/**
 * Only `agent` is written: one memory folder per agent. The other scopes stay
 * because the table's CHECK still names them.
 */
export const MEMORY_SCOPE_VALUES = [
  "session",
  "personal",
  "agent",
  "workspace",
] as const;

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
 * The path a harvest refused whole is recorded under, beside the files
 * refused one by one: it names no file, and no memory file can have it.
 */
export const MEMORY_HARVEST_WHOLE_TURN_PATH = "(turn)";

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

export type MemoryAccess = z.infer<typeof memoryAccessSchema>;
