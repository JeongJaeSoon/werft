import { readFile } from "node:fs/promises";

const MIB = 1024 * 1024;
/**
 * What one topic's engine takes: an idle one after a turn measured about
 * 215 MiB RSS, and a margin over that for one mid-turn.
 */
export const ENGINE_MIB = 250;
/** The loop, the topics' tmpfs (256 MiB) and the process around them. */
export const RUNTIME_OWN_MIB = 512;
/** What the chart's and compose's default 2,560 MiB gives; used when no memory bound is read. */
export const TURNS_WHEN_MEMORY_UNKNOWN = 8;

// The container's own cgroup, under the private cgroup namespace both
// Docker and Kubernetes give it: v2 first, then v1.
const CGROUP_V2_MEMORY = "/sys/fs/cgroup/memory.max";
const CGROUP_V1_MEMORY = "/sys/fs/cgroup/memory/memory.limit_in_bytes";
// v1 writes a page-rounded 2^63 when unbounded; nothing real comes near this.
const UNBOUNDED_BYTES = 2 ** 60;

export type MemoryRoom = {
  /** How many turns run at once, and how many topic engines are kept. */
  turns: number;
  /** The container's memory bound; null when none was read. */
  memoryBytes: number | null;
  /** Why `turns` is not the formula's own answer, when it is not. */
  reason?: "memory_unknown" | "memory_small";
};

/**
 * How many engines fit in `memoryBytes` beside the runtime itself; at least
 * one, so a small container still answers turns, one after another.
 */
export function memoryRoom(memoryBytes: number | null): MemoryRoom {
  if (memoryBytes === null) {
    return {
      turns: TURNS_WHEN_MEMORY_UNKNOWN,
      memoryBytes,
      reason: "memory_unknown",
    };
  }
  const turns = Math.floor((memoryBytes / MIB - RUNTIME_OWN_MIB) / ENGINE_MIB);
  return turns >= 1
    ? { turns, memoryBytes }
    : { turns: 1, memoryBytes, reason: "memory_small" };
}

/**
 * The memory bound of the cgroup this process runs in; null outside a
 * container, or in one with no bound.
 */
export async function cgroupMemoryBytes(
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<number | null> {
  for (const path of [CGROUP_V2_MEMORY, CGROUP_V1_MEMORY]) {
    const text = await read(path).then(
      (body) => body.trim(),
      () => null,
    );
    if (text === null || text === "") continue;
    if (!/^\d+$/.test(text)) return null;
    const bytes = Number(text);
    return bytes > 0 && bytes < UNBOUNDED_BYTES ? bytes : null;
  }
  return null;
}
