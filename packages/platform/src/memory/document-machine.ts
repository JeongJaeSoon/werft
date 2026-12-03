import {
  type AgentId,
  MEMORY_ACCESS_VALUES,
  type MemoryAccess,
} from "@werft-ai/contracts";

/** A file of an agent's memory folder; `absent` has no row (never made, or purged). */
export const MEMORY_FILE_STATES = [
  "absent",
  "active",
  "quarantined",
  "deleted",
] as const;
export type MemoryFileState = (typeof MEMORY_FILE_STATES)[number];

/**
 * What happens to a file. The harvest and a deleted source are code; a
 * release, a revert and a purge are a person's.
 */
export const MEMORY_FILE_EVENTS = [
  "harvest_clean",
  "harvest_quarantined",
  "harvest_delete",
  "release",
  "revert",
  "purge",
  "source_deleted",
] as const;
export type MemoryFileEvent = (typeof MEMORY_FILE_EVENTS)[number];

/**
 * Where a file goes, and which revision is its current one after: the one
 * written now, the held one a person let in, or the one it had.
 */
export type MemoryFileMove =
  | {
      to: Exclude<MemoryFileState, "absent">;
      current: "written" | "released" | "kept";
    }
  | { to: "absent" }
  | { refused: true };

const write = (to: "active"): MemoryFileMove => ({ to, current: "written" });
const keep = (to: Exclude<MemoryFileState, "absent">): MemoryFileMove => ({
  to,
  current: "kept",
});
const release: MemoryFileMove = { to: "active", current: "released" };
const gone: MemoryFileMove = { to: "absent" };
const refused: MemoryFileMove = { refused: true };

// docs/architecture/state-machines.md, "기억 파일", holds the same table.
const MOVES: Record<MemoryFileState, Record<MemoryFileEvent, MemoryFileMove>> =
  {
    absent: {
      harvest_clean: write("active"),
      harvest_quarantined: keep("quarantined"),
      harvest_delete: refused,
      release: refused,
      revert: refused,
      purge: refused,
      source_deleted: refused,
    },
    active: {
      harvest_clean: write("active"),
      harvest_quarantined: keep("active"),
      harvest_delete: keep("deleted"),
      release,
      revert: write("active"),
      purge: gone,
      source_deleted: gone,
    },
    quarantined: {
      harvest_clean: write("active"),
      harvest_quarantined: keep("quarantined"),
      harvest_delete: refused,
      release,
      revert: refused,
      purge: gone,
      source_deleted: gone,
    },
    deleted: {
      harvest_clean: write("active"),
      harvest_quarantined: keep("deleted"),
      harvest_delete: refused,
      release,
      revert: write("active"),
      purge: gone,
      source_deleted: gone,
    },
  };

export function memoryFileMove(
  state: MemoryFileState,
  event: MemoryFileEvent,
): MemoryFileMove {
  return MOVES[state][event];
}

/** Why a turn's harvest is refused whole, before any file is read. */
export type MemoryHarvestRefusal =
  | "no_turn"
  | "other_agent"
  | "memory_off"
  | "turn_not_read_write";

export const lowestMemoryAccess = (
  ...levels: readonly MemoryAccess[]
): MemoryAccess =>
  MEMORY_ACCESS_VALUES[
    Math.min(...levels.map((level) => MEMORY_ACCESS_VALUES.indexOf(level)))
  ] as MemoryAccess;

/**
 * Whether a turn may hand its changed files in: only for its own session's
 * agent, while that agent's memory is on under the workspace ceiling, and
 * only when the turn was judged read-write when it was handed out (a turn
 * nothing judged is not).
 */
export function memoryHarvestRefusal(input: {
  agentId: AgentId;
  sessionAgentId: AgentId | null;
  agentAccess: MemoryAccess;
  ceiling: MemoryAccess;
  turnAccess: MemoryAccess | null;
}): MemoryHarvestRefusal | null {
  if (input.sessionAgentId !== input.agentId) return "other_agent";
  if (lowestMemoryAccess(input.agentAccess, input.ceiling) === "off") {
    return "memory_off";
  }
  return input.turnAccess === "read_write" ? null : "turn_not_read_write";
}
