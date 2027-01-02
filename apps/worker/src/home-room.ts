import type {
  Stop,
  TurnOutcome,
  WorkerHostOptions,
} from "./worker-host-types.ts";

/**
 * What a turn's start may write in HOME: the commit trailers, the memory
 * files, the files sent along and the engine's own state.
 */
export const HOME_ROOM_BYTES = 8 * 1024 * 1024;

/**
 * The stop of a worker whose HOME its turns have filled; null while it has
 * room. HOME is a small tmpfs of the container's: the next turn would die at
 * its start there, and the next worker has an empty one. Not before this
 * worker's first turn: a HOME that starts out full would be so in the next
 * one too.
 */
export async function outgrownHome(
  options: Pick<WorkerHostOptions, "homeRoom">,
  turns: readonly TurnOutcome[],
): Promise<Stop | null> {
  if (turns.length === 0 || options.homeRoom === undefined) return null;
  const room = await options.homeRoom().catch(() => HOME_ROOM_BYTES);
  return room >= HOME_ROOM_BYTES
    ? null
    : {
        kind: "drain",
        reason: `HOME is full (${room} bytes left)`,
        requested: true,
        cause: "home_full",
      };
}
