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

export const MEMORY_TITLE_MAX_LENGTH = 200;
export const MEMORY_BODY_MAX_BYTES = 32 * 1024;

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
  });

export type MemoryState = (typeof MEMORY_STATE_VALUES)[number];
export type MemoryScanStatus = (typeof MEMORY_SCAN_STATUS_VALUES)[number];
export type MemoryAccess = z.infer<typeof memoryAccessSchema>;
