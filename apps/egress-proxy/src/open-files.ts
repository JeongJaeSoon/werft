/** How many connections the forward proxy works on, from what the process may open and its memory. */
import { readFileSync } from "node:fs";

/**
 * What the kernel lets one process open when its limit says "unlimited"
 * (Linux's fs.nr_open default).
 */
const UNLIMITED_OPEN_FILES = 1024 * 1024;

/**
 * The limit taken when none can be read. It gives the 256 connections the
 * forward proxy worked on before the count came from the limit.
 */
const UNREAD_OPEN_FILES = 1024;

function procLimits(): string | null {
  try {
    return readFileSync("/proc/self/limits", "utf8");
  } catch {
    return null;
  }
}

/** A child inherits this process's limits, and a shell can say its own. */
function shellLimit(): string | null {
  try {
    const asked = Bun.spawnSync(["sh", "-c", "ulimit -n"]);
    return asked.exitCode === 0 ? asked.stdout.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The soft limit on this process's open file descriptors, or null when it
 * cannot be read. Bun raises the soft limit to the hard one as it starts,
 * so this is read after that. Linux says it in /proc; elsewhere a child
 * shell is asked.
 */
export function openFileLimit(
  limits: () => string | null = procLimits,
  shell: () => string | null = shellLimit,
): number | null {
  const line = limits()
    ?.split("\n")
    .find((one) => one.startsWith("Max open files"));
  // "Max open files  <soft>  <hard>  files"
  const word =
    line === undefined ? shell()?.trim() : line.trim().split(/\s+/)[3];
  if (word === "unlimited") return UNLIMITED_OPEN_FILES;
  const limit = Number(word);
  return word !== undefined && Number.isSafeInteger(limit) && limit > 0
    ? limit
    : null;
}

/**
 * Connections the forward proxy works on at once, other than calls to the
 * control API: a quarter of the descriptors. An open connection holds two,
 * the client's and the upstream's, and as many again may wait holding one
 * each, in one room for the work line, the control line and the credential
 * routes together (main.ts); the upstream pool and the exchanges the
 * credential routes have open take the rest. A connection also takes
 * memory, `RSS_PER_TUNNEL_KIB` of the bytes given to connections, so the
 * descriptors bound how many there are unless those bytes hold fewer
 * (`connectionsWithin`); what the connections' queues hold is bounded by its
 * own measure.
 */
export function connectionsFor(openFiles: number | null): number {
  return Math.floor((openFiles ?? UNREAD_OPEN_FILES) / 4);
}

/**
 * Resident memory a tunnel takes at its most while it flows, in KiB, as
 * measured on a prototype proxy: what a connection takes of the bytes given
 * to connections when it is admitted, and gives back when it ends.
 */
export const RSS_PER_TUNNEL_KIB = 20;

export const TUNNEL_BYTES = RSS_PER_TUNNEL_KIB * 1024;

/**
 * The same for a connection this proxy ends the TLS of (intercept.ts), which
 * holds a TLS state towards the client and another towards the upstream: a
 * tunnel's bytes when it is admitted, and the rest once it is to be read.
 */
export const RSS_PER_INSPECTED_KIB = 35;

export const INSPECTED_BYTES = RSS_PER_INSPECTED_KIB * 1024;

/** What set how many connections there are: the descriptors, or the memory. */
export type ConnectionsFrom = "open_files" | "memory";

/**
 * The bytes the forward proxy's connections may take together: the
 * `connectionMib` the memory gives them (request-bodies.ts), but never less
 * than the tunnels an unread limit's 256 connections take, so that memory
 * the rooms take whole still leaves connections to serve. Null when the
 * memory is not known: the descriptors alone then count the connections.
 */
export function connectionRoomBytesFor(
  connectionMib: number | null,
): number | null {
  if (connectionMib === null) return null;
  return Math.max(
    connectionMib * 1024 * 1024,
    connectionsFor(null) * TUNNEL_BYTES,
  );
}

/**
 * `connectionsFor`, or how many tunnels `roomBytes` holds where that is
 * fewer: the most connections there can be at once, with the bytes they
 * take together from.
 */
export function connectionsWithin(
  openFiles: number | null,
  roomBytes: number | null,
): { count: number; from: ConnectionsFrom; roomBytes: number | null } {
  const byFiles = connectionsFor(openFiles);
  const byMemory =
    roomBytes === null ? byFiles : Math.floor(roomBytes / TUNNEL_BYTES);
  return byMemory < byFiles
    ? { count: byMemory, from: "memory", roomBytes }
    : { count: byFiles, from: "open_files", roomBytes };
}

let read: { limit: number | null } | undefined;

/** `openFileLimit()`, asked once: the limit does not move while the process runs. */
export function openFileLimitAtStart(): number | null {
  read ??= { limit: openFileLimit() };
  return read.limit;
}
